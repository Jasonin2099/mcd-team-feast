import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../src/app.js';
import { handle } from '../src/mcp-server.js';
import { parseResponse, extractJson } from '../src/mcp.js';
import { parseNutrition, kcalOf } from '../src/nutrition.js';
import { fen, yuan } from '../src/money.js';
import { yuan as cardYuan, width, cw } from '../src/card-core.js';
import { cleanSign } from '../src/signatures.js';
import { MOCK } from '../src/mock.js';

const quiet = () => {};
const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'feast-edge-'));

async function opened() {
  const dir = tmp(); const file = join(dir, 's.json');
  await run(['new', '--mock', '--file', file, '--by', '老王'], quiet);
  return { dir, file };
}

test('drop without a name exits with usage, not “undefined”', async () => {
  const { file } = await opened();
  await assert.rejects(run(['drop', '--mock', '--file', file], quiet), /用法: feast drop/);
  const r = spawnSync(process.execPath, [cli, 'drop', '--mock', '--file', file], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /用法: feast drop/);
  assert.doesNotMatch(r.stdout + r.stderr, /undefined/);
});

test('tools --mock fails with a clear error instead of reading listTools of undefined', async () => {
  await assert.rejects(run(['tools', '--mock'], quiet), /tools 需要真实 MCP/);
  const r = spawnSync(process.execPath, [cli, 'tools', '--mock'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /tools 需要真实 MCP/);
  assert.doesNotMatch(r.stderr, /listTools/);
});

test('corrupt, empty, null or non-object team files fail with a readable error', async () => {
  const dir = tmp();
  for (const [name, body, re] of [
    ['bad.json', '{', /无法解析/],
    ['empty.json', '', /无法解析/],
    ['null.json', 'null', /格式不对/],
    ['arr.json', '[]', /格式不对/],
    ['nopicks.json', '{"title":"t"}', /点餐列表/],
  ]) {
    const file = join(dir, name); writeFileSync(file, body);
    await assert.rejects(run(['list', '--mock', '--file', file], quiet), re);
  }
});

test('invalid price or quantity in the team file never prints NaN', async () => {
  const { file } = await opened();
  const team = JSON.parse(readFileSync(file, 'utf8'));
  team.picks = [{ who: 'a', code: 'BM001', name: '巨无霸', price: 'xx', qty: 1 }];
  writeFileSync(file, JSON.stringify(team));
  await assert.rejects(run(['list', '--mock', '--file', file], quiet), /无效的价格或数量/);
  await assert.rejects(run(['checkout', '--mock', '--file', file, '--out', tmp()], quiet), /无效的价格或数量/);
});

test('checkout/order of an unknown item code fails instead of crashing on a null plan', async () => {
  const { dir, file } = await opened();
  const team = JSON.parse(readFileSync(file, 'utf8'));
  team.picks = [{ who: 'a', code: 'NOPE', name: '幽灵', price: 10, qty: 1 }];
  writeFileSync(file, JSON.stringify(team));
  await assert.rejects(run(['checkout', '--mock', '--file', file, '--out', dir], quiet), /计价失败/);
  await assert.rejects(run(['order', '--mock', '--file', file, '--confirm', 'xxxxxx'], quiet), /计价失败/);
});

test('menu with a missing code or non-numeric price does not throw or print NaN', async () => {
  const { file } = await opened();
  const team = JSON.parse(readFileSync(file, 'utf8'));
  team.menu = [{ name: '无名', price: 'xx', category: '汉堡' }, { code: 'BM001', name: '巨无霸', price: 25, category: '汉堡' }];
  writeFileSync(file, JSON.stringify(team));
  const lines = [];
  await run(['menu', '--mock', '--file', file], s => lines.push(String(s)));
  const text = lines.join('\n');
  assert.match(text, /巨无霸/);
  assert.doesNotMatch(text, /NaN|undefined/);
});

test('diff uses fen rounding for yen line totals', async () => {
  const { file } = await opened();
  const team = JSON.parse(readFileSync(file, 'utf8'));
  team.picks = [{ who: 'a', code: 'X', name: '测', price: 19.9, qty: 3 }];
  writeFileSync(file, JSON.stringify(team));
  const lines = [];
  await run(['diff', '--mock', '--file', file], s => lines.push(String(s)));
  assert.match(lines.join('\n'), /¥59\.70/);
  assert.equal(yuan(fen(19.9) * 3), '59.70');
});

function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xDC00 && n <= 0xDFFF)) return true;
      i++;
    } else if (c >= 0xDC00 && c <= 0xDFFF) return true;
  }
  return false;
}

