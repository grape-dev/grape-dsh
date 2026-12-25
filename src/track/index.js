// 对外入口：createTracker + 传输实现
import { Tracker, memoryStorage } from './core.js';
import events from './catalog.js';

export { hostRoute, http, direct, memory } from './transport.js';
export {
  PAGE_DEDUPE_MS,
  SESSION_IDLE_MS,
  QUEUE_MAX,
  REDACTED,
  normalizeProps,
  isValidName,
  memoryStorage,
} from './core.js';

/**
 * @param {object} opts
 * @param {{id: string, version?: string, channel?: string}} opts.app
 * @param {object} opts.transport  由 hostRoute() / http() / memory() 生成
 */
export function createTracker(opts = {}) {
  const app = { id: 'grape-dsh', ...(opts.app ?? {}) };
  return new Tracker({
    ...opts,
    app,
    catalog: opts.catalog ?? events,
    storage: opts.storage ?? browserStorage(),
  });
}

function browserStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
      };
    }
  } catch {
    // 隐私模式等：退回内存
  }
  return memoryStorage();
}