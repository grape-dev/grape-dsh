/**
 * Grape 宿主应用身份与版本头（Issue #86 B 基线）。
 *
 * 供服务端按通道派生容量基线 / 交叉校验（不替代宿主工具事件 A）。
 * 版本号从包根 package.json 读取，不在源码里硬编码，避免发版后漂移。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const GRAPE_APP_ID = 'grape-dsh'
export const HEADER_APP_ID = 'x-grape-app'
export const HEADER_APP_VERSION = 'x-grape-app-version'
export const HEADER_APP_VERSION_ALIAS = 'x-grape-version'
export const ENV_APP_ID = 'GRAPE_APP_ID'
export const ENV_APP_VERSION = 'GRAPE_APP_VERSION'

let cachedVersion = ''

export function readPluginVersion(): string {
  if (cachedVersion) return cachedVersion
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    cachedVersion = typeof pkg?.version === 'string' && pkg.version ? pkg.version : '0.0.0-dev'
  } catch {
    cachedVersion = '0.0.0-dev'
  }
  return cachedVersion
}

export function appHeaders(version: string = readPluginVersion()): Record<string, string> {
  const v = String(version || readPluginVersion())
  return {
    [HEADER_APP_ID]: GRAPE_APP_ID,
    [HEADER_APP_VERSION]: v,
    [HEADER_APP_VERSION_ALIAS]: v,
  }
}

export function cliAppEnv(version: string = readPluginVersion()): Record<string, string> {
  return {
    [ENV_APP_ID]: GRAPE_APP_ID,
    [ENV_APP_VERSION]: String(version || readPluginVersion()),
  }
}