test('blame pads emoji names by code point, without splitting surrogate pairs', async () => {
  const { file } = await opened();
  await run(['pick', '🍔🍔🍔🍔🍔🍔', '巨无霸', '--mock', '--file', file], quiet);
  const lines = [];
  await run(['blame', '--mock', '--file', file], s => lines.push(String(s)));
  const text = lines.join('\n');
  assert.equal(hasLoneSurrogate(text), false);
  assert.match(text, /🍔🍔🍔🍔🍔🍔/);
});

test('Japanese names survive pick / list / blame', async () => {
  const { file } = await opened();
  await run(['pick', 'テスト太郎', '巨无霸', '2', '--mock', '--file', file], quiet);
  const lines = [];
  await run(['list', '--mock', '--file', file], s => lines.push(String(s)));
  assert.match(lines.join('\n'), /テスト太郎: 巨无霸×2  ¥50\.00/);
});

test('yuan helpers never emit NaN for non-finite amounts', () => {
  assert.equal(yuan(NaN), '0.00');
  assert.equal(yuan(undefined), '0.00');
  assert.equal(cardYuan(NaN), '0.00');
  assert.equal(yuan(fen(19.9) * 3), '59.70');
});

test('halfwidth katakana counts as one column', () => {
  assert.equal(cw('ｶ'), 1);
  assert.equal(width('ｶﾀｶﾅ'), 4);
  assert.equal(width('テスト'), 6);
  assert.equal(cleanSign('ｶ'.repeat(40)).length, 36);
});

test('parseNutrition drops non-finite kcal so blame cannot pick up NaN', () => {
  const foods = parseNutrition([{ productName: '巨无霸', energyKcal: 'x' }, { productName: '原味甜筒', energyKcal: 150 }, null]);
  assert.deepEqual(foods, [{ name: '原味甜筒', kcal: 150 }]);
  assert.equal(kcalOf([{ name: '巨无霸', kcal: NaN }], '巨无霸'), null);
  assert.equal(kcalOf(foods, '原味甜筒'), 150);
});

test('parseResponse rejects malformed JSON / SSE instead of throwing SyntaxError raw', () => {
  assert.throws(() => parseResponse('{', 1), /合法 JSON/);
  assert.throws(() => parseResponse('data: not-json\n\n', 1), /合法 JSON/);
  assert.throws(() => parseResponse('', 1), /为空/);
  assert.deepEqual(parseResponse('{"jsonrpc":"2.0","id":1,"result":{"ok":1}}', 1).result, { ok: 1 });
});

test('extractJson reads a success object even when trailing text follows', () => {
  assert.deepEqual(extractJson('{"success":true,"data":1} trailing'), { success: true, data: 1 });
  assert.deepEqual(extractJson('note {"success":true,"n":2} extra'), { success: true, n: 2 });
  assert.equal(extractJson('## Original Response\n\n{"success":true,"code":200,"data":{"date":"2026-10-24"}}').data.date, '2026-10-24');
});

test('MCP pick qty 0 is rejected; missing drop who is a usage error', async () => {
  const { file } = await opened();
  const prev = process.env.FEAST_FILE; process.env.FEAST_FILE = file;
  try {
    const pick0 = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'feast_pick', arguments: { who: '我', item: '巨无霸', qty: 0 } } }, { mock: true });
    assert.equal(pick0.result.isError, true);
    assert.match(pick0.result.content[0].text, /整数/);
    const drop = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'feast_drop', arguments: {} } }, { mock: true });
    assert.equal(drop.result.isError, true);
    assert.match(drop.result.content[0].text, /用法: feast drop/);
    assert.doesNotMatch(drop.result.content[0].text, /startsWith/);
    const team = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(team.picks.length, 0);
  } finally { if (prev === undefined) delete process.env.FEAST_FILE; else process.env.FEAST_FILE = prev; }
});

test('stdio MCP server answers parse errors instead of ignoring bad JSON', () => {
  const r = spawnSync(process.execPath, [cli, 'mcp', '--mock'], {
    encoding: 'utf8',
    input: 'not-json\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
  });
  assert.equal(r.status, 0);
  const lines = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines[0].error.code, -32700);
  assert.deepEqual(lines[1], { jsonrpc: '2.0', id: 1, result: {} });
});

test('QA scripts fail the process when checks fail', () => {
  for (const f of ['../scripts/web-qa.mjs', '../scripts/web-qa-multi.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(src, /process\.exitCode\s*=\s*1/);
  }
});

test('unknown CLI command still exits 1', () => {
  const r = spawnSync(process.execPath, [cli, 'nope', '--mock'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未知命令 nope/);
});

test('MOCK menu prices stay two-decimal yen in menu output', async () => {
  const { file } = await opened();
  const lines = [];
  await run(['menu', '--mock', '--file', file], s => lines.push(String(s)));
  assert.match(lines.join('\n'), /麦辣鸡腿堡  ¥22\.50/);
  assert.equal(MOCK.menu.find(m => m.code === 'BM002').price, 22.5);
});
