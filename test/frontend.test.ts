import test from 'node:test';
import assert from 'node:assert/strict';
import { safeLink, feedQuery } from '../web/helpers.js';

test('original links reject executable URLs and credentials', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'https://user:pass@example.com', '/relative', null]) assert.equal(safeLink(url), null);
  assert.equal(safeLink('https://example.com/news?q=test'), 'https://example.com/news?q=test');
});
test('feed query encodes literal filters without increasing bounds', () => {
  assert.equal(feedQuery({source:'youtube', query:'a&b #c'}), 'source=youtube&query=a%26b+%23c&limit=20');
  assert.equal(feedQuery({}), 'limit=20');
});
test('saved collection limits survive feed query construction', () => {
  assert.equal(feedQuery({source:'currents',query:'football',limit:3}), 'source=currents&query=football&limit=3');
});
test('busy ownership allows a new sign-in and stale completion cannot release its controls', async () => {
  const {sessionBusy} = await import('../web/helpers.js');
  const busy = sessionBusy();
  const old = busy.begin(1); assert.ok(old); assert.equal(busy.begin(1),null);
  const current = busy.begin(3); assert.ok(current);
  assert.equal(busy.finish(old),false);
  assert.equal(busy.begin(3),null);
  assert.equal(busy.finish(current),true);
  assert.ok(busy.begin(3));
});
