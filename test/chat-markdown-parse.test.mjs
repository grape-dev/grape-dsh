import test from 'node:test'
import assert from 'node:assert/strict'

import { parseChatMarkdown, parseInline } from '../lib/chat-markdown-parse.js'

test('parseInline：文本/粗体/行内代码/http(s) 链接', () => {
  const t = parseInline('你好 **重点** 和 `code`，见 [文档](https://example.com/a)')
  assert.deepEqual(t.map((x) => x.type), ['text', 'strong', 'text', 'code', 'text', 'link'])
  assert.equal(t[1].text, '重点')
  assert.equal(t[3].text, 'code')
  assert.equal(t[5].href, 'https://example.com/a')
})

test('parseInline：非 http 链接不识别，HTML 原样保留为文本', () => {
  const t = parseInline('<script>alert(1)</script> [x](javascript:alert(1))')
  assert.ok(t.every((x) => x.type === 'text'))
  assert.ok(t.map((x) => x.text).join('').includes('<script>'))
})

test('parseChatMarkdown：代码块与语言标记', () => {
  const b = parseChatMarkdown('前\n```ts\nconst a = 1\n```\n后')
  assert.equal(b.length, 3)
  assert.deepEqual(b[1], { type: 'code', lang: 'ts', text: 'const a = 1' })
})

test('parseChatMarkdown：标题与引用', () => {
  const b = parseChatMarkdown('## 结论\n> 先看日志\n> 再复现\n正文')
  assert.equal(b[0].type, 'heading')
  assert.equal(b[0].level, 2)
  assert.equal(b[0].text, '结论')
  assert.deepEqual(b[1], { type: 'quote', text: '先看日志\n再复现' })
  assert.deepEqual(b[2], { type: 'paragraph', text: '正文' })
})

test('parseChatMarkdown：无序/有序列表', () => {
  const b = parseChatMarkdown('- a\n- b\n\n1. c\n2. d')
  assert.equal(b.length, 2)
  assert.deepEqual(b[0], { type: 'list', ordered: false, items: ['a', 'b'] })
  assert.deepEqual(b[1], { type: 'list', ordered: true, items: ['c', 'd'] })
})

test('parseInline：平台聊天图片标记与 Markdown 图片', () => {
  const a = parseInline('看这个 [chat_img:/api/chat/image/c/a.png]')
  assert.equal(a[1].type, 'image')
  assert.equal(a[1].src, '/api/chat/image/c/a.png')
  const b = parseInline('![截图](https://example.com/x.png)')
  assert.deepEqual(b[0], { type: 'image', alt: '截图', src: 'https://example.com/x.png' })
})

test('parseChatMarkdown：段落保留换行，空文本有兜底', () => {
  const b = parseChatMarkdown('第一行\n第二行')
  assert.deepEqual(b, [{ type: 'paragraph', text: '第一行\n第二行' }])
  assert.deepEqual(parseChatMarkdown(''), [{ type: 'paragraph', text: '' }])
})