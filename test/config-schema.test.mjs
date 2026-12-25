import test from 'node:test'
import assert from 'node:assert/strict'

import { Config } from '../lib/index.js'

/**
 * 回归：dsh 设置表单按**运行时 schema**（`z.object`）校验写入。
 *
 * 只把字段加进 TS `Config` 接口、客户端面板也做了输入框，但运行时 schema 没声明时，
 * 主机写入会被拒绝 → 用户点「保存」看到「保存失败」。0.5.1 的 deviceName 就是这么踩的。
 *
 * 因此这里把「面板会写的字段」逐个钉进断言：任何一边漏声明，这条测试就红。
 */
const PANEL_FIELDS = ['bin', 'baseUrl', 'token', 'deviceName', 'timeout', 'confirmWrites', 'grapeTheme', 'autoWatchOnCreate', 'grapeBrand']

test('Config schema 声明了设置面板会写的全部字段（缺一个就会「保存失败」）', () => {
  const fields = Object.keys(Config.dict ?? {})
  for (const field of PANEL_FIELDS) {
    assert.ok(
      fields.includes(field),
      `Config schema 缺少字段 ${field}：客户端面板写它会被 dsh 主机拒绝（表现为保存失败）`,
    )
  }
})

test('Config schema：deviceName 可校验写入，且默认空串（未配置时按 dsh-<host> 生成）', () => {
  assert.doesNotThrow(() => Config({ deviceName: 'dsh-worker-001' }))
  assert.doesNotThrow(() => Config({}))
  const schema = Config.dict.deviceName
  const node = schema?.refs?.[schema?.uid] ?? schema
  assert.equal(node?.type, 'string')
  assert.equal(node?.meta?.default, '')
})

test('Config schema：grapeBrand 默认 false、严格布尔解析（装上插件不擅自替换宿主品牌）', () => {
  // schema 语义：字段存在不等于语义正确——默认值/类型/热生效标记都要钉住
  const node = Config.dict.grapeBrand
  assert.equal(node?.type, 'boolean')
  assert.equal(node?.meta?.default, false, 'grapeBrand 默认必须为 false（品牌槽是宿主的身份位）')
  assert.equal(node?.meta?.volatile, true, 'grapeBrand 必须 volatile：勾选/取消立即生效，无需重启')

  // 解析：未配置取默认值；显式布尔按值；非布尔一律拒绝（面板只写布尔）
  assert.equal(Config({}).grapeBrand.get(), false)
  assert.equal(Config({ grapeBrand: true }).grapeBrand.get(), true)
  assert.equal(Config({ grapeBrand: false }).grapeBrand.get(), false)
  assert.throws(() => Config({ grapeBrand: 'true' }), /expected boolean/)
  assert.throws(() => Config({ grapeBrand: 1 }), /expected boolean/)
})

test('Config schema：clientChannel 接受 auto / dsh / aishell，默认 auto（按环境自动识别）', () => {
  assert.equal(Config.dict.clientChannel.meta?.default, 'auto')
  assert.doesNotThrow(() => Config({ clientChannel: 'auto' }))
  assert.doesNotThrow(() => Config({ clientChannel: 'dsh' }))
  assert.doesNotThrow(() => Config({ clientChannel: 'aishell' }))
  assert.throws(() => Config({ clientChannel: 'web' }))
})
test('Config schema：autoWatchOnCreate 默认 true（新建需求后自动进入观察）', () => {
  assert.equal(Config.dict.autoWatchOnCreate.meta?.default, true, '缺省视为 true：旧配置无需迁移')
  assert.doesNotThrow(() => Config({ autoWatchOnCreate: false }))
  assert.doesNotThrow(() => Config({ autoWatchOnCreate: true }))
  assert.doesNotThrow(() => Config({}), '不写该字段的旧配置必须仍然合法')
  assert.throws(() => Config({ autoWatchOnCreate: 'no' }), '类型必须是 boolean')
})

test('Config schema：autoWatchOnCreate 是 volatile（改开关即时生效，无需重启）', () => {
  const schema = Config.dict.autoWatchOnCreate
  const node = schema?.refs?.[schema?.uid] ?? schema
  assert.equal(node?.type, 'boolean')
  assert.equal(node?.meta?.default, true)
  // volatile 的值是 live getter：设置表单改完即被读到（与 confirmWrites / grapeTheme 同口径）
  const v = Config({ autoWatchOnCreate: false })
  const field = v.autoWatchOnCreate
  assert.equal(typeof field?.get, 'function', '必须可热读（.volatile()）')
  assert.equal(field.get(), false)
})
