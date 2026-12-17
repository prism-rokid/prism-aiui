import { t } from './prism-i18n.js';
import { decorate } from './prism-chat-model.js';
import { singleLineDisplayText } from './prism-labels.js';
import { MENU_CLASS_VISIBLE, chatLayoutClass } from './prism-surfaces.js';

export const queueMethods = {
  resetQueueState() {
    clearTimeout(this._queueOperation?.timer);
    this._queueStale = false;
    this._earlySendFailures = [];
    this._queueSubmissions = new Map();
    this._queueAnonymousConsumed = new Set();
    this._queueHasSnapshot = false;
    this._queueCanSubmit = false;
    this._queueItems = [];
    this._queueUpdatedAt = 0;
    this._queueOperation = null;
    this._queueSelectedId = '';
    this._queueEpoch = (this._queueEpoch || 0) + 1;
    this.setData({
      queueCount: 0,
      queueTitle: '',
      queueSummary: '',
      queueSelectedText: '',
      queueRows: [],
      queueActions: []
    });
  },
  pruneQueueSubmissions() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [id, record] of this._queueSubmissions || []) {
      if (record.startedAt < cutoff) this._queueSubmissions.delete(id);
    }
    while (this._queueSubmissions?.size > 64) this._queueSubmissions.delete(this._queueSubmissions.keys().next().value);
    while (this._queueAnonymousConsumed?.size > 256) {
      const id = this._queueAnonymousConsumed.values().next().value;
      for (const record of this._queueSubmissions?.values() || []) {
        if (record.baseline.size >= 256) record.baselineKnown = false;
        else record.baseline.add(id);
        record.evidence.delete(id);
      }
      this._queueAnonymousConsumed.delete(id);
    }
  },
  beginQueueSubmission(messageId, content) {
    if (!this._queueSubmissions) this._queueSubmissions = new Map();
    this._queueSubmissions.set(messageId, {
      startedAt: Date.now(), content, baseline: new Set((this._queueItems || []).slice(0, 256).map(i => i.id)),
      baselineKnown: this._queueHasSnapshot === true && !this._queueStale && (this._queueItems || []).length <= 256,
      canQueue: this._queueCanSubmit === true && !this._queueStale,
      evidence: new Set(), accepted: false, hidden: null
    });
    this.pruneQueueSubmissions();
  },
  acceptQueueSubmission(messageId, receipt) {
    const record = this._queueSubmissions?.get(messageId);
    if (!record) return;
    record.accepted = receipt?.accepted !== false;
    record.queued = receipt?.queue_pending === true || (receipt?.accepted === true && record.canQueue);
    record.requestId = receipt?.request_id || '';
    if (record.queued) this._messages = (this._messages || []).map(m => m.message_id === messageId ? { ...m, native_queue_submission: true } : m);
    else if (!record.hidden) this._queueSubmissions.delete(messageId);
    this.reconcileQueueSubmissions();
  },
  reconcileQueueSubmissions() {
    if (!this._queueSubmissions) return;
    this.pruneQueueSubmissions();
    if (!this._queueAnonymousConsumed) this._queueAnonymousConsumed = new Set();
    let messages = this._messages || [];
    for (const [messageId, record] of this._queueSubmissions) {
      if (record.hidden || !record.accepted || !record.queued) continue;
      const pending = messages.find(m => m.message_id === messageId && String(m.id || '').startsWith('pending-') && m.status !== 'failed');
      if (!pending) continue;
      const exact = (this._queueItems || []).some(i => i.client_message_id === messageId);
      // Anonymous evidence only retires a local display. It never identifies a
      // native control target. One newly observed row pays for at most one display.
      const evidence = record.baselineKnown && [...record.evidence].find(id => !this._queueAnonymousConsumed.has(id));
      if (!exact && !evidence) continue;
      if (!exact) {
        this._queueAnonymousConsumed.add(evidence);
        // Prevent bounded consumed-ID eviction from recycling an old observation.
        for (const other of this._queueSubmissions.values()) other.evidence.delete(evidence);
      }
      record.hidden = { ...pending, request_id: record.requestId || pending.request_id };
      messages = messages.filter(m => m !== pending);
    }
    if (messages !== this._messages) this.applyMessages(messages, true);
    this.pruneQueueSubmissions();
  },
  applyQueueDetail(detail) {
    if (detail.detail_stale === true || detail.desktop_foreground === false) {
      this._queueStale = true;
      if (this.data.surface === 'queueActions') this.refreshQueuePanel();
      return;
    }
    const at = Number(detail.updated_at || 0);
    if (this._queueUpdatedAt && (!at || at < this._queueUpdatedAt)) return;
    this._queueStale = false;
    this._queueHasSnapshot = true;
    const run = detail.run || {};
    this._queueCanSubmit = detail.primary_action === 'queue' || run.primary_action === 'queue' || run.can_queue === true;
    if (at) this._queueUpdatedAt = at;
    const raw = detail.queue?.items;
    // Missing queue on an older server means no actionable native queue.
    this._queueItems = Array.isArray(raw)
      ? raw
          .filter((i) => i && typeof i.id === 'string' && i.id)
          .map((i) => ({
            ...i,
            content: String(i.content || ''),
            actions: Array.isArray(i.actions)
              ? i.actions.filter((a) => a && a.id && a.available !== false)
              : []
          }))
      : [];
    for (const record of this._queueSubmissions?.values() || []) {
      if (!record.baselineKnown) continue;
      for (const item of this._queueItems) {
        if (!item.client_message_id && !record.baseline.has(item.id) && item.content === record.content && record.evidence.size < 64 && !this._queueAnonymousConsumed?.has(item.id)) record.evidence.add(item.id);
      }
    }
    this.reconcileQueueSubmissions();
    const ids = new Set(
      this._queueItems.map((i) => i.client_message_id).filter(Boolean)
    );
    if (ids.size && this._messages) {
      const retained = this._messages.filter((m) => {
        const matched = String(m.id || '').startsWith('pending-') && ids.has(m.message_id || m.id) && m.status !== 'failed';
        if (matched) {
          const record = this._queueSubmissions?.get(m.message_id);
          if (record) record.hidden = m;
        }
        return !matched;
      });
      if (retained.length !== this._messages.length)
        this.applyMessages(retained, true);
    }
    const operation = this._queueOperation;
    if (operation?.recovering) this._queueOperation = null;
    if (
      operation &&
      JSON.stringify(this._queueItems.find((i) => i.id === operation.id)) !==
        operation.signature
    )
      this._queueOperation = null;
    if (operation && this._queueOperation !== operation)
      clearTimeout(operation.timer);
    const count = this._queueItems.length;
    const title = count ? t('queue.count', { count }) : '';
    const cleared = !count && this.data.queueCount > 0;
    if (cleared) this._queueSelectedId = '';
    this.setData({
      ...(cleared ? { queueRows: [], queueActions: [], queueSelectedText: '' } : {}),
      queueCount: count,
      queueTitle: title,
      queueSummary: count ? singleLineDisplayText(title + ' · ' + this._queueItems[0].content, 56) : ''
    });
    if (this.data.surface === 'queue' || this.data.surface === 'queueActions')
      this.refreshQueuePanel();
  },
  openQueue() {
    if (!this.data.queueCount) return;
    this.setData({
      surface: 'queue',
      menuVisible: true,
      menuClass: MENU_CLASS_VISIBLE,
      focusIndex: 0,
      chatClass: chatLayoutClass(this.data.planVisible, false, true)
    });
    this.refreshQueuePanel();
  },
  refreshQueuePanel() {
    if (this.data.surface !== 'queue' && this.data.surface !== 'queueActions')
      return;
    const items = this._queueItems || [];
    if (!items.length) {
      this.closeMenu();
      return;
    }
    let index = items.findIndex((i) => i.id === this._queueSelectedId);
    if (index < 0)
      index = Math.min(this.data.focusIndex || 0, items.length - 1);
    if (
      this.data.surface === 'queueActions' &&
      !items.some((i) => i.id === this._queueSelectedId)
    )
      this.setData({ surface: 'queue' });
    this._queueSelectedId = items[index].id;
    this.setData({
      queueRows: decorate(
        items.map((i) => ({ id: i.id, label: singleLineDisplayText(i.content, 54), disabled: false })),
        index,
        'prism-control-choice'
      )
    });
    if (this.data.surface === 'queueActions') {
      const item = items[index];
      const actions = item.actions.map((a) => ({
        ...a,
        disabled: Boolean(this._queueOperation || this._queueStale)
      }));
      actions.push({ id: '__back', label: t('queue.back'), disabled: false });
      this.setData({
        queueActions: decorate(
          actions,
          Math.min(this.data.focusIndex, actions.length - 1),
          'prism-control-choice'
        ),
        queueSelectedText: singleLineDisplayText(item.content, 100),
        focusIndex: Math.min(this.data.focusIndex, actions.length - 1)
      });
    } else this.setData({ focusIndex: index });
  },
  async activateQueueFocused() {
    if (this.data.surface === 'queue') {
      const item = this._queueItems?.[this.data.focusIndex];
      if (!item) return;
      this._queueSelectedId = item.id;
      this.setData({ surface: 'queueActions', focusIndex: 0 });
      this.refreshQueuePanel();
      return;
    }
    const action = this.data.queueActions[this.data.focusIndex];
    if (!action) return;
    if (action.id === '__back') {
      this.setData({ surface: 'queue', focusIndex: 0 });
      this.refreshQueuePanel();
      return;
    }
    const item = this._queueItems?.find((i) => i.id === this._queueSelectedId);
    if (
      !item?.actions.some((a) => a.id === action.id) ||
      this._queueOperation ||
      !this.data.connected ||
      this._queueStale
    )
      return;
    const operation = {
      conversation: this.data.selectedConversationId,
      id: item.id,
      signature: JSON.stringify(item),
      failures: []
    };
    this._queueOperation = operation;
    this.refreshQueuePanel();
    try {
      const result = await this._api.control(
        this.data.selectedHostId,
        this.data.selectedPluginId,
        operation.conversation,
        action.id,
        { queue_item_id: item.id }
      );
      if (this._queueOperation === operation) {
        if (result?.accepted === false) throw new Error(result.error_message || result.message || t('queue.failed'));
        operation.requestId = result?.request_id;
        const early = operation.failures.find(
          (f) => f.request_id === operation.requestId
        );
        if (early) {
          this.handleQueueControlFailed(early);
          return;
        }
        this.showToast(t('queue.confirming'), 5);
        operation.timer = setTimeout(() => {
          if (this._queueOperation !== operation || this._pageActive === false)
            return;
          operation.recovering = true;
          if (!this._pageHidden) this.openConversationStream();
        }, 15000);
      }
    } catch (error) {
      if (this._queueOperation === operation) {
        this._queueOperation = null;
        this.showToast(error.message || t('queue.failed'), 5);
        this.refreshQueuePanel();
      }
    }
    // Success stays disabled until an authoritative snapshot confirms the change.
  },
  handleQueueControlFailed(frame) {
    const operation = this._queueOperation;
    if (!operation || !frame.request_id) return false;
    if (!operation.requestId) {
      operation.failures = operation.failures.concat(frame).slice(-20);
      return false;
    }
    if (frame.request_id !== operation.requestId) return false;
    clearTimeout(operation.timer);
    this._queueOperation = null;
    this.refreshQueuePanel();
    this.showToast(frame.message || t('queue.failed'), 5);
    return true;
  },
  handleQueueTap(event) {
    // Ink 切换列表时可能再次派发旧节点的 tap。只响应当前可见列表中的同一项。
    const data = event.currentTarget?.dataset;
    const index = Number(data?.index);
    const items = this.data.surface === 'queue' ? this.data.queueRows
      : this.data.surface === 'queueActions' ? this.data.queueActions : [];
    if (!Number.isInteger(index) || !data?.id || items[index]?.id !== data.id || items[index].disabled) return;
    this.setData({ focusIndex: index });
    return this.activateQueueFocused();
  }
};
