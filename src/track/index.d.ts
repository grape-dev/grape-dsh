// 手写类型声明（骨架阶段先用 JS 实现，见 README）

export interface CatalogPropSchema {
  type?: 'string' | 'integer' | 'boolean';
  enum?: string[];
  min?: number;
  max?: number;
}

export interface CatalogEvent {
  name: string;
  type: 'pageview' | 'action' | 'sys';
  props?: Record<string, CatalogPropSchema>;
  carriesRepoRef?: boolean;
}

export interface Catalog {
  schema: number;
  owner: string;
  events: CatalogEvent[];
}

export interface AppInfo {
  id: string;
  version?: string;
  channel?: string;
}

export interface SendResult {
  ok: boolean;
  status?: number;
  accepted?: number;
  rejected?: number;
  code?: string;
}

export interface Transport {
  name: string;
  send(batch: object[], meta: object): Promise<SendResult>;
  sent?: object[];
}

export interface TrackerOptions {
  app?: AppInfo;
  transport?: Transport;
  enabled?: boolean;
  flushIntervalMs?: number;
  batchSize?: number;
  sampleRate?: number;
  catalog?: Catalog;
  now?: () => number;
  storage?: { get(k: string): string | null; set(k: string, v: string): void };
}

export interface TrackerStats {
  queued: number;
  sent: number;
  dropped: number;
  rejected: number;
  redacted: number;
  pv: number;
  events: number;
  toolInvokes: number;
  toolDropped: number;
  pending: number;
}

/**
 * 注意：运行时 **不导出** Tracker（`index.js` 只导出 createTracker 等 11 个符号）。
 * 这里不加 export，避免 `import { Tracker }` 通过类型检查却在运行期拿到 undefined。
 * 需要类型时用 `ReturnType<typeof createTracker>`。
 */
declare class Tracker {
  constructor(opts?: TrackerOptions);
  enabled: boolean;
  closed: boolean;
  deviceId: string;
  queue: object[];
  pageview(pageId: string, props?: Record<string, unknown>): boolean;
  event(name: string, props?: Record<string, unknown>, opts?: { repoRef?: string }): boolean;
  setSuperProps(props: Record<string, unknown>): this;
  identify(userId: string): this;
  flush(): Promise<void>;
  heartbeat(force?: boolean): boolean;
  disable(): this;
  enable(): this;
  shutdown(): Promise<void>;
  snapshot(): TrackerStats;
}

export declare function createTracker(opts?: TrackerOptions): Tracker;

export declare function hostRoute(path?: string, opts?: { timeoutMs?: number }): Transport;
export declare function http(opts: {
  endpoint: string;
  appKey?: string;
  appVersion?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}): Transport;
export declare function direct(opts: {
  baseUrl: string;
  path?: string;
  token?: string;
  appId?: string;
  appVersion?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}): Transport;
export declare function memory(): Transport & { sent: object[] };

export declare const PAGE_DEDUPE_MS: number;
export declare const SESSION_IDLE_MS: number;
export declare const QUEUE_MAX: number;
export declare const REDACTED: string;

export declare function normalizeProps(props: unknown): { props: Record<string, unknown>; rejected: number };
export declare function isValidName(name: string): boolean;
export declare function memoryStorage(): {
  get(k: string): string | null;
  set(k: string, v: string): void;
};