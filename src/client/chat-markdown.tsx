/**
 * 聊天消息 Markdown 子集的 React 渲染（解析见 `../chat-markdown-parse.ts`）。
 *
 * 图片只允许 http(s) 或 `/api/chat/image/`（相对路径用配置的 Grape baseUrl 拼接）。
 */

import type { ReactNode } from 'react'
import { parseChatMarkdown, parseInline, type InlineToken } from '../chat-markdown-parse.js'

function imageSrc(src: string, base: string): string {
  if (/^https?:\/\//i.test(src)) return src
  if (src.startsWith('/api/chat/image/') && base) return `${base.replace(/\/+$/, '')}${src}`
  return ''
}

function Inline({ tokens, imageBase }: { tokens: InlineToken[]; imageBase: string }): ReactNode {
  return (
    <>
      {tokens.map((t, i) => {
        if (t.type === 'strong') return <strong key={i}>{t.text}</strong>
        if (t.type === 'code') {
          return (
            <code
              key={i}
              style={{
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12,
                padding: '0 3px',
                borderRadius: 'var(--dsw-radius-xs)',
                background: 'var(--dsw-alias-bg-layer-1)',
              }}
            >
              {t.text}
            </code>
          )
        }
        if (t.type === 'link') {
          return (
            <a key={i} href={t.href} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--dsw-alias-state-business-primary)' }}>
              {t.text}
            </a>
          )
        }
        if (t.type === 'image') {
          const src = imageSrc(t.src, imageBase)
          if (!src) return <span key={i}>{t.alt}</span>
          return (
            <img
              key={i}
              src={src}
              alt={t.alt}
              style={{ display: 'block', maxWidth: '100%', maxHeight: 240, marginTop: 4, borderRadius: 'var(--dsw-radius-sm)' }}
            />
          )
        }
        return <span key={i}>{t.text}</span>
      })}
    </>
  )
}

/** 渲染一条消息的 Markdown 子集。 */
export function ChatMarkdown({ text, imageBase = '' }: { text: string; imageBase?: string }): ReactNode {
  const blocks = parseChatMarkdown(text)
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === 'code') {
          return (
            <pre
              key={i}
              style={{
                margin: '6px 0',
                padding: '8px 10px',
                borderRadius: 'var(--dsw-radius-sm)',
                border: '0.5px solid var(--dsw-alias-border-l3)',
                background: 'var(--dsw-alias-bg-layer-1)',
                overflowX: 'auto',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12,
                lineHeight: '18px',
                whiteSpace: 'pre',
              }}
            >
              <code>{b.text}</code>
            </pre>
          )
        }
        if (b.type === 'heading') {
          return (
            <div key={i} style={{ fontSize: 14, fontWeight: 600, lineHeight: '20px', margin: i === 0 ? '0 0 4px' : '10px 0 4px' }}>
              <Inline tokens={parseInline(b.text)} imageBase={imageBase} />
            </div>
          )
        }
        if (b.type === 'quote') {
          return (
            <blockquote
              key={i}
              style={{
                margin: '6px 0',
                padding: '2px 0 2px 10px',
                borderLeft: '3px solid var(--dsw-alias-border-l3)',
                color: 'var(--dsw-alias-label-secondary)',
                whiteSpace: 'pre-wrap',
              }}
            >
              <Inline tokens={parseInline(b.text)} imageBase={imageBase} />
            </blockquote>
          )
        }
        if (b.type === 'list') {
          return (
            <ul key={i} style={{ margin: '4px 0', paddingLeft: 18, listStyleType: b.ordered ? 'decimal' : 'disc' }}>
              {b.items.map((item, j) => (
                <li key={j} style={{ margin: '2px 0' }}>
                  <Inline tokens={parseInline(item)} imageBase={imageBase} />
                </li>
              ))}
            </ul>
          )
        }
        return (
          <div key={i} style={{ whiteSpace: 'pre-wrap' }}>
            <Inline tokens={parseInline(b.text)} imageBase={imageBase} />
          </div>
        )
      })}
    </>
  )
}