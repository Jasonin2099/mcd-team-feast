import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map();
Object.assign(globalThis, {
  localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  location: { search: '?sync=off' },
  document: { querySelector: () => null },
});
const { shouldStartLiveRoom } = await import('../web/sync.js');

test('shouldStartLiveRoom: empty name never starts a room', () => {
  assert.equal(shouldStartLiveRoom('', []), false);
  assert.equal(shouldStartLiveRoom('  ', [['A', 'BM001', 1]]), false);
  assert.equal(shouldStartLiveRoom(null, []), false);
});

test('shouldStartLiveRoom: solo picks for the current nickname may go live', () => {
  assert.equal(shouldStartLiveRoom('Ada', []), true);
  assert.equal(shouldStartLiveRoom('Ada', [['Ada', 'BM001', 1], ['Ada', 'SN002', 2]]), true);
});

test('shouldStartLiveRoom: shared-link or sample picks from other people stay in link mode', () => {
  const sample = [['老王(后端)', 'BM001', 1], ['小李(前端)', 'BM002', 1]];
  assert.equal(shouldStartLiveRoom('测试员', sample), false);
  assert.equal(shouldStartLiveRoom('老王(后端)', sample), false);
  assert.equal(shouldStartLiveRoom('Ada', [['Ada', 'BM001', 1], ['Bob', 'DR002', 1]]), false);
});

test('web/app.js auto-live and the order chip both use shouldStartLiveRoom', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /shouldStartLiveRoom/);
  assert.match(app, /if \(room \|\| liveBusy \|\| !SYNC_URL \|\| !shouldStartLiveRoom\(me, state\?\.p\)/);
  assert.match(app, /SYNC_URL && shouldStartLiveRoom\(me, state\.p\) \? 'st_connecting' : 'st_offline'/);
});
