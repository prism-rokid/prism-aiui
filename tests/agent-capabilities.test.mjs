import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePageConfig } from './helpers/page-loader.mjs';

const agent = { host_id: 'host', plugin_id: 'dot', connected: true, available: true };

async function page(capabilities = {}) {
  const config = await evaluatePageConfig();
  const p = Object.create(config);
  p.data = { ...structuredClone(config.data), surface: 'quick', selectedHostId: 'host',
    selectedPluginId: 'dot', selectedConversationId: 'main', connected: true };
  p.setData = patch => Object.assign(p.data, patch);
  p.showToast = () => {};
  p.syncLoadingVisuals = () => {};
  p.applyHostPlugins({ items: [{ ...agent, capabilities }] });
  p._serverMessageMap = new Map();
  p._serverMessageSeq = 0;
  p._api = { markRead: async () => {} };
  return p;
}

function actions(p) {
  p.rebuildMenu();
  return p.data.menuButtons.map(button => button.id);
}

test('the main session is preferred only when no explicit or saved conversation is available', async () => {
  const p = await page({ can_open_draft: false });
  p._api.getConversationIndex = async () => ({ items: [
    { conversation_id: 'other' }, { conversation_id: 'main', metadata: { session_kind: 'dot_main' } }
  ] });
  const selected = [];
  p.selectConversationById = async id => selected.push(id);
  await p.loadPlugin('host', 'dot');
  await p.loadPlugin('host', 'dot', 'other');
  p.data.agents[0].selected_conversation_id = 'other';
  await p.loadPlugin('host', 'dot');
  assert.deepEqual(selected, ['main', 'other', 'other']);
});

test('continuation-only agents can still send to a writable thread, but never open a draft', async () => {
  const p = await page({ can_open_draft: false });
  let drafts = 0, sends = 0;
  p._api.openDraft = async () => { drafts++; };
  p._api.sendMessage = async () => { sends++; return { accepted: true }; };
  p.setData({ selectedConversationId: '', cwd: '/workspace', draftText: 'follow up' });
  await p.sendDraft();
  assert.equal(drafts, 0);
  assert.deepEqual(actions(p), ['hideMenu']);
  p.setData({ selectedConversationId: 'main' });
  p.applyConversations({ items: [{ conversation_id: 'main', metadata: { can_send: 'false' } }] });
  await p.sendDraft();
  assert.equal(sends, 0);
  assert.deepEqual(actions(p), ['hideMenu']);
  p.applyConversations({ items: [{ conversation_id: 'main', metadata: { can_send: 'true' } }] });
  await p.sendDraft();
  assert.equal(sends, 1);
});

test('explicit terminal, run and agent denials apply to both the menu and direct actions', async () => {
  const p = await page();
  let interruptions = 0, sends = 0;
  p._api.interrupt = async () => { interruptions++; };
  p._api.sendMessage = async () => { sends++; };
  const run = { status: 'running', interruptible: true };
  p.setData({ draftText: 'blocked' });
  p.applyDetail({ run, terminal: { can_send: false, can_interrupt: false } });
  assert.deepEqual(actions(p), ['hideMenu']);
  await p.interruptRun();
  await p.sendDraft();
  assert.equal(sends, 0);
  p.applyDetail({ run: { ...run, interruptible: false } });
  assert.deepEqual(actions(p), ['hideMenu', 'voice']);
  await p.interruptRun();
  p.applyHostPlugins({ items: [{ ...agent, can_interrupt: false }] });
  p.applyDetail({ run });
  assert.deepEqual(actions(p), ['hideMenu', 'voice']);
  await p.interruptRun();
  assert.equal(interruptions, 0);
  p.applyHostPlugins({ items: [agent] });
  p.applyDetail({ run: { status: 'running' } });
  assert.deepEqual(actions(p), ['stop', 'hideMenu', 'voice']);
  await p.interruptRun();
  assert.equal(interruptions, 1);
});

test('an unconfirmed reply is visible even when the run is no longer reported as running', async () => {
  const p = await page();
  p.applyDetail({ run: { status: 'unknown', phase: { id: 'completion_unconfirmed' } } });
  assert.equal(p.data.planVisible, true);
  assert.equal(p.data.runStatusText, '回复结果待确认');
  p.applyDetail({ run: { status: 'completed' } });
  assert.equal(p.data.planVisible, false);
  assert.equal(p.data.runStatusText, '');
});

test('a rejected or timed-out receipt cannot invite a duplicate retry after uncertain delivery', async () => {
  for (const source of ['receipt', 'stream', 'draft']) {
    const p = await page();
    const code = 'delivery_indeterminate';
    p.setData({ draftText: 'check once' });
    p._api.sendMessage = async (_host, _plugin, _chat, { message_id }) => {
      if (source === 'receipt') return { accepted: false, error_code: code };
      p.handleSendFailed({ send_failure: { message_id, code } });
      throw new Error('timeout');
    };
    if (source === 'draft') {
      p.setData({ selectedConversationId: '', cwd: '/workspace' });
      p._api.openDraft = async () => ({ draft_id: 'draft' });
      p._api.startDraft = async () => ({ accepted: false, code });
    }
    await p.sendDraft();
    assert.equal(p._messages[0].statusLabel, '发送结果待确认');
    assert.equal(p.data.isRunning, false);
    assert.equal(p.data.failedDraft, '');
    assert.ok(!actions(p).includes('retry'));
    p.applyMessageTurn({ messages: [{ id: 'confirmed', message_id: p._messages[0].message_id,
      role: 'user', content: 'check once' }] });
    assert.deepEqual(p._messages.map(m => m.id), ['confirmed']);
  }
});

test('an unconfirmed queued message leaves the running task and other pending messages intact', async () => {
  const p = await page();
  p.applyDetail({ run: { status: 'running' } });
  p._messages = ['one', 'two'].map(id => ({ id: 'pending-' + id, message_id: id, request_id: 'r-' + id,
    role: 'user', content: 'same', status: 'sent' }));
  p.handleSendFailed({ code: 'delivery_indeterminate', request_id: 'r-two' });
  assert.deepEqual(p._messages.map(m => m.status), ['sent', 'delivery_indeterminate']);
  assert.equal(p.data.failedDraft, '');
  assert.equal(p.data.isRunning, true);
});

test('a late uncertain-delivery event retracts a retry for the same failed send', async () => {
  const p = await page();
  p.setData({ draftText: 'message' });
  p._api.sendMessage = async () => { throw new Error('timeout'); };
  await p.sendDraft();
  assert.ok(actions(p).includes('retry'));
  p.handleSendFailed({ code: 'delivery_indeterminate', message_id: p._messages[0].message_id });
  assert.equal(p.data.failedDraft, '');
  assert.ok(!actions(p).includes('retry'));
});
