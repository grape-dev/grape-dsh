/**
 * 「下拉框可见性」样式契约测试（Issue #46）。
 *
 * 背景：`FeedbackDialog` 的「类型」下拉框首次打开看不到框 —— 边框/底色用的
 * `border-l3` + `bg-layer-3` 与兄弟输入框（`border-l4` + `bg-layer-1`）不一致，
 * 且底色与弹层底 `bg-layer-2` 零对比。`CreateIssueForm`「流水线」与
 * `GrapeFocusPanel`「移交流水线」是同一段复制粘贴的内联样式，属同一缺陷。
 *
 * 跑的是构建产物 `lib/client.js`（`npm test` 先 build）：宿主体内无法渲染断言，
 * 所以把契约落在**实际发布的 CSS 与 JSX props** 上：
 *   · `.gu-select` 必须存在，且边框/底色 token 与 `.gu-input-wrap` 同源；
 *   · 聚焦态必须给主色边框（`data-modal-autofocus` 首屏即聚焦，不能依赖悬停）；
 *   · 几何与同表单输入框一致（32px 高 / radius-md / 13px）；
 *   · 全部 `<select>` 都用 `gu-select`，不再内联 border/background（防第四次复制）；
 *   · 不出现 `var(--token, fallback)` 兜底色值（与 check:ui 规则 4 同口径）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** 取 `selector { ... }` 规则体；不存在返回空串 */
function rule(selector) {
  const start = bundle.indexOf(`${selector} {`)
  if (start < 0) return ''
  const end = bundle.indexOf('}', start)
  return bundle.slice(start, end + 1)
}

/** 取所有 `<select>` 的 props 文本（按花括号配平，避免误取相邻控件） */
function selectProps() {
  const out = []
  const needle = '"select",'
  let idx = bundle.indexOf(needle)
  while (idx >= 0) {
    const open = bundle.indexOf('{', idx)
    let depth = 0
    let end = open
    for (let i = open; i < bundle.length; i += 1) {
      const ch = bundle[i]
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) { end = i; break }
      }
    }
    out.push(bundle.slice(open, end + 1))
    idx = bundle.indexOf(needle, end)
  }
  return out
}

const selectRule = rule('.gu-select')
const focusRule = rule('.gu-select:focus')

test('CSS：.gu-select 存在，边框/底色 token 与同表单输入框一致（border-l4 + bg-layer-1）', () => {
  assert.ok(selectRule, '缺少 .gu-select 规则（三处下拉框仍各写内联样式）')
  assert.match(selectRule, /border:\s*\.5px solid var\(--dsw-alias-border-l4\);/, selectRule)
  assert.match(selectRule, /background:\s*var\(--dsw-alias-bg-layer-1\);/, selectRule)
  // 缺陷 token 不得回流
  assert.doesNotMatch(selectRule, /--dsw-alias-border-l3/)
  assert.doesNotMatch(selectRule, /--dsw-alias-bg-layer-3/)
})

test('CSS：聚焦态给主色边框（autofocus 首屏即聚焦，不依赖悬停）', () => {
  assert.ok(focusRule, '缺少 .gu-select:focus 规则')
  assert.match(focusRule, /border-color:\s*var\(--dsw-alias-state-business-primary\);/)
  // 键盘聚焦保留 focus ring（与 .gu-btn:focus-visible 同口径），不因 outline:none 丢掉可访问性提示
  const ringRule = rule('.gu-select:focus-visible')
  assert.ok(ringRule, '缺少 .gu-select:focus-visible 规则')
  assert.match(ringRule, /outline:\s*var\(--dsw-focus-ring-width\) solid var\(--dsw-focus-ring-color\);/)
})

test('CSS：几何与 .gu-input-wrap 对齐（32px 高 / radius-md / 13px）', () => {
  const inputWrap = rule('.gu-input-wrap')
  assert.ok(inputWrap, '缺少 .gu-input-wrap 规则')
  for (const decl of ['height: 32px;', 'border-radius: var(--dsw-radius-md);', 'width: 100%;']) {
    assert.ok(inputWrap.includes(decl), `.gu-input-wrap 应含 ${decl}`)
    assert.ok(selectRule.includes(decl), `.gu-select 应含 ${decl}（与输入框同几何）`)
  }
  assert.match(selectRule, /font-size:\s*13px;/)
  assert.match(selectRule, /color:\s*var\(--dsw-alias-label-primary\);/)
})

test('组件：全部 <select> 统一 className="gu-select"，不再内联 border/background', () => {
  const props = selectProps()
  assert.equal(props.length, 4, `预期 4 处 <select>（FeedbackDialog / CreateIssueForm / GrapeFocusPanel / GrapeChatPanel），实际 ${props.length}`)
  for (const [i, p] of props.entries()) {
    assert.match(p, /className:\s*"gu-select"/, `第 ${i + 1} 处 <select> 未使用 gu-select：${p.slice(0, 200)}`)
    assert.doesNotMatch(p, /\bborder:/, `第 ${i + 1} 处 <select> 仍有内联 border`)
    assert.doesNotMatch(p, /\bbackground:/, `第 ${i + 1} 处 <select> 仍有内联 background`)
  }
})

test('CSS：.gu-select 不引入 var(--token, fallback) 兜底色值', () => {
  assert.doesNotMatch(selectRule, /var\(\s*--(dsw|dsh)-[a-z0-9-]+\s*,/)
  assert.doesNotMatch(focusRule, /var\(\s*--(dsw|dsh)-[a-z0-9-]+\s*,/)
})