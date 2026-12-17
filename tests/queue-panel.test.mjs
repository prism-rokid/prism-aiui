import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluatePageConfig, pageWxmlUrl } from './helpers/page-loader.mjs';
const item = (id, content = id) => ({
  id,
  content,
  actions: [
    { id: 'queue.steer', label: '引导', available: true },
    { id: 'queue.remove', label: '删除', available: true }
  ]
});
async function page() {
  const c = await evaluatePageConfig();
  const p = Object.create(c);
  p.data = structuredClone(c.data);
  Object.assign(p.data, {
    surface: 'main',
    connected: true,
    selectedHostId: 'h',
    selectedPluginId: 'codex',
    selectedConversationId: 'c'
  });
  p.setData = (x) => Object.assign(p.data, x);
  p.syncLoadingVisuals = () => {};
  p.showToast = () => {};
  p.calls = [];
  p._api = {
    control: async (...args) => {
      p.calls.push(args);
      return { request_id: 'r' };
    }
  };
  return p;
}
const detail = (items, updated_at = 1) => ({ updated_at, queue: { items } });
test('queue rows and actions stack directly in the vertical Ink scroller', async () => {
  const markup = await readFile(pageWxmlUrl, 'utf8');
  // The global block rule lays out full-width buttons in a horizontal row,
  // leaving only the last button visible in the glasses viewport.
  const list = markup.match(/<scroll-view[^>]*class="prism-queue-list"[^>]*>([\s\S]*?)<\/scroll-view>/)?.[1];
  assert.match(list, /^\s*<button ink:for="{{surface === 'queue' \? queueRows : queueActions}}"/);
  assert.doesNotMatch(list, /<block\b/);
});
test('native queue shows summary, selects by identity and returns focus', async () => {
  const p = await page();
  p.applyQueueDetail(detail([item('a'), item('b')]));
  assert.equal(p.data.queueCount, 2);
  p.openQueue();
  p.moveSurfaceFocus(1);
  await p.activateFocused();
  assert.equal(p.data.surface, 'queueActions');
  assert.equal(p._queueSelectedId, 'b');
  p.backOneLevel();
  assert.equal(p.data.focusIndex, 1);
  p.applyQueueDetail(detail([item('a')], 2));
  assert.equal(p.data.focusIndex, 0);
  p.applyQueueDetail(detail([], 3));
  assert.equal(p.data.surface, 'main');
});
test('a repeated Ink tap cannot move focus or dispatch a different queue action', async () => {
  const p = await page();
  const tap = (id, index) => p.handleQueueTap({ currentTarget: { dataset: { id, index } } });
  p.applyQueueDetail(detail([item('a', '继续'), item('b', '继续')]));
  p.openQueue();
  await tap('b', '1');
  assert.equal(p._queueSelectedId, 'b');
  await tap('{{item.id}}', '{{item.idx}}');
  await tap('b', '1');
  await tap('queue.remove', '0');
  assert.equal(p.data.focusIndex, 0);
  assert.equal(p.calls.length, 0);
  await tap('queue.remove', '1');
  await tap('queue.remove', '1');
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0][3], 'queue.remove');
  assert.deepEqual(p.calls[0][4], { queue_item_id: 'b' });
  p.applyQueueDetail(detail([item('a')], 2));
  assert.equal(p.data.surface, 'queue');
});
test('actions use native ids, forbid repeats, recover from matching failures', async () => {
  const p = await page();
  p.applyQueueDetail(detail([item('native')]));
  p.openQueue();
  await p.activateFocused();
  await p.activateFocused();
  await p.activateFocused();
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0][3], 'queue.steer');
  assert.deepEqual(p.calls[0][4], { queue_item_id: 'native' });
  assert.equal(p.handleQueueControlFailed({ request_id: 'wrong' }), false);
  assert.equal(
    p.handleQueueControlFailed({ request_id: 'r', message: '失败' }),
    true
  );
  await p.activateFocused();
  assert.equal(p.calls.length, 2);
  p.applyQueueDetail(detail([], 2));
  assert.equal(p._queueOperation, null);
  assert.deepEqual(p.data.queueRows, []);
  assert.deepEqual(p.data.queueActions, []);
  assert.equal(p.data.queueSelectedText, '');
});
test('an incoming running snapshot preserves focus on delete for the selected queue item', async () => {
  const p = await page();
  p.data.isRunning = true;
  p.applyQueueDetail(detail([item('a'), item('b')]));
  p.openQueue();
  p.moveSurfaceFocus(1);
  p.rebuildMenu();
  await p.activateFocused();
  p.moveSurfaceFocus(1);
  p.applyQueueDetail(detail([item('a'), item('b')], 2));
  p.rebuildMenu();
  await p.activateFocused();
  assert.equal(p.calls[0][3], 'queue.remove');
  assert.deepEqual(p.calls[0][4], { queue_item_id: 'b' });
  p.applyQueueDetail(detail([item('a')], 3));
});
test('stale and older snapshots cannot roll queue backward; older servers expose no actions', async () => {
  const p = await page();
  p.applyQueueDetail(detail([item('a')], 10));
  p.applyQueueDetail(detail([], 9));
  p.applyQueueDetail({ ...detail([], 11), detail_stale: true });
  assert.equal(p.data.queueCount, 1);
  p.applyQueueDetail({ updated_at: 12 });
  assert.equal(p.data.queueCount, 0);
});
test('a long preview stays on one line and consuming the last item preserves a voice draft', async () => {
  const p = await page();
  p.data.draftText = '保留这条草稿';
  p.applyQueueDetail(detail([item('long', '第一行\n第二行'.repeat(30))]));
  assert(!p.data.queueSummary.includes('\n'));
  assert(p.data.queueSummary.length <= 56);
  p.openQueue();
  p.applyQueueDetail(detail([], 2));
  assert.equal(p.data.surface, 'menu');
  assert.equal(p.data.draftText, '保留这条草稿');
});
test('a rejected control receipt re-enables actions without simulating removal', async () => {
  const p = await page();
  p._api.control = async () => ({accepted: false});
  p.applyQueueDetail(detail([item('a')]));
  p.openQueue();
  await p.activateFocused();
  await p.activateFocused();
  assert.equal(p._queueOperation, null);
  assert.equal(p.data.queueCount, 1);
  assert.equal(p.data.queueActions[0].disabled, false);
});
test('acknowledged queue removes only the exact optimistic identity, preserving same text', async () => {
  const p = await page();
  p._messages = [
    { id: 'pending-a', message_id: 'a', content: 'same' },
    { id: 'pending-b', message_id: 'b', content: 'same' }
  ];
  p.applyMessages = (x) => {
    p._messages = x;
  };
  p.applyQueueDetail(
    detail([{ ...item('native', 'same'), client_message_id: 'a' }])
  );
  assert.deepEqual(
    p._messages.map((m) => m.message_id),
    ['b']
  );
});
test('running voice draft can send, while an empty running draft offers stop', async () => {
  const p = await page();
  Object.assign(p.data, {
    surface: 'menu',
    isRunning: true,
    draftText: 'new instruction'
  });
  p.rebuildMenu();
  assert(p.data.menuButtons.some((i) => i.id === 'send'));
  p.data.draftText = '';
  p.rebuildMenu();
  assert(p.data.menuButtons.some((i) => i.id === 'stop'));
});
test('removed action cannot dispatch and switched conversation ignores late responses', async () => {
  const p = await page();
  let resolve;
  p._api.control = () =>
    new Promise((r) => {
      resolve = r;
    });
  p.applyQueueDetail(detail([item('a')]));
  p.openQueue();
  await p.activateFocused();
  const operation = p.activateFocused();
  p.resetQueueState();
  p.data.selectedConversationId = 'other';
  let toasts = 0;
  p.showToast = () => toasts++;
  resolve({ request_id: 'old' });
  await operation;
  assert.equal(toasts, 0);
});
test('send receipt preserves identity and shows pending confirmation without native actions', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p._messages = [];
  p._conversations = [];
  p.data.draftText = 'hello';
  p.applyMessages = (x) => {
    p._messages = x;
  };
  p._api.sendMessage = async (h, plugin, c, payload) => {
    p.sent = payload;
    return { queue_pending: true, request_id: 'send-request' };
  };
  await p.sendDraft();
  assert.equal(p._messages.length, 1);
  assert.equal(p._messages[0].message_id, p.sent.message_id);
  assert.equal(p._messages[0].status, 'queue_pending');
  assert.equal(p._messages[0].request_id, 'send-request');
  assert.equal(p.data.queueCount, 0);
  assert.equal(p.data.draftText, '');
});
test('late send receipt cannot change a different conversation', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p._messages = [];
  p._conversations = [];
  p.data.draftText = 'hello';
  p.applyMessages = (x) => {
    p._messages = x;
  };
  let resolve;
  p._api.sendMessage = () =>
    new Promise((r) => {
      resolve = r;
    });
  const send = p.sendDraft();
  p.resetQueueState();
  p.data.selectedConversationId = 'other';
  p._messages = [];
  resolve({ queue_pending: true });
  await send;
  assert.equal(p._messages.length, 0);
});
test('accepted send stops showing sending and only the matching queue snapshot removes its bubble', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p._messages = [];
  p._conversations = [];
  p.data.draftText = '继续';
  p.applyMessages = messages => { p._messages = messages; };
  p._api.sendMessage = async () => ({ accepted: true, queue_pending: false });
  await p.sendDraft();
  assert.equal(p._messages[0].status, 'sent');
  assert.equal(p._messages[0].statusLabel, '已发送，等待同步');
  const clientId = p._messages[0].message_id;
  p.applyQueueDetail(detail([item('old', '继续')]));
  assert.equal(p._messages.length, 1);
  p.applyQueueDetail(detail([{ ...item('new', '继续'), client_message_id: clientId }], 2));
  assert.equal(p._messages.length, 0);
  assert.equal(p.data.queueCount, 1);
});
test('send failures identify only their own optimistic bubble, preserving current execution', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p._messages = [
    {
      id: 'pending-a',
      message_id: 'a',
      role: 'user',
      content: 'same',
      created_at: 1
    },
    {
      id: 'pending-b',
      message_id: 'b',
      role: 'user',
      content: 'same',
      created_at: 2
    }
  ];
  p.data.isRunning = true;
  p.handleSendFailed({ message_id: 'a', message: 'failed' });
  assert.equal(p._messages[0].status, 'failed');
  assert.notEqual(p._messages[1].status, 'failed');
  assert.equal(p.data.isRunning, true);
});
test('queue confirmation preserves formal history and stale projections disable actions', async () => {
  const p = await page();
  p._messages = [
    { id: 'history', message_id: 'a' },
    { id: 'pending-a', message_id: 'a' }
  ];
  p.applyMessages = (items) => {
    p._messages = items;
  };
  p.applyQueueDetail(
    detail([{ ...item('native'), client_message_id: 'a' }], 10)
  );
  assert.deepEqual(
    p._messages.map((m) => m.id),
    ['history']
  );
  p.openQueue();
  await p.activateFocused();
  p.applyQueueDetail({ ...detail([], 11), detail_stale: true });
  assert(p.data.queueActions[0].disabled);
  p.applyQueueDetail(detail([item('native')], 9));
  await p.activateFocused();
  assert.equal(p.calls.length, 0);
});
test('late queue failure does not alter main conversation focus', async () => {
  const p = await page();
  p.applyQueueDetail(detail([item('native')]));
  p.openQueue();
  await p.activateFocused();
  await p.activateFocused();
  p.closeMenu();
  p.data.focusIndex = 8;
  p.handleQueueControlFailed({ request_id: 'r', message: 'failed' });
  assert.equal(p.data.surface, 'main');
  assert.equal(p.data.focusIndex, 8);
});
test('request-only send failure arriving before HTTP receipt resolves the correct message', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p._messages = [];
  p._conversations = [];
  p.data.draftText = 'hello';
  p.applyMessages = (items) => {
    p._messages = items;
  };
  p._api.sendMessage = async () => {
    p.handleSendFailed({ request_id: 'early', message: 'failed' });
    return { request_id: 'early', queue_pending: true };
  };
  await p.sendDraft();
  assert.equal(p._messages[0].status, 'failed');
});
test('legacy history reconciliation consumes each new server message only once', async () => {
  const p = await page();
  p.ensureRuntimeState();
  p.data.atBottom = false;
  p._messages = ['a', 'b'].map((id) => ({
    id: 'pending-' + id,
    message_id: id,
    role: 'user',
    content: 'same',
    created_at: 10000,
    known_server_message_ids: ['old']
  }));
  p._serverMessageMap = new Map([
    ['old', { id: 'old', role: 'user', content: 'same', created_at: 9000 }],
    ['new', { id: 'new', role: 'user', content: 'same', created_at: 90000 }]
  ]);
  p.applyMessages = (items) => {
    p._messages = items;
  };
  p.applyServerMessages();
  p.applyServerMessages();
  assert.equal(
    p._messages.filter((m) => m.id.startsWith('pending-')).length,
    1
  );
});

