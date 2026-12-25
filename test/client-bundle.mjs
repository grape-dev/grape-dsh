/**
 * 客户端模块 esbuild 现场打包加载器（测试共用）。
 *
 * `src/client/**` 不走 tsc 产物（noEmit + esbuild minify bundle），无法直接 import；
 * 与 takeover-create-e2e 同一套路：用 esbuild 打成 ESM 文本，再以 data URL 动态 import，
 * 每次加载追加实例标记，模拟页面刷新后的全新模块内存态。
 */
import { build } from 'esbuild'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
    clear: () => { map.clear() },
    key: () => null,
    get length() { return map.size },
    dump: () => Object.fromEntries(map.entries()),
  }
}

/** 安装最小浏览器全局（document/window/localStorage/navigator/fetch 由用例覆盖） */
export function installBrowserGlobals() {
  globalThis.sessionStorage = memoryStorage()
  globalThis.localStorage = memoryStorage()
  globalThis.location = { hostname: 'test-host', reload() { /* noop */ } }
  const unrefTimeout = (fn, ms, ...args) => {
    const t = setTimeout(fn, ms, ...args)
    if (t && typeof t.unref === 'function') t.unref()
    return t
  }
  globalThis.window = {
    setTimeout: unrefTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener() { /* noop */ },
    removeEventListener() { /* noop */ },
    location: globalThis.location,
  }
  const listeners = new Map()
  globalThis.document = {
    baseURI: 'http://localhost/',
    hidden: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn()
    },
    querySelector() { return null },
    querySelectorAll() { return [] },
    contains() { return false },
  }
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText() { /* noop */ } } },
    configurable: true,
    writable: true,
  })
  return globalThis.document
}

let instance = 0
const cache = new Map()

export async function loadClientModule(entryCode, { cacheKey = entryCode, nodeRequire = false } = {}) {
  if (!cache.has(cacheKey)) {
    const result = await build({
      stdin: {
        contents: entryCode,
        resolveDir: repoRoot,
        sourcefile: 'client-test-entry.ts',
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      write: false,
      logLevel: 'silent',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"test"' },
      ...(nodeRequire ? {
        banner: {
          js: `import { createRequire as __createRequire } from 'node:module'; var require = __createRequire(${JSON.stringify(resolve(repoRoot, 'package.json'))});`,
        },
      } : {}),
    })
    cache.set(cacheKey, result.outputFiles[0].text)
  }
  instance += 1
  const code = `${cache.get(cacheKey)}\n// instance ${instance}\n`
  const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  return import(url)
}