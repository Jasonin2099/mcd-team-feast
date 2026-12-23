import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/sync-server.js';

async function withServer(fn, opts) {
  const s = createServer(opts); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return [r.status, await r.json()]; };
  try { await fn(base, post); } finally { s.closeAllConnections(); s.close(); }
}

test('room: create, join, picks, lock/unlock, auth', () => withServer(async (base, post) => {
  const [c, h] = await post('/rooms', { t: '下午茶', name: '老王', picks: [['BM001', 1], ['bad code!', 2]] });
  assert.equal(c, 200); assert.equal(h.state.members[0].picks.length, 1); assert.ok(h.hostKey);
  assert.ok(!JSON.stringify(h.state).includes(h.hostKey) && !JSON.stringify(h.state).includes(h.key), 'keys never in public state');
  const r = `/rooms/${h.id}/op`;
  const [, m] = await post(r, { op: 'join', name: '小李' });
  let [code] = await post(r, { op: 'picks', mid: m.mid, key: 'wrong', picks: [['DR001', 1]] }); assert.equal(code, 403);
  let [, j] = await post(r, { op: 'picks', mid: m.mid, key: m.key, picks: [['DR001', 2]] }); assert.deepEqual(j.state.members[1].picks, [['DR001', 2]]);
  [code] = await post(r, { op: 'lock', mid: m.mid, key: m.key }); assert.equal(code, 403, 'member cannot lock');
  [code] = await post(r, { op: 'lock', hostKey: h.hostKey }); assert.equal(code, 200);
  [code] = await post(r, { op: 'picks', mid: m.mid, key: m.key, picks: [] }); assert.equal(code, 423);
  [code] = await post(r, { op: 'join', name: 'late' }); assert.equal(code, 423);
  [code] = await post(r, { op: 'unlock', hostKey: h.hostKey }); assert.equal(code, 200);
  [code] = await post(r, { op: 'picks', mid: m.mid, key: m.key, picks: [] }); assert.equal(code, 200);
  assert.equal((await (await fetch(base + '/rooms/zzzzzzzz')).json()).error, 'room');
}));

test('room: SSE pushes state and presence', () => withServer(async (base, post) => {
  const [, h] = await post('/rooms', { t: 'x', name: 'A' });
  const ctl = new AbortController();
  const res = await fetch(`${base}/rooms/${h.id}/events?mid=${h.mid}&key=${h.key}`, { signal: ctl.signal });
  const rd = res.body.getReader(); let buf = '';
  const next = async () => { for (;;) { const i = buf.indexOf('\n\n'); if (i >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const d = ev.split('\n').find(l => l.startsWith('data: ')); if (d) return JSON.parse(d.slice(6)); continue; } const { value } = await rd.read(); buf += new TextDecoder().decode(value); } };
  const s1 = await next(); assert.equal(s1.members[0].online, true);
  await post(`/rooms/${h.id}/op`, { op: 'join', name: 'B' });
  const s2 = await next(); assert.equal(s2.members.length, 2); assert.equal(s2.members[1].online, false);
  ctl.abort();
}));

test('card: exported SVG embeds subset fonts', async () => {
  const { embeddedFontCSS, renderSVG } = await import('../src/card.js');
  const css = embeddedFontCSS(); assert.ok(css.includes("font-family:'Feast CJK'") && css.includes('base64,'));
  const { MOCK } = await import('../src/mock.js');
  const ctx = { team: { title: 't', organizer: 'a', createdAt: '2026-10-24T07:00:00.000Z', picks: [] }, bill: { people: [{ who: '老王', pay: 100, items: ['巨无霸×1'] }], avg: 100 }, plan: { subtotal: 100, discount: 0, total: 100, applied: [] }, mode: 'mock', now: MOCK.now };
  const svg = renderSVG(ctx, 'receipt', { fontCSS: css });
  assert.match(svg, /^<svg[^>]*><defs><style>@font-face/);
});

test('限流按 X-Real-IP，伪造 CF-Connecting-IP 绕不过去', () => withServer(async base => {
  const hit = (cf, real) => fetch(base + '/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': cf, 'X-Real-IP': real }, body: JSON.stringify({ t: 'x', name: 'A' }) }).then(r => r.status);
  let last = 0; for (let i = 0; i < 241; i++) last = await hit(`10.0.${i >> 8}.${i & 255}`, '203.0.113.9');
  assert.equal(last, 429, '换 CF 头仍按同一真实 IP 计数');
  assert.equal(await hit('10.9.9.9', '203.0.113.10'), 200, '其他访客不受影响');
}));