const deferredReceipt = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve: v => resolve(v) }; };
const anonymous = (id, content) => ({ ...item(id, content) });
const liveQueue = (p, items, at, running = true) => p.applyQueueDetail({ updated_at: at, run: { status: running ? 'running' : 'idle', can_queue: running }, queue: { items } });
test('legacy acknowledged queue submission hides only its local display after a new real anonymous row, in either order', async () => {
  for (const snapshotFirst of [false, true]) {
    const p = await page(); liveQueue(p, [anonymous('existing', 'same')], 1);
    p.setData({draftText:'same'}); const receipt = deferredReceipt(); p._api.sendMessage = () => receipt.promise;
    const sending = p.sendDraft();
    if (snapshotFirst) liveQueue(p, [anonymous('existing', 'same'), anonymous('new', 'same')], 2);
    receipt.resolve({accepted:true, queue_pending:false, request_id:'r'}); await sending;
    if (!snapshotFirst) {assert.equal(p._messages.length,1);liveQueue(p,[anonymous('existing','same'),anonymous('new','same')],2);}
    assert.equal(p._messages.length,0); assert.equal(p.data.queueCount,2);
    assert.deepEqual(p._queueItems.map(i=>i.id),['existing','new']);
    liveQueue(p, [], 3); assert.equal(p._messages.length,0);
    p.handleSendFailed({request_id:'r',message:'failed'});
    assert.equal(p._messages.length,1); assert.equal(p._messages[0].status,'failed');
  }
});
test('legacy evidence excludes preexisting rows, mismatched text, stale rows and non-queue accepted receipts', async () => {
 for (const mode of ['existing','different','stale','not-queue','rejected']) {
  const p=await page();liveQueue(p,[anonymous('old','same')],1,mode!=='not-queue');
  p._api.sendMessage=async()=>({accepted:mode!=='rejected',queue_pending:false});p.setData({draftText:'same'});await p.sendDraft();
  const d={updated_at:2,queue:{items:[anonymous(mode==='existing'?'old':'new',mode==='different'?'other':'same')]}};
  if(mode==='stale')d.detail_stale=true;p.applyQueueDetail(d);
  assert.equal(p._messages.length,1,mode);assert.equal(p._messages[0].status,mode==='rejected'?'failed':'sent');
 }
});
test('one new same-text anonymous row cannot retire two submissions, and queued history never matches by text', async () => {
 const p=await page();liveQueue(p,[],1);p._api.sendMessage=async()=>({accepted:true,queue_pending:false});
 p.setData({draftText:'same'});await p.sendDraft();p.setData({draftText:'same'});await p.sendDraft();
 liveQueue(p,[anonymous('only-one','same')],2);assert.equal(p._messages.length,1);
 p._serverMessageMap=new Map([['someone-else',{id:'someone-else',role:'user',content:'same',created_at:Date.now()}]]);
 p._api.markRead=async()=>{};p.applyServerMessages();
 assert.equal(p._messages.filter(m=>String(m.id).startsWith('pending-')).length,1);
 liveQueue(p,[anonymous('only-one','same'),anonymous('second','same')],3);
 assert.equal(p._messages.filter(m=>String(m.id).startsWith('pending-')).length,0);
 assert.equal(p._messages.find(m=>m.id==='someone-else').content,'same');
});
test('queue_pending receipt provides queue evidence even without running capability; failed sends are never hidden',async()=>{
 const p=await page();liveQueue(p,[],1,false);p._api.sendMessage=async()=>({accepted:true,queue_pending:true,request_id:'r'});
 p.setData({draftText:'same'});await p.sendDraft();p.handleSendFailed({request_id:'r',message:'failed'});
 liveQueue(p,[anonymous('external','same')],2);assert.equal(p._messages[0].status,'failed');
});
test('legacy compatibility bookkeeping has bounded lifetime and capacity without guessing from truncated baselines',async()=>{
 const p=await page();liveQueue(p,[],1);
 for(let i=0;i<100;i++)p.beginQueueSubmission('bounded-'+i,'same');
 assert.equal(p._queueSubmissions.size,64);
 for(const r of p._queueSubmissions.values())r.startedAt=Date.now()-31*60*1000;
 p.pruneQueueSubmissions();assert.equal(p._queueSubmissions.size,0);
 p._queueItems=Array.from({length:300},(_,i)=>anonymous('row-'+i,'same'));p.beginQueueSubmission('large','same');
 const record=p._queueSubmissions.get('large');assert.equal(record.baseline.size,256);assert.equal(record.baselineKnown,false);
 p._queueAnonymousConsumed=new Set(Array.from({length:300},(_,i)=>'used-'+i));p.pruneQueueSubmissions();assert.equal(p._queueAnonymousConsumed.size,256);
});
test('an observed anonymous row can disappear before receipt without resurrecting the local display',async()=>{
 const p=await page();liveQueue(p,[],1);const receipt=deferredReceipt();p._api.sendMessage=()=>receipt.promise;
 p.setData({draftText:'same'});const send=p.sendDraft();liveQueue(p,[anonymous('new','same')],2);liveQueue(p,[],3);
 receipt.resolve({accepted:true,queue_pending:false,request_id:'r'});await send;
 assert.equal(p._messages.length,0);assert.equal(p.data.queueCount,0);
});
