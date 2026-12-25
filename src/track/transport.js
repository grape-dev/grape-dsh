// 传输层：网络只发生在这里。
// hostRoute —— 插件宿主路由（同源，无凭据，默认）
// http      —— 直连（Grape Web 后续用，需 CORS + app_key）
// memory    —— 测试用

/**
 * @param {string} path 同源相对路径，例如 'grape-worker-api/track'
 * @param {{timeoutMs?: number, fetchImpl?: Function, base?: string}} opts
 *        base：浏览器留空（走 document.baseURI）；Node / 测试里传绝对地址
 */
export function hostRoute(path = 'grape-worker-api/track', opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 2000;
  return {
    name: 'hostRoute',
    async send(batch, meta) {
      const fetchFn = opts.fetchImpl ?? globalThis.fetch;
      if (typeof fetchFn !== 'function') return { ok: false, status: 0, code: 'NO_FETCH' };
      const rel = path.replace(/^\/+/, '');
      const url = opts.base
        ? new URL(rel, opts.base).toString()
        : (typeof document !== 'undefined' && document.baseURI
          ? new URL(rel, document.baseURI).toString()
          : `/${rel}`);

      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sdk: meta.sdk, app: meta.app, device: meta.device, batch }),
          signal: ac?.signal,
          keepalive: true,
        });
        const data = await res.json().catch(() => ({}));
        return {
          ok: res.ok,
          status: res.status,
          accepted: data.accepted ?? 0,
          rejected: data.rejected ?? 0,
          code: data.code,
        };
      } catch {
        return { ok: false, status: 0, code: 'NETWORK' };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

/**
 * 直连模式：endpoint 是完整 URL（宿主 Node 进程直连 /api/track/collect）。
 * 头带 Authorization（有 token 时）、x-grape-app 与应用版本头。
 */
export function http({
  endpoint,
  appKey,
  appVersion,
  token,
  timeoutMs = 3000,
  fetchImpl,
  headers = {},
} = {}) {
  return {
    name: 'http',
    async send(batch, meta) {
      const fetchFn = fetchImpl ?? globalThis.fetch;
      if (!endpoint || typeof fetchFn !== 'function') return { ok: false, status: 0, code: 'BAD_CONFIG' };
      const appId = appKey || meta?.app?.id || 'grape-dsh';
      const version = appVersion || meta?.app?.version || '';
      const reqHeaders = {
        'content-type': 'application/json',
        'x-grape-app': appId,
        ...(version ? { 'x-grape-app-version': version, 'x-grape-version': version } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      };
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({ sdk: meta.sdk, app: meta.app, device: meta.device, batch }),
          signal: ac?.signal,
        });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, accepted: data.accepted ?? 0, rejected: data.rejected ?? 0, code: data.code };
      } catch {
        return { ok: false, status: 0, code: 'NETWORK' };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

/** 直连收数口（/api/track/collect）的便捷构造：baseUrl + token → http transport。 */
export function direct({
  baseUrl,
  path = '/api/track/collect',
  token,
  appId = 'grape-dsh',
  appVersion,
  ...opts
} = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return http({
    endpoint: `${base}${path}`,
    appKey: appId,
    appVersion,
    token,
    ...opts,
  });
}

/** 测试用：把批次收进数组，永远成功。 */
export function memory() {
  const sent = [];
  return {
    name: 'memory',
    sent,
    async send(batch) {
      sent.push(...batch);
      return { ok: true, status: 202, accepted: batch.length, rejected: 0 };
    },
  };
}