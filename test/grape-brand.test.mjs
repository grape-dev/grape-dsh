/**
 * 品牌槽开关的行为用例（复审 R2）。
 *
 * 契约（`src/client/grape-brand.tsx`）：三个品牌槽都是**宿主的身份位**，
 * 由 `config.grapeBrand`（默认关）驱动——
 *   · 关：一个槽都不注册（宿主 / OEM 品牌照常显示，不产生 priority -1 的 shadow）；
 *   · 开：`GRAPE_BRAND_SLOT_TARGETS` 的三个槽全注册，且 `priority = -1`（显式压过宿主 0）；
 *   · 再关：逐槽调用 disposer 撤销注册（热还原，无需重启）。
 *
 * 为什么不能在宿主体内渲染断言：客户端模块只有 bundle 产物（`lib/client.js`，单文件
 * envelope，无独立模块面）。所以这里用 esbuild 把 `src/client/grape-brand.tsx` 现编成
 * CJS（react 打桩，只取导出面）喂给假 `ctx.slots` / `ctx.configForms`，对三态逐一断言。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { build } from 'esbuild'

/** 与 `src/client/grape-theme.ts` 的 GRAPE_ENTRY_ID 同值（配置表单的 key 是包名映射的 entry） */
const GRAPE_ENTRY_ID = 'grape-tools'

/** react 打桩：只解析模块面，不渲染组件（组件本体不参与本用例断言） */
const stubReactPlugin = {
  name: 'stub-react-runtime',
  setup(b) {
    b.onResolve({ filter: /^react(-dom)?(\/.*)?$/ }, (args) => ({ path: args.path, namespace: 'react-stub' }))
    b.onLoad({ filter: /.*/, namespace: 'react-stub' }, () => ({
      contents: 'module.exports = { jsx: () => ({}), jsxs: () => ({}), Fragment: Symbol.for("react.fragment") }',
      loader: 'js',
    }))
  },
}

