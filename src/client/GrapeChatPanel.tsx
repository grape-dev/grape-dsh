/**
 * 左侧栏「Grape 对话」全局面板 —— 双栏：
 *   左：issue 会话列表（只有点击才 ensure）
 *   右：对话内容
 *
 * 左侧栏本身只保留一个 Grape 入口；会话层级放在面板内部，避免 DSH 扁平
 * `sidebar.panellist` 做不出树形/右键的问题。
 *
 * 支持：Markdown 子集 / 图片附件 / 复制 / 失败重试 / 停止等待 / 轮询同步 /
 * 删除会话 / 平台会话深链 / 窄屏单栏。
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { writeClipboard } from './ui/primitives.js'
import { getBaseUrl } from './browse-store.js'
import { track, useTrackError, useTrackPage } from './track.js'
import { grapeIssueChatUrl } from '../focus.js'
import { ChatMarkdown } from './chat-markdown.js'
import {
  closeChat,
  conversationTarget,
  deleteConversation,
  getChatState,
  loadConversations,
  loadOlderChat,
  openChatFor,
  recallChat,
  refreshChat,
  retryChat,
  sendChat,
  subscribeChat,
  type ChatMessage,
  type ChatState,
  type ChatTarget,
} from './chat-store.js'
import type { ChatConversationItem } from '../chat-api.js'

const MUTED = 'var(--dsw-alias-label-secondary)'
const TEXT = 'var(--dsw-alias-label-primary)'
const BORDER = 'var(--dsw-alias-border-l3)'
const BUBBLE = 'var(--dsw-radius-md)'
const SMALL_RADIUS = 'var(--dsw-radius-sm)'
const LAYER_1 = 'var(--dsw-alias-bg-layer-1)'
const LAYER_2 = 'var(--dsw-alias-bg-layer-2)'
const LAYER_3 = 'var(--dsw-alias-bg-layer-3)'
const ERROR = 'var(--dsw-alias-state-error-primary)'

const MAX_IMAGES = 3
const MAX_IMAGE_BYTES = 2 * 1024 * 1024

interface ChatImage {
  name: string
  dataUrl: string
  b64: string
}

/** 左侧导航行图标（16px；`sidebar.panellist` 用） */
export function GrapeChatIcon(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M3 3.5h10a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 13 11.5H7.5L4.5 14v-2.5H3A1.5 1.5 0 0 1 1.5 10V5A1.5 1.5 0 0 1 3 3.5Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="5.5" cy="7.8" r="0.8" fill="currentColor" />
      <circle cx="8" cy="7.8" r="0.8" fill="currentColor" />
      <circle cx="10.5" cy="7.8" r="0.8" fill="currentColor" />
    </svg>
  )
}

function useChat(): ChatState {
  const [state, setState] = useState<ChatState>(() => getChatState())
  useEffect(() => subscribeChat(() => setState(getChatState())), [])
  return state
}

function fmtTime(iso: string): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const d = new Date(t)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

