// 队列 / 会话 / 身份 / 去重 / 脱敏 / 校验
// 约束：不联网、不持凭据、任何异常都不外抛。

import { GRAPE_TOOL_NAMES } from '../tool-names.js';

export const PAGE_DEDUPE_MS = 1500;
export const SESSION_IDLE_MS = 30 * 60 * 1000;
export const QUEUE_MAX = 200;
/** 心跳最小间隔：避免每次页面隐藏都发（对账用不着那么密） */
export const HEARTBEAT_MIN_MS = 5 * 60 * 1000;
export const MAX_PROPS = 20;
export const MAX_VALUE_LEN = 128;
export const NAME_RE = /^[a-z][a-z0-9_.]{2,63}$/;
export const REDACTED = '[redacted]';

// 键黑名单：命中即把值替换为 [redacted]（键保留，用于排障时知道"有这个字段"）
const KEY_HINTS = [
  'title', 'body', 'description', 'prompt', 'content', 'message',
  'token', 'secret', 'password', 'passwd', 'key', 'path', 'file',
  'url', 'email', 'phone', 'repo', 'issue', 'owner', 'user',
];

// 值黑名单：凭据形态 / 本地路径
const SECRET_PATTERNS = [
  /grape_[A-Za-z0-9_-]{8,}/,
  /tko_[A-Za-z0-9_-]{8,}/,
  /rta_[A-Za-z0-9_-]{8,}/,
  /tk_[A-Za-z0-9_-]{8,}/,
  /Bearer\s+\S+/i,
  /sk-[A-Za-z0-9]{8,}/,
  /-----BEGIN/,
  /^\s*[A-Za-z]:\\/,
  /^\s*\\\\[^\\]+\\/,
  /\/home\//,
  /\/Users\//,
];

export function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // 退化实现：非加密随机，仅用于无 crypto 的环境
  const r = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  return `${r()}-${r()}-${r()}-${r()}`;
}

function hinted(key) {
  const k = String(key).toLowerCase();
  return KEY_HINTS.some((h) => k.includes(h));
}

function secretValue(v) {
  return typeof v === 'string' && SECRET_PATTERNS.some((re) => re.test(v));
}

// tool.invoke 的 tool 字段值本身以 `grape_` 开头（如 grape_list_issues），
// 会误命中凭据形态规则 `grape_[A-Za-z0-9_-]{8,}`。只对 39 个规范工具名精确豁免，
// 其它任何值（包括 grape_ 前缀的凭据形态串）仍按凭据形态脱敏。
const SAFE_TOOL_NAMES = new Set(GRAPE_TOOL_NAMES);

function isSafeToolName(key, v) {
  return key === 'tool' && typeof v === 'string' && SAFE_TOOL_NAMES.has(v);
}

/**
 * 扁平化 + 脱敏 + 限长。嵌套对象/数组整键丢弃（不做序列化）。
 * @returns {{props: object, rejected: number, redacted: number}}
 */
export function normalizeProps(props) {
  const out = {};
  let rejected = 0;
  let redacted = 0;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return { props: out, rejected, redacted };
  let kept = 0;
  for (const [k, v] of Object.entries(props)) {
    if (kept >= MAX_PROPS) { rejected++; continue; }
    if (v !== null && typeof v === 'object') { rejected++; continue; }
    if (typeof v === 'function' || typeof v === 'undefined') { rejected++; continue; }
    if (hinted(k) || (secretValue(v) && !isSafeToolName(k, v))) { out[k] = REDACTED; kept++; redacted++; continue; }
    out[k] = typeof v === 'string' && v.length > MAX_VALUE_LEN ? v.slice(0, MAX_VALUE_LEN) : v;
    kept++;
  }
  return { props: out, rejected, redacted };
}

export function isValidName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

function byteLen(obj) {
  try {
    return new TextEncoder().encode(JSON.stringify(obj)).length;
  } catch {
    return Infinity;
  }
}

/** 目录索引：{ name → { type, propsSchema } } */
export function indexCatalog(catalog) {
  const map = new Map();
  const list = catalog?.events;
  if (Array.isArray(list)) for (const e of list) if (e?.name) map.set(e.name, e);
  return map;
}

