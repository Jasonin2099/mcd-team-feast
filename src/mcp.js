// 极简 MCP Streamable HTTP 客户端（零依赖，Node >= 18 自带 fetch）
import { VERSION } from './version.js';
export class McpClient {
  constructor({ url = process.env.MCD_MCP_URL || 'https://mcp.mcd.cn', token = process.env.MCD_MCP_TOKEN } = {}) {
    if (!token) throw new Error('缺少 MCD_MCP_TOKEN 环境变量（到 https://open.mcd.cn/mcp 获取），或加 --mock 体验');
    this.url = url; this.token = token; this.id = 0; this.session = null; this.ready = false;
  }
  async rpc(method, params, notify = false) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${this.token}`,
    };
    if (this.session) headers['mcp-session-id'] = this.session;
    const body = { jsonrpc: '2.0', method, ...(params ? { params } : {}) };
    if (!notify) body.id = ++this.id;
    const res = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body) });
    const sid = res.headers.get('mcp-session-id'); if (sid) this.session = sid;
    if (notify) return null;
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const text = await res.text();
    const msg = parseResponse(text, body.id);
    if (msg.error) throw new Error(`MCP 错误 ${msg.error.code}: ${msg.error.message}`);
    return msg.result;
  }
  async init() {
    if (this.ready) return;
    await this.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mcd-team-feast', version: VERSION } });
    await this.rpc('notifications/initialized', undefined, true);
    this.ready = true;
  }
  async listTools() { await this.init(); return (await this.rpc('tools/list', {})).tools; }
  async call(name, args = {}) {
    await this.init();
    const r = await this.rpc('tools/call', { name, arguments: args });
    if (r.isError) throw new Error(`工具 ${name} 返回错误: ${contentText(r)}`);
    if (r.structuredContent) return r.structuredContent;
    const t = contentText(r);
    return extractJson(t);
  }
}
export function contentText(r) { return (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n'); }
function parseJson(s) {
  try { return JSON.parse(s); } catch { throw new Error('MCP 响应不是合法 JSON'); }
}
// 从 start 起切出第一个完整 JSON 值（忽略字符串里的括号），后面可以跟说明文字
function parseJsonPrefix(s, start = 0) {
  let i = start; while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== '{' && s[i] !== '[') return undefined;
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) { try { return JSON.parse(s.slice(i, j + 1)); } catch { return undefined; } }
    }
  }
  return undefined;
}
export function parseResponse(text, id) {
  const t = String(text ?? '').trim();
  if (!t) throw new Error('MCP 响应为空');
  if (t.startsWith('{') || t.startsWith('[')) return parseJson(t);
  // SSE: 取 data: 行里 id 匹配的消息
  const msgs = t.split(/\n\n+/).map(ev => ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')).filter(Boolean).map(d => parseJson(d));
  return msgs.find(m => m.id === id) || msgs[msgs.length - 1] || {};
}

// 文本里常是“字段说明 + 原始 JSON”，取最后一个 {"success" 开头的 JSON
export function extractJson(t) {
  const s = String(t ?? '');
  try { return JSON.parse(s); } catch {}
  const i = s.lastIndexOf('{"success"');
  if (i >= 0) {
    const v = parseJsonPrefix(s, i);
    if (v !== undefined) return v;
  }
  return { text: s };
}
