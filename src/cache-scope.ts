/**
 * 配置身份指纹（缓存作用域）。
 *
 * 面板代理（`panel-api.ts`）与 AI 工具层（`tools/*`）两层缓存共用同一口径：
 * 缓存键带 `baseUrl + token 指纹`，换账号/换环境后旧键不再命中，避免把上一账号的
 * issue 详情返回给新环境（Issue #27 C2 的原始动因，Issue #65 复用）。
 *
 * token **不落明文**：只取 SHA-256 前 12 位用于区分。
 */

import { createHash } from 'node:crypto'

/** 取数配置里参与身份计算的两个字段 */
export interface ScopeConfig {
  baseUrl?: string
  token?: string
}

/**
 * 计算配置身份指纹；`baseUrl` 与 `token` 都为空时返回空串（调用方据此决定是否加前缀）。
 *
 * 归一规则：`baseUrl` 只去尾部斜杠 —— 同一站点带不带 `/` 必须算同一个环境
 * （与 pins 侧 `normalizeGrapeEnv` 的「只去尾部斜杠」口径一致）。
 */
export function configScope(cfg: ScopeConfig): string {
  try {
    const base = String(cfg.baseUrl ?? '').trim().replace(/\/+$/, '')
    const token = String(cfg.token ?? '')
    if (!base && !token) return ''
    return `${base}|${token ? createHash('sha256').update(token).digest('hex').slice(0, 12) : ''}`
  } catch {
    return ''
  }
}