test('每房间推送流有上限，满了回 429，有人断开后又能连', () => withServer(async (base, post) => {
  const [, h] = await post('/rooms', { t: 'x', name: 'A' });
  const [, other] = await post('/rooms', { t: 'y', name: 'B' });
  const open = async id => { const ctl = new AbortController(); const r = await fetch(`${base}/rooms/${id}/events`, { signal: ctl.signal }); return { status: r.status, ctl, r }; };
  const a = await open(h.id), b = await open(h.id);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const c = await open(h.id); assert.equal(c.status, 429); assert.equal((await c.r.json()).error, 'conns');
  assert.equal((await open(other.id)).status, 200, '别的房间不受影响');
  a.ctl.abort(); await new Promise(r => setTimeout(r, 100));
  assert.equal((await open(h.id)).status, 200, '断开一个后空出位置');
}, { maxConnsPerRoom: 2 }));

test('多字节 key / hostKey 与真 key 字符数相同：/op 回 403，/events 当匿名旁观且不回 400', () => withServer(async (base, post) => {
  const [, h] = await post('/rooms', { t: 'x', name: 'A' });
  const fakeKey = '中'.repeat(h.key.length), fakeHost = '中'.repeat(h.hostKey.length);
  assert.equal(fakeKey.length, h.key.length); assert.notEqual(Buffer.byteLength(fakeKey), Buffer.byteLength(h.key));
  assert.equal(fakeHost.length, h.hostKey.length); assert.notEqual(Buffer.byteLength(fakeHost), Buffer.byteLength(h.hostKey));
  let [code, j] = await post(`/rooms/${h.id}/op`, { op: 'rename', mid: h.mid, key: fakeKey, name: 'B' });
  assert.equal(code, 403); assert.equal(j.error, 'auth');
  [code, j] = await post(`/rooms/${h.id}/op`, { op: 'lock', hostKey: fakeHost });
  assert.equal(code, 403); assert.equal(j.error, 'host');
  const ctl = new AbortController();
  const res = await fetch(`${base}/rooms/${h.id}/events?mid=${encodeURIComponent(h.mid)}&key=${encodeURIComponent(fakeKey)}`, { signal: ctl.signal });
  assert.equal(res.status, 200);
  const rd = res.body.getReader(); let buf = '';
  for (;;) {
    const i = buf.indexOf('\n\n');
    if (i >= 0) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      const d = ev.split('\n').find(l => l.startsWith('data: '));
      if (d) { const s = JSON.parse(d.slice(6)); assert.equal(s.members[0].online, false, '错 key 不当在线成员'); break; }
      continue;
    }
    const { value } = await rd.read(); buf += new TextDecoder().decode(value);
  }
  ctl.abort();
}));

test('请求体按 UTF-8 字节限制 16KB，超出回 400 而不是断开连接', () => withServer(async base => {
  const postRaw = async body => {
    try {
      const r = await fetch(base + '/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      return [r.status, await r.json().catch(() => ({}))];
    } catch (e) { return [0, { error: e.cause?.code || e.message }]; }
  };
  const ascii = JSON.stringify({ t: 'x', name: 'A', pad: 'a'.repeat(20000) });
  assert.ok(Buffer.byteLength(ascii) > 16384);
  let [code, j] = await postRaw(ascii);
  assert.equal(code, 400); assert.equal(j.error, 'too large');
  const multi = JSON.stringify({ t: 'x', name: 'A', pad: '中'.repeat(6000) });
  assert.ok(multi.length <= 16384 && Buffer.byteLength(multi) > 16384, '字符数未超、字节数超过 16KB');
  [code, j] = await postRaw(multi);
  assert.equal(code, 400); assert.equal(j.error, 'too large');
  [code] = await postRaw(JSON.stringify({ t: '下午茶', name: '老王' }));
  assert.equal(code, 200, '未超限的多字节请求仍可创建房间');
}));

test('空闲房间的推送流定时发 ping 事件（带 data，浏览器才会派发），不是注释行', { timeout: 5000 }, () => withServer(async (base, post) => {
  const [, h] = await post('/rooms', { t: 'x', name: 'A' });
  const ctl = new AbortController();
  const res = await fetch(`${base}/rooms/${h.id}/events?mid=${h.mid}&key=${h.key}`, { signal: ctl.signal });
  const rd = res.body.getReader(); let buf = ''; const events = [];
  // 按 EventSource 的规则解析：只有带 data 的块才会派发；注释行（以 : 开头）不会
  while (!events.includes('ping')) {
    const { value } = await rd.read(); buf += new TextDecoder().decode(value);
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const lines = buf.slice(0, i).split('\n'); buf = buf.slice(i + 2);
      if (!lines.some(l => l.startsWith('data:'))) continue;
      events.push((lines.find(l => l.startsWith('event:')) || 'event: message').slice(6).trim());
    }
  }
  assert.deepEqual(events.slice(0, 2), ['state', 'ping']);
  ctl.abort();
}, { pingMs: 30 }));