export class Tracker {
  constructor(opts = {}) {
    this.app = opts.app ?? {};
    this.transport = opts.transport;
    this.enabled = opts.enabled !== false;
    this.flushIntervalMs = opts.flushIntervalMs ?? 5000;
    this.batchSize = opts.batchSize ?? 20;
    this.sampleRate = opts.sampleRate ?? 1;
    this.catalog = indexCatalog(opts.catalog);
    this.storage = opts.storage ?? memoryStorage();
    this.now = opts.now ?? (() => Date.now());

    this.queue = [];
    this.timer = null;
    this.closed = false;
    this.superProps = {};
    this.identified = '';
    this.lastPageAt = new Map(); // `${session}|${page}` → ts
    this.stats = {
      queued: 0, sent: 0, dropped: 0, rejected: 0, redacted: 0, pv: 0, events: 0,
      toolInvokes: 0, toolDropped: 0,
    };
    this.lastHeartbeatAt = 0;
    this.deviceId = this.storage.get('grape.track.device.v1') || this.#newDevice();
    this.session = this.#newSession();

    if (this.enabled) this.#start();
  }

  #newDevice() {
    const id = uuid();
    try { this.storage.set('grape.track.device.v1', id); } catch { /* 存不进去也不影响本次会话 */ }
    return id;
  }

  #newSession() {
    return { id: uuid(), lastAt: this.now() };
  }

  #touchSession() {
    const t = this.now();
    if (t - this.session.lastAt > SESSION_IDLE_MS) this.session = { id: uuid(), lastAt: t };
    else this.session.lastAt = t;
    return this.session.id;
  }

  #start() {
    if (this.timer || typeof setInterval !== 'function') return;
    this.timer = setInterval(() => { void this.flush(); }, this.flushIntervalMs);
    if (typeof this.timer?.unref === 'function') this.timer.unref();
    this.#bindUnload();
  }

  /**
   * 页面/面板被隐藏或卸载时冲刷一次。
   * 缺了它，队列里最后一批事件（最多 200 条）会在关面板/切页时丢掉。
   * 只在浏览器环境绑定；Node 里没有 document/window，直接跳过。
   */
  #bindUnload() {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    this._onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        try { this.heartbeat(); } catch { /* 静默 */ }
        void this.flush();
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._onPageHide = () => {
        try { this.heartbeat(); } catch { /* 静默 */ }
        void this.flush();
      };
      window.addEventListener('pagehide', this._onPageHide);
      window.addEventListener('beforeunload', this._onPageHide);
    }
  }

  #unbindUnload() {
    try {
      if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility);
      if (this._onPageHide && typeof window !== 'undefined') {
        window.removeEventListener?.('pagehide', this._onPageHide);
        window.removeEventListener?.('beforeunload', this._onPageHide);
      }
    } catch {
      // 卸载清理失败不影响关闭
    }
    this._onVisibility = null;
    this._onPageHide = null;
  }

  #stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.#unbindUnload();
  }

  setSuperProps(p) {
    this.superProps = { ...this.superProps, ...normalizeProps(p).props };
    return this;
  }

  identify(userId) {
    this.identified = typeof userId === 'string' ? userId.slice(0, 64) : '';
    return this;
  }

  pageview(pageId, props) {
    if (!this.enabled || this.closed) return false;
    const key = `${this.session.id}|${pageId}`;
    const t = this.now();
    const last = this.lastPageAt.get(key);
    if (last !== undefined && t - last < PAGE_DEDUPE_MS) return false; // 1.5s 同页去重
    this.lastPageAt.set(key, t);
    return this.#emit(pageId, 'pageview', props, { page: { id: pageId } });
  }

  /**
   * 动作事件。
   * @param {string} name 事件名（须在目录里）
   * @param {object} [props] 事件属性
   * @param {{repoRef?: string}} [opts] `repoRef` 是**信封级**字段（服务端据此换码成 repo_dim_id），
   *   不是 props 的一部分——放错层服务端会当作没带仓库。
   */
  event(name, props, opts) {
    if (!this.enabled || this.closed) return false;
    const extra = {};
    const repoRef = String(opts?.repoRef ?? '').trim();
    // 只接受 `owner/repo` 形状；带协议/空格的脏值不上报（服务端换码会失败）
    if (repoRef && /^[^\s/]+\/[^\s/]+$/.test(repoRef) && repoRef.length <= 200) extra.repo_ref = repoRef;
    return this.#emit(name, 'action', props, extra);
  }

  #emit(name, type, props, extra = {}) {
    if (!isValidName(name)) { this.stats.rejected++; return false; }
    if (this.catalog.size && !this.catalog.has(name)) { this.stats.rejected++; return false; }

    const { props: clean, rejected, redacted } = normalizeProps(props);
    this.stats.rejected += rejected;
    this.stats.redacted += redacted;

    const evt = {
      event_id: uuid(),
      name,
      type,
      ts: this.now(),
      ...extra,
      props: { ...this.superProps, ...clean },
      sample: this.sampleRate,
    };
    if (byteLen(evt) > 2048) { this.stats.rejected++; return false; }

    this.queue.push(evt);
    this.stats.queued++;
    if (name === 'tool.invoke') this.stats.toolInvokes++;
    if (type === 'pageview') this.stats.pv++;
    else if (type === 'action') this.stats.events++;
    while (this.queue.length > QUEUE_MAX) {
      const droppedEvt = this.queue.shift();
      this.stats.dropped++;
      if (droppedEvt?.name === 'tool.invoke') this.stats.toolDropped++;
    }
    if (this.queue.length >= this.batchSize) void this.flush();
    return true;
  }

  async flush() {
    if (!this.transport || this.queue.length === 0) return;
    while (this.queue.length) {
      const batch = this.queue.splice(0, this.batchSize);
      const toolBatch = batch.filter((e) => e?.name === 'tool.invoke').length;
      const meta = {
        sdk: { name: 'grape-track', version: '0.1.0', schema: 1 },
        app: this.app,
        device: {
          device_id: this.deviceId,
          session_id: this.#touchSession(),
          ...(this.identified ? { user_id: this.identified } : {}),
        },
      };
      let res;
      try {
        res = await this.transport.send(batch, meta);
      } catch {
        this.stats.dropped += batch.length; // 传输异常：丢弃本批，不重试
        this.stats.toolDropped += toolBatch;
        break;
      }
      if (res && res.ok) {
        this.stats.sent += batch.length;
        continue;
      }
      // 401/403：凭据无效，直接自禁用，避免持续无效请求（丢弃计数与其它失败路径一致）
      if (res && (res.status === 401 || res.status === 403)) {
        this.stats.dropped += batch.length;
        this.stats.toolDropped += toolBatch;
        this.disable();
        break;
      }
      this.stats.dropped += batch.length;
      this.stats.toolDropped += toolBatch;
      break;
    }
  }

  disable() { this.enabled = false; this.#stop(); return this; }
  enable() { this.enabled = true; this.closed = false; this.#start(); return this; }

  /**
   * 对账心跳（方案 §3.4）：把**客户端自己数到的** PV / 事件数 / 丢弃数发给服务端。
   *
   * 数值是"从 tracker 创建至今的累计值"，不是增量——这样心率丢失只会让对账偏保守，
   * 服务端按每个 session 取最大值即可，不会重复累加。
   * 返回值：是否真的发出（节流或没数据时为 false）。
   */
  heartbeat(force = false) {
    if (!this.enabled || this.closed) return false;
    const now = this.now();
    // lastHeartbeatAt === 0 表示"从未发过"，不能被节流（也防自定义时钟导致误判）
    if (!force && this.lastHeartbeatAt > 0 && now - this.lastHeartbeatAt < HEARTBEAT_MIN_MS) return false;
    if (this.stats.pv === 0 && this.stats.events === 0 && this.stats.dropped === 0
      && this.stats.toolInvokes === 0 && this.stats.toolDropped === 0) return false;
    this.lastHeartbeatAt = now;
    return this.#emit('sys.heartbeat', 'sys', {
      local_pv: this.stats.pv,
      local_events: this.stats.events,
      dropped: this.stats.dropped,
      local_tool_invokes: this.stats.toolInvokes,
      local_tool_dropped: this.stats.toolDropped,
    });
  }

  async shutdown() {
    try { this.heartbeat(true); } catch { /* 静默 */ }
    this.closed = true;
    this.#stop();
    await this.flush();
  }

  snapshot() { return { ...this.stats, pending: this.queue.length }; }
}

export function memoryStorage() {
  const m = new Map();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); } };
}