function convLabel(c: ChatConversationItem): string {
  const raw = (c.title || '').trim().replace(/^Issue\s+#\S+\s*[·:：-]?\s*/i, '')
  return raw ? `#${c.issueNumber} · ${raw}` : `#${c.issueNumber}`
}

/** `gitcode:owner/repo` → `owner/repo`（选择器里不展示平台前缀） */
function repoLabel(repoKey: string): string {
  const idx = repoKey.indexOf(':')
  return idx >= 0 ? repoKey.slice(idx + 1) : repoKey
}

const REPO_STORE_KEY = 'grape-dsh.chat.repo.v1'

function readSavedRepo(): string {
  try { return localStorage.getItem(REPO_STORE_KEY) || '' } catch { return '' }
}

function saveRepo(repoKey: string): void {
  try { localStorage.setItem(REPO_STORE_KEY, repoKey) } catch { /* 忽略存储失败 */ }
}

function TextButton(props: { onClick: () => void; children: ReactNode; danger?: boolean }): ReactNode {
  return (
    <button
      type="button"
      onClick={props.onClick}
      style={{
        background: 'transparent',
        border: 'none',
        padding: '2px 4px',
        cursor: 'pointer',
        fontSize: 13,
        color: props.danger ? ERROR : MUTED,
      }}
    >
      {props.children}
    </button>
  )
}

function MessageRow({ m, imageBase, onRecall }: { m: ChatMessage; imageBase: string; onRecall: (m: ChatMessage) => void }): ReactNode {
  const mine = m.role === 'user'
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    setCopied(await writeClipboard(m.content))
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
        <span style={{ fontSize: 12, color: MUTED }}>{mine ? '我' : (m.role === 'assistant' ? 'Grape' : m.role)}</span>
        <span style={{ fontSize: 12, color: MUTED }}>{fmtTime(m.createdAt)}</span>
      </div>
      <div
        style={{
          maxWidth: '80%',
          padding: '10px 12px',
          borderRadius: BUBBLE,
          fontSize: 'var(--dsh-content-font-size)',
          lineHeight: '22px',
          wordBreak: 'break-word',
          color: TEXT,
          background: mine
            ? 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-2))'
            : LAYER_2,
          border: `1px solid ${m.failed ? ERROR : BORDER}`,
        }}
      >
        {m.previews?.length ? (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: m.content ? 6 : 0 }}>
            {m.previews.map((src, i) => (
              <img
                key={i}
                src={src}
                alt="图片"
                style={{ maxWidth: 160, maxHeight: 160, objectFit: 'cover', borderRadius: SMALL_RADIUS }}
              />
            ))}
          </div>
        ) : null}
        <ChatMarkdown text={m.content} imageBase={imageBase} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
        {m.failed ? (
          <>
            <span style={{ fontSize: 13, color: ERROR }}>发送失败</span>
            {m.clientId ? <TextButton danger onClick={() => retryChat(m.clientId as string)}>重试</TextButton> : null}
          </>
        ) : null}
        {mine && m.id > 0 && !m.failed ? <TextButton onClick={() => onRecall(m)}>撤回</TextButton> : null}
        {!mine ? <TextButton onClick={() => void copy()}>{copied ? '已复制' : '复制'}</TextButton> : null}
      </div>
    </div>
  )
}

function readImage(file: File): Promise<ChatImage | null> {
  if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_BYTES) return Promise.resolve(null)
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result || '')
      const comma = dataUrl.indexOf(',')
      if (comma < 0) return resolve(null)
      resolve({ name: file.name, dataUrl, b64: dataUrl.slice(comma + 1) })
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

