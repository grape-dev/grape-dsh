/**
 * 聊天消息 Markdown 子集的纯解析（无 React / DOM / Node 依赖）。
 *
 * 支持：围栏代码块 / 无序/有序列表 / 段落 / 行内代码 / 粗体 / http(s) 链接。
 * 不渲染 HTML、图片、表格；链接只允许 http(s)。
 */

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'image'; alt: string; src: string }

export type ChatBlock =
  | { type: 'code'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; text: string }
  | { type: 'paragraph'; text: string }

const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|!\[[^\]]*\]\([^)\s]+\)|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\[chat_img:[^\]\s]+\])/g
const LINK_RE = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/
const IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/
const CHAT_IMG_RE = /^\[chat_img:([^\]\s]+)\]$/

/** 行内 Markdown → token；无法识别的片段按纯文本保留。 */
export function parseInline(text: string): InlineToken[] {
  const out: InlineToken[] = []
  let last = 0
  for (const m of text.matchAll(INLINE_RE)) {
    const raw = m[0]
    const idx = m.index ?? 0
    if (idx > last) out.push({ type: 'text', text: text.slice(last, idx) })
    if (raw.startsWith('**') && raw.endsWith('**') && raw.length > 4) {
      out.push({ type: 'strong', text: raw.slice(2, -2) })
    } else if (raw.startsWith('`') && raw.endsWith('`') && raw.length > 2) {
      out.push({ type: 'code', text: raw.slice(1, -1) })
    } else {
      const chatImg = raw.match(CHAT_IMG_RE)
      const mdImg = raw.match(IMAGE_RE)
      const link = raw.match(LINK_RE)
      if (chatImg) out.push({ type: 'image', alt: '图片', src: chatImg[1] })
      else if (mdImg) out.push({ type: 'image', alt: mdImg[1] || '图片', src: mdImg[2] })
      else if (link) out.push({ type: 'link', text: link[1], href: link[2] })
      else out.push({ type: 'text', text: raw })
    }
    last = idx + raw.length
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) })
  return out.length > 0 ? out : [{ type: 'text', text }]
}

/** 块级 Markdown → 代码块 / 列表 / 段落。 */
export function parseChatMarkdown(text: string): ChatBlock[] {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks: ChatBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = line.match(/^\s*```\s*([\w-]*)\s*$/)
    if (fence) {
      const lang = fence[1] || ''
      const body: string[] = []
      i += 1
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({ type: 'code', lang, text: body.join('\n') })
      continue
    }
    if (!line.trim()) { i += 1; continue }
    const heading = line.match(/^\s*(#{1,6})\s+(.*)$/)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] })
      i += 1
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push({ type: 'quote', text: quote.join('\n') })
      continue
    }
    const list = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)$/)
    if (list) {
      const ordered = /^\s*\d+\./.test(line)
      const items: string[] = []
      while (i < lines.length) {
        const m = lines[i].match(/^\s*(?:[-*]|\d+\.)\s+(.*)$/)
        if (!m) break
        items.push(m[1])
        i += 1
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[i])) {
      para.push(lines[i])
      i += 1
    }
    blocks.push({ type: 'paragraph', text: para.join('\n') })
  }
  return blocks.length > 0 ? blocks : [{ type: 'paragraph', text: String(text ?? '') }]
}