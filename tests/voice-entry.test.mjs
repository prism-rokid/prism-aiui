import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function config(path) {
  return JSON.parse(await readFile(new URL('../' + path + '.json', import.meta.url), 'utf8'));
}

test('voice launch opens the immersive inbox and only delegation exposes a card', async () => {
  const { pages } = await config('app');
  assert.equal(pages[0], 'pages/index/index');
  const inbox = await config(pages[0]);
  assert.equal(inbox.description, undefined);
  assert.equal(inbox.schema?.data, undefined);

  assert.ok(pages.includes('pages/delegate/index'));
  const delegate = await config('pages/delegate/index');
  assert.ok(delegate.description);
  assert.ok(delegate.schema.data.required.includes('request'));
});