/** 现编客户端模块并加载（node 里没有 JSX 构建链，测试自备一次） */
async function loadBrandModule() {
  const result = await build({
    entryPoints: [new URL('../src/client/grape-brand.tsx', import.meta.url).pathname],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    plugins: [stubReactPlugin],
    logLevel: 'silent',
  })
  const file = join(mkdtempSync(join(tmpdir(), 'grape-brand-')), 'grape-brand.cjs')
  writeFileSync(file, result.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}

const brand = await loadBrandModule()

/**
 * 假客户端 context：`slots.inject` 立即执行 register（宿主语义），
 * `register` 默认返回 disposer；`configForms` 返回可变快照 + 订阅。
 */
function harness({ enabled = false, registerReturnsDisposer = true } = {}) {
  const state = {
    value: { grapeBrand: enabled },
    injected: [],
    registered: [],
    slotDisposed: 0,
    injectDisposed: 0,
  }
  const listeners = new Set()
  const form = {
    getSnapshot: () => ({ value: { ...state.value } }),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const slots = {
    inject(name, register) {
      state.injected.push(name)
      register()
      return () => { state.injectDisposed += 1 }
    },
    register(options, component) {
      const record = { name: options.name, priority: options.priority, component, disposed: false }
      state.registered.push(record)
      if (!registerReturnsDisposer) return undefined
      return () => {
        record.disposed = true
        state.slotDisposed += 1
      }
    },
  }
  return {
    ctx: { slots, configForms: { get: (id) => (id === GRAPE_ENTRY_ID ? form : undefined) } },
    state,
    toggle(next) {
      state.value = { ...state.value, grapeBrand: next }
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

/** 目标槽名（唯一真源 = 模块导出，测试消费它而不是复制一份字面量） */
const TARGET_NAMES = brand.GRAPE_BRAND_SLOT_TARGETS.map(([name]) => name)

test('默认关：绑定后零 inject、零 register（不占宿主品牌位）', () => {
  const h = harness()
  const unbind = brand.bindGrapeBrand(h.ctx)

  assert.deepEqual(h.state.injected, [], '关态不应 inject 任何品牌槽')
  assert.deepEqual(h.state.registered, [], '关态不应注册任何品牌槽（否则会 shadow 宿主品牌）')

  // 快照继续变化（仍是关）也不得偷偷注册
  h.toggle(false)
  assert.equal(h.state.registered.length, 0)

  unbind()
})

test('默认关：configForms 未就绪（拿不到表单）时也不注册、不抛错', () => {
  const state = { registered: [], injected: [] }
  const ctx = {
    slots: {
      inject(name) { state.injected.push(name); return () => {} },
      register(options) { state.registered.push(options.name); return () => {} },
    },
  }
  const unbind = brand.bindGrapeBrand(ctx)
  assert.deepEqual(state.injected, [])
  assert.deepEqual(state.registered, [])
  unbind()
})

test('开启 grapeBrand：三个品牌槽全注册，priority=-1，槽名/组件取自 GRAPE_BRAND_SLOT_TARGETS', () => {
  const h = harness({ enabled: true })
  const unbind = brand.bindGrapeBrand(h.ctx)

  assert.deepEqual(h.state.registered.map((r) => r.name), TARGET_NAMES, '开启态必须注册全部三个品牌槽')
  assert.equal(h.state.registered.length, brand.GRAPE_BRAND_SLOT_TARGETS.length)
  for (const record of h.state.registered) {
    assert.equal(record.priority, -1, `${record.name} 必须用 priority -1 显式 shadow 宿主默认注册`)
  }
  brand.GRAPE_BRAND_SLOT_TARGETS.forEach(([name, component], i) => {
    assert.equal(h.state.registered[i].name, name)
    assert.equal(h.state.registered[i].component, component, `${name} 注册的组件必须来自导出表`)
  })

  unbind()
})

test('关→开→再关：再关时逐槽调用 disposer，注册全部撤销（热还原，无需重启）', () => {
  const h = harness()
  const unbind = brand.bindGrapeBrand(h.ctx)
  assert.equal(h.state.registered.length, 0)

  h.toggle(true)
  assert.equal(h.state.registered.length, brand.GRAPE_BRAND_SLOT_TARGETS.length, '开态必须装上全部槽')

  h.toggle(false)
  assert.equal(h.state.slotDisposed, brand.GRAPE_BRAND_SLOT_TARGETS.length, '关态必须逐槽撤销注册')
  assert.ok(h.state.registered.every((r) => r.disposed), '每个槽的 disposer 都要被调用')

  // 第三次：再开回来仍然全装（disposer 不能把状态卡死）
  h.toggle(true)
  assert.equal(h.state.registered.length, brand.GRAPE_BRAND_SLOT_TARGETS.length * 2)
  assert.equal(h.state.registered.filter((r) => !r.disposed).length, brand.GRAPE_BRAND_SLOT_TARGETS.length)

  unbind()
  assert.equal(h.state.registered.filter((r) => !r.disposed).length, 0, '解绑必须清掉全部注册')
  assert.equal(h.listenerCount(), 0, '解绑必须退订配置表单')

  // 解绑后配置再变也不得继续注册
  const before = h.state.registered.length
  h.toggle(false)
  assert.equal(h.state.registered.length, before)
})

test('宿主 register 不返回 disposer：关闭时只记录告警与否都不得炸，且不误报卸载失败', () => {
  const h = harness({ enabled: true, registerReturnsDisposer: false })
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.join(' ')) }
  try {
    const unbind = brand.bindGrapeBrand(h.ctx)
    assert.equal(h.state.registered.length, brand.GRAPE_BRAND_SLOT_TARGETS.length)

    h.toggle(false)
    unbind()
  } finally {
    console.warn = originalWarn
  }
  assert.deepEqual(warnings, [], `非函数 disposer 不应被当成撤销函数调用（实际告警：${warnings.join(' | ')}）`)
})