function ConversationList(props: {
  conversations: ChatConversationItem[]
  repos: string[]
  repo: string
  onRepo: (repoKey: string) => void
  target: ChatTarget | null
  query: string
  onQuery: (q: string) => void
  onOpen: (t: ChatTarget) => void
  onDelete: (c: ChatConversationItem) => void
  activeRef: RefObject<HTMLDivElement | null>
}): ReactNode {
  const q = props.query.trim().toLowerCase()
  const rows = props.conversations.filter((c) => {
    if (!c.issueNumber) return false
    if (props.repo && c.repoKey !== props.repo) return false
    if (!q) return true
    return `${c.title} ${c.issueNumber} ${c.repoKey}`.toLowerCase().includes(q)
  })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ padding: '10px 12px', borderBottom: `1px solid ${BORDER}` }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>Issue 会话</span>
          <span style={{ fontSize: 12, color: MUTED }}>{rows.length}</span>
        </div>
        <select
          className="gu-select"
          value={props.repo}
          onChange={(e) => props.onRepo(e.target.value)}
          disabled={props.repos.length === 0}
          aria-label="选择仓库"
          style={{ marginBottom: 8 }}
        >
          {props.repos.length === 0 ? <option value="">无仓库</option> : null}
          {props.repos.map((rk) => <option key={rk} value={rk}>{repoLabel(rk)}</option>)}
        </select>
        <input
          className="gu-chat-search"
          value={props.query}
          onChange={(e) => props.onQuery(e.target.value)}
          placeholder="搜索 issue…"
          style={{
            width: '100%', boxSizing: 'border-box', fontSize: 13, lineHeight: '18px',
            padding: '6px 8px', borderRadius: SMALL_RADIUS, border: `1px solid ${BORDER}`,
            background: LAYER_2, color: TEXT,
          }}
        />
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 }}>
        {rows.length === 0 ? (
          <div style={{ padding: 16, fontSize: 13, color: MUTED, lineHeight: '20px' }}>
            还没有 issue 会话。从需求卡点「进入对话」后，会出现在这里。
          </div>
        ) : null}
        {rows.map((c) => {
          const t = conversationTarget(c)
          if (!t) return null
          const active = props.target
            && props.target.owner === t.owner
            && props.target.repo === t.repo
            && props.target.number === t.number
          return (
            <div
              key={c.id}
              ref={active ? (props.activeRef as unknown as RefObject<HTMLDivElement>) : undefined}
              className="gu-chat-conv"
              style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '7px 8px',
                borderRadius: SMALL_RADIUS,
                background: active ? LAYER_2 : undefined,
              }}
            >
              <button
                type="button"
                className="gu-chat-conv-open"
                onClick={() => { track('grape.chat.open', { source: 'list' }); props.onOpen(t) }}
                style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 'none', background: 'transparent', color: 'inherit', padding: 0, cursor: 'pointer' }}
              >
                <div style={{ fontSize: 13, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {convLabel(c)}
                </div>
                <div style={{ fontSize: 12, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {`${c.repoKey} · ${fmtTime(c.updatedAt)}`}
                </div>
              </button>
              <button
                type="button"
                className="gu-chat-conv-delete"
                aria-label={`删除会话 ${convLabel(c)}`}
                onClick={() => props.onDelete(c)}
                style={{
                  border: 'none', background: 'transparent', color: MUTED, cursor: 'pointer',
                  fontSize: 13, padding: '2px 4px', borderRadius: SMALL_RADIUS,
                }}
              >
                删除
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function GrapeChatPanel(): ReactNode {
  const st = useChat()
  // 页面 PV（方案 §5.4）
  useTrackPage('grape.chat')
  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<ChatImage[]>([])
  // 已选图片的最新快照：连续选图时闭包里的 images 是旧值，靠 ref 读真值
  const imagesRef = useRef<ChatImage[]>([])
  const [localError, setLocalError] = useState('')
  // 埋点：阻断性错误（同一文案只记一次）
  useTrackError('chat', localError)
  const [query, setQuery] = useState('')
  const [repo, setRepo] = useState('')
  const [compact, setCompact] = useState(() => window.innerWidth < 720)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const activeRef = useRef<HTMLDivElement | null>(null)
  const lastCount = useRef(0)
  const imageBase = getBaseUrl()

  useEffect(() => {
    void loadConversations()
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshChat()
    }, 5000)
    const onResize = (): void => setCompact(window.innerWidth < 720)
    window.addEventListener('resize', onResize)
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    imagesRef.current = images
  }, [images])

  useEffect(() => {
    if (st.messages.length !== lastCount.current) {
      lastCount.current = st.messages.length
      bottomRef.current?.scrollIntoView?.({ block: 'end' })
    }
  }, [st.messages.length])

  const target = st.target
  const canSend = Boolean(draft.trim() || images.length)
  const lastMessage = st.messages[st.messages.length - 1]
  const pendingReply = Boolean(lastMessage && lastMessage.role === 'user' && !lastMessage.failed)
  const targetRepo = target?.repoKey || (target ? `${target.platform || 'gitcode'}:${target.owner}/${target.repo}` : '')
  const repos = Array.from(new Set([
    ...st.conversations.map((c) => c.repoKey).filter(Boolean),
    targetRepo,
  ].filter(Boolean)))

  // 默认仓库：优先当前会话 → 上次选择 → 最近一个会话；从实时窗口进入时自动切到目标仓库
  useEffect(() => {
    if (targetRepo) {
      setRepo(targetRepo)
      saveRepo(targetRepo)
      return
    }
    if (repo && repos.includes(repo)) return
    const saved = readSavedRepo()
    setRepo(saved && repos.includes(saved) ? saved : (repos[0] || ''))
  }, [targetRepo, repos.join('|')])

  // 定位：从实时窗口「进入对话」后滚到当前 issue 行
  useEffect(() => {
    if (!target) return
    const timer = setTimeout(() => activeRef.current?.scrollIntoView?.({ block: 'center' }), 80)
    return () => clearTimeout(timer)
  }, [targetRepo, target?.number, st.conversations.length, repo])

  const changeRepo = (next: string): void => {
    setRepo(next)
    saveRepo(next)
    if (target && targetRepo !== next) closeChat()
  }

  const addFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return
    setLocalError('')
    const picked: ChatImage[] = []
    for (const file of Array.from(files)) {
      if (imagesRef.current.length + picked.length >= MAX_IMAGES) {
        setLocalError(`最多 ${MAX_IMAGES} 张图片`)
        break
      }
      const img = await readImage(file)
      if (!img) {
        setLocalError('仅支持图片，单张不超过 2MB')
        continue
      }
      picked.push(img)
    }
    if (picked.length) setImages([...imagesRef.current, ...picked])
    if (fileRef.current) fileRef.current.value = ''
  }

  const submit = (): void => {
    if (!canSend || st.sending) return
    const imageData = images.length ? JSON.stringify(images.map((i) => i.b64)) : ''
    // 埋点：发送一次对话。只报「带不带图 / 长度分档」，不报正文
    const n = draft.length
    track('grape.chat.send', {
      has_image: images.length > 0,
      len_bucket: n < 50 ? 'lt50' : n <= 200 ? '50_200' : 'gt200',
    })
    setDraft('')
    setImages([])
    setLocalError('')
    void sendChat(draft, imageData, images.map((i) => i.dataUrl))
  }

  const removeCurrent = async (): Promise<void> => {
    if (!st.conversationId) return
    if (!window.confirm('删除这个会话？会话记录和消息会一起删除，无法恢复。')) return
    setLocalError('')
    try {
      await deleteConversation(st.conversationId)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const recallMessage = async (m: ChatMessage): Promise<void> => {
    if (!st.conversationId || !m.id) return
    if (!window.confirm('撤回这条消息？如果 Grape 正在回复，本次执行会被停止。')) return
    setLocalError('')
    try {
      await recallChat(st.conversationId, m.id)
      setDraft(m.content.replace(/\[chat_img:[^\]]+\]/g, '').trim())
      setImages([])
      textareaRef.current?.focus()
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const removeConversation = async (c: ChatConversationItem): Promise<void> => {
    if (!window.confirm(`删除「${convLabel(c)}」？会话记录和消息会一起删除。`)) return
    setLocalError('')
    try {
      await deleteConversation(c.id)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const list = (
    <ConversationList
      conversations={st.conversations}
      repos={repos}
      repo={repo}
      onRepo={changeRepo}
      target={target}
      query={query}
      onQuery={setQuery}
      onOpen={(t) => { void openChatFor(t) }}
      onDelete={(c) => { void removeConversation(c) }}
      activeRef={activeRef}
    />
  )

  if (compact && !target) {
    return <div style={{ height: '100%', minHeight: 0, background: LAYER_1 }}>{list}</div>
  }

  const title = target
    ? (target.title || `${target.owner}/${target.repo}#${target.number}`)
    : ''
  const webBase = getBaseUrl()
  const chatUrl = target && webBase
    ? grapeIssueChatUrl(
        webBase,
        target.owner,
        target.repo,
        target.number,
        target.repoKey || `${target.platform || 'gitcode'}:${target.owner}/${target.repo}`,
      )
    : ''
  const titleLink = { color: 'inherit', textDecoration: 'none' }

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, background: 'var(--dsw-alias-bg-base)' }}>
      {!compact ? (
        <aside style={{ width: 'clamp(200px, 26%, 280px)', flexShrink: 0, minHeight: 0, background: LAYER_1, borderRight: `1px solid ${BORDER}` }}>
          {list}
        </aside>
      ) : null}

      <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {!target ? (
          <div style={{ margin: 'auto', textAlign: 'center', padding: 24 }}>
            <div style={{ fontSize: 15, color: TEXT, fontWeight: 600 }}>选择一个 issue 会话</div>
            <div style={{ fontSize: 13, color: MUTED, marginTop: 6 }}>左侧列表里点一个 issue，开始和 Grape 对话。</div>
          </div>
        ) : (
          <>
            <div style={{ padding: '12px 16px', borderBottom: `1px solid ${BORDER}`, display: 'flex', alignItems: 'center', gap: 8, background: LAYER_1 }}>
              {compact ? <TextButton onClick={() => closeChat()}>← 会话</TextButton> : null}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {chatUrl
                    ? <a href={chatUrl} target="_blank" rel="noopener noreferrer" style={titleLink} title="在 Grape Web 打开这个会话">{title}</a>
                    : title}
                </div>
                <div style={{ fontSize: 13, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {`${target.owner}/${target.repo}#${target.number}`}
                </div>
              </div>
              <span style={{ fontSize: 12, color: MUTED }}>
                {st.loading
                  ? '加载中…'
                  : (st.conversationId
                      ? (chatUrl
                          ? <a href={chatUrl} target="_blank" rel="noopener noreferrer" style={{ color: MUTED, textDecoration: 'underline' }}>平台对话 ↗</a>
                          : '平台对话')
                      : '')}
              </span>
              {st.conversationId ? <TextButton danger onClick={() => void removeCurrent()}>删除</TextButton> : null}
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {st.messages.some((m) => m.id > 0) ? (
                <button
                  type="button"
                  onClick={() => void loadOlderChat()}
                  disabled={st.loadingOlder}
                  style={{
                    alignSelf: 'center', fontSize: 12, color: MUTED, background: 'transparent',
                    border: `1px solid ${BORDER}`, borderRadius: SMALL_RADIUS, padding: '4px 12px', cursor: 'pointer',
                  }}
                >
                  {st.loadingOlder ? '加载中…' : '加载更早消息'}
                </button>
              ) : null}
              {st.loading ? <div style={{ fontSize: 13, color: MUTED }}>正在打开对话…</div> : null}
              {!st.loading && st.messages.length === 0 ? (
                <div style={{ margin: 'auto', textAlign: 'center', padding: 20 }}>
                  <div style={{ fontSize: 14, color: TEXT, fontWeight: 600 }}>还没有消息</div>
                  <div style={{ fontSize: 13, color: MUTED, marginTop: 4 }}>在下方输入问题，和 Grape 一起处理这个 issue。</div>
                </div>
              ) : null}
              {st.messages.map((m, i) => (
                <MessageRow
                  key={`${m.id}-${m.clientId || i}`}
                  m={m}
                  imageBase={imageBase}
                  onRecall={(msg) => { void recallMessage(msg) }}
                />
              ))}
              {pendingReply ? <div style={{ fontSize: 13, color: MUTED }}>Grape 正在回复…</div> : null}
              {st.error ? <div style={{ fontSize: 13, color: ERROR }}>{st.error}</div> : null}
              {localError ? <div style={{ fontSize: 13, color: ERROR }}>{localError}</div> : null}
              <div ref={bottomRef} />
            </div>

            <div style={{ padding: '12px 16px', borderTop: `1px solid ${BORDER}`, display: 'flex', flexDirection: 'column', gap: 8, background: LAYER_1 }}>
              {images.length > 0 ? (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {images.map((img, i) => (
                    <div key={`${img.name}-${i}`} style={{ position: 'relative' }}>
                      <img src={img.dataUrl} alt={img.name} style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: SMALL_RADIUS }} />
                      <button
                        type="button"
                        aria-label="移除图片"
                        onClick={() => setImages(images.filter((_, j) => j !== i))}
                        style={{
                          position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 999,
                          border: `1px solid ${BORDER}`, background: LAYER_2, color: TEXT, cursor: 'pointer', fontSize: 12, lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <textarea
                value={draft}
                rows={3}
                ref={textareaRef}
                className="gu-chat-input"
                placeholder="输入消息，Enter 发送（Shift+Enter 换行）"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
                }}
                style={{
                  resize: 'vertical', font: 'inherit', fontSize: 'var(--dsh-content-font-size)', lineHeight: '22px', padding: '10px 12px',
                  borderRadius: SMALL_RADIUS, border: `1px solid ${BORDER}`,
                  background: LAYER_2, color: 'inherit',
                }}
              />
              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => void addFiles(e.target.files)}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={images.length >= MAX_IMAGES}
                  style={{
                    fontSize: 13, padding: '6px 12px', borderRadius: SMALL_RADIUS,
                    border: `1px solid ${BORDER}`, background: 'transparent', color: TEXT,
                    cursor: images.length >= MAX_IMAGES ? 'default' : 'pointer',
                  }}
                >
                  图片
                </button>
                
                <button
                  type="button"
                  onClick={submit}
                  disabled={st.sending || !canSend || !st.conversationId}
                  style={{
                    fontSize: 13, padding: '6px 12px', borderRadius: SMALL_RADIUS,
                    border: `1px solid ${BORDER}`,
                    background: st.sending || !canSend ? LAYER_2 : 'transparent',
                    color: TEXT,
                    cursor: st.sending || !canSend ? 'default' : 'pointer',
                  }}
                >
                  {st.sending ? '发送中…' : '发送'}
                </button>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}