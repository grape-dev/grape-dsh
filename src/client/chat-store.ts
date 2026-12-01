/**
 * 左侧栏「Grape 对话」面板的状态与取数（MVP）。
 *
 * 与平台对话的交互只经宿主代理：`/grape-worker-api/chat/{ensure,messages,send}`，
 * 前端拿不到 token。状态用最小订阅模式（与 browse-store 同思路，不引额外依赖）。
 */

import { repoKeyFor } from '../takeover-plan.js'
import type { ChatConversationItem, ChatMessageItem } from '../chat-api.js'

export interface ChatTarget {
  owner: string
  repo: string
  /** issue 编号（GitCode 数字 / Gitee 字母数字，统一字符串） */
  number: string
  platform?: string
  /** 优先用任务里带回来的 repo_key（含平台前缀）；缺省按 platform 派生 */
  repoKey?: string
  title?: string
}

export interface ChatMessage extends ChatMessageItem {
  /** 本地乐观消息 id（平台返回前用于重试/去重） */
  clientId?: string
  /** 发送失败/停止等待：保留气泡，允许重试 */
  failed?: boolean
  /** 重试时带回的 base64 图片（JSON 数组字符串） */
  imageData?: string
  /** 重试时的原始文本（气泡里的「[图片]」只是展示） */
  originalText?: string
  /** 乐观消息的本地图片预览（data URL；平台消息回填后不再需要） */
  previews?: string[]
}

export interface ChatState {
  target: ChatTarget | null
  conversationId: string
  messages: ChatMessage[]
  /** 最近会话（平台 /api/chat/conversations） */
  conversations: ChatConversationItem[]
  loading: boolean
  loadingOlder: boolean
  loadingConversations: boolean
  sending: boolean
  error: string
}

const EMPTY: ChatState = {
  target: null,
  conversationId: '',
  messages: [],
  conversations: [],
  loading: false,
  loadingOlder: false,
  loadingConversations: false,
  sending: false,
  error: '',
}

let state: ChatState = EMPTY
let stateVersion = 0
const listeners = new Set<() => void>()

function set(patch: Partial<ChatState>): void {
  state = { ...state, ...patch }
  stateVersion += 1
  for (const fn of listeners) fn()
}

export function getChatState(): ChatState {
  return state
}

export function subscribeChat(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 面板打开入口：由 client index 在 apply 时注入（依赖 layout service） */
type ChatOpenFn = (target: ChatTarget) => boolean
let opener: ChatOpenFn | null = null

export function setChatPanelOpener(fn: ChatOpenFn | null): void {
  opener = fn
}

/** 「进入对话」走这里；返回 false 表示面板不可用（调用方回退外链） */
export function openChatInPanel(target: ChatTarget): boolean {
  if (!opener) return false
  return opener(target)
}

function repoKeyOf(target: ChatTarget): string {
  return target.repoKey || repoKeyFor(target.platform, `${target.owner}/${target.repo}`)
}

/** 平台会话记录 → 可打开的 issue target；普通对话（无 issue_number）返回 null */
export function conversationTarget(c: ChatConversationItem): ChatTarget | null {
  const rk = c.repoKey || ''
  const idx = rk.indexOf(':')
  const provider = idx >= 0 ? rk.slice(0, idx) : ''
  const path = idx >= 0 ? rk.slice(idx + 1) : rk
  const slash = path.indexOf('/')
  if (slash <= 0 || !c.issueNumber) return null
  return {
    owner: path.slice(0, slash),
    repo: path.slice(slash + 1),
    number: String(c.issueNumber),
    platform: provider || undefined,
    repoKey: rk,
    title: c.title,
  }
}

function sameTarget(a: ChatTarget | null, b: ChatTarget): boolean {
  return Boolean(a && a.owner === b.owner && a.repo === b.repo && a.number === b.number)
}

async function postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetch(new URL(`grape-worker-api/chat/${path}`, document.baseURI).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(String(data?.error || data?.message || `HTTP ${res.status}`))
  }
  return data
}

async function fetchMessages(conversationId: string, before = 0): Promise<ChatMessage[]> {
  const qs = new URLSearchParams({ conversation_id: conversationId })
  if (before > 0) qs.set('before', String(before))
  const res = await fetch(new URL(`grape-worker-api/chat/messages?${qs.toString()}`, document.baseURI).toString(), {
    headers: { accept: 'application/json' },
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(String(data?.error || data?.message || `HTTP ${res.status}`))
  }
  const arr = Array.isArray(data.messages) ? (data.messages as ChatMessage[]) : []
  return arr
}

let chatRootSelect: (() => void) | null = null

/** 由 client index 注入：删除当前会话时先把 layout 选回 Grape 根面板 */
export function setChatRootSelector(fn: (() => void) | null): void {
  chatRootSelect = fn
}

async function fetchConversations(repoKey: string): Promise<ChatConversationItem[]> {
  const qs = repoKey ? `?repo_key=${encodeURIComponent(repoKey)}` : ''
  const res = await fetch(new URL(`grape-worker-api/chat/conversations${qs}`, document.baseURI).toString(), {
    headers: { accept: 'application/json' },
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(String(data?.error || data?.message || `HTTP ${res.status}`))
  }
  return Array.isArray(data.conversations) ? (data.conversations as ChatConversationItem[]) : []
}

/** 加载最近会话（拉全量；列表层按当前仓库过滤，见 GrapeChatPanel 的 rows；失败静默，不打断当前对话） */
export async function loadConversations(): Promise<void> {
  const repoKey = ''
  set({ loadingConversations: true })
  try {
    const conversations = await fetchConversations(repoKey)
    set({ conversations, loadingConversations: false })
    return
  } catch {
    set({ loadingConversations: false })
  }
}

/** 轮询同步当前会话（实时性；发送/加载中跳过） */
export async function refreshChat(): Promise<void> {
  const { conversationId, loading, sending } = state
  if (!conversationId || loading || sending) return
  const version = stateVersion
  try {
    const messages = await fetchMessages(conversationId)
    // 轮询期间本地发生过发送/撤回/切换 → 丢弃旧快照，避免覆盖乐观消息
    if (state.conversationId !== conversationId || stateVersion !== version) return
    set({ messages, error: '' })
  } catch {
    // 轮询失败不打扰用户
  }
}

function mergeById(older: ChatMessage[], newer: ChatMessage[]): ChatMessage[] {
  // 带真实 id 的消息按 id 去重；乐观消息（id=0）用 clientId 走独立命名空间。
  // 两者混用会让「同角色 + 同一秒 + 同长度」的两条消息被当成同一条而丢消息。
  const seen = new Set<string>()
  const out: ChatMessage[] = []
  for (const m of [...older, ...newer]) {
    const fallback = m.clientId || `${m.role}:${m.createdAt}:${m.content.length}`
    const key = m.id > 0 ? `id:${m.id}` : `local:${fallback}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(m)
  }
  return out
}

/** 切到某个 issue 的对话：ensure 会话 → 拉最新一页 */
export async function openChatFor(target: ChatTarget): Promise<void> {
  if (sameTarget(state.target, target) && state.conversationId) return
  set({ target, conversationId: '', messages: [], loading: true, loadingOlder: false, sending: false, error: '' })
  void loadConversations()
  try {
    const data = await postJson('ensure', {
      repo_key: repoKeyOf(target),
      issue_number: target.number,
    })
    const conversationId = String(data.conversation_id || '')
    if (!conversationId) throw new Error('平台未返回会话 id')
    set({ conversationId })
    const messages = await fetchMessages(conversationId)
    if (!sameTarget(state.target, target)) return
    set({ messages, loading: false })
  } catch (err) {
    if (!sameTarget(state.target, target)) return
    set({ loading: false, error: err instanceof Error ? err.message : String(err) })
  }
}

/** 向上加载更早一页 */
export async function loadOlderChat(): Promise<void> {
  const { conversationId, messages, loadingOlder, loading } = state
  if (!conversationId || loadingOlder || loading) return
  const first = messages.find((m) => m.id > 0)
  if (!first) return
  set({ loadingOlder: true, error: '' })
  try {
    const older = await fetchMessages(conversationId, first.id)
    set({ messages: mergeById(older, state.messages), loadingOlder: false })
  } catch (err) {
    set({ loadingOlder: false, error: err instanceof Error ? err.message : String(err) })
  }
}

let activeSend: AbortController | null = null

/**
 * 发消息：submit 立即返回 message_id，随后刷新平台消息（带 id/图片 marker）。
 * 不再等 agent 最终回复，因此发送后可立即撤回，也可继续发下一条。
 */
export async function sendChat(text: string, imageData = '', previews: string[] = []): Promise<void> {
  const msg = text.trim()
  const { conversationId, sending } = state
  if ((!msg && !imageData) || !conversationId || sending) return
  const clientId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  set({ sending: true, error: '' })
  const optimistic: ChatMessage = {
    id: 0,
    role: 'user',
    content: imageData ? `${msg}${msg ? '\n\n' : ''}[图片]` : msg,
    createdAt: new Date().toISOString(),
    clientId,
    failed: false,
    imageData,
    originalText: msg,
    previews: imageData ? previews : undefined,
  }
  set({ messages: [...state.messages, optimistic] })
  const ctrl = new AbortController()
  activeSend = ctrl
  try {
    const data = await postJson('send', {
      conversation_id: conversationId,
      message: msg,
      ...(imageData ? { image_data: imageData } : {}),
    }, ctrl.signal)
    const messageId = Number(data.message_id) || 0
    // 先回填平台 id：撤回按钮立刻可用，不必等 fetch
    set({
      sending: false,
      error: '',
      messages: state.messages.map((m) => (m.clientId === clientId ? { ...m, id: messageId } : m)),
    })
    const messages = await fetchMessages(conversationId)
    if (state.conversationId !== conversationId) return
    // 平台消息已包含刚发的 user 消息（有真实 id/图片 marker）才替换；
    // 否则保留乐观消息，等下一轮轮询合并。
    if (!messageId || messages.some((m) => m.id === messageId)) set({ messages })
  } catch (err) {
    const aborted = ctrl.signal.aborted
    set({
      sending: false,
      error: aborted ? '已停止发送（平台可能已收到）' : (err instanceof Error ? err.message : String(err)),
      messages: state.messages.map((m) => (m.clientId === clientId ? { ...m, failed: true } : m)),
    })
  } finally {
    if (activeSend === ctrl) activeSend = null
  }
}

/** 停止等待当前回复（客户端中止请求；平台可能仍已收到） */
export function stopChat(): void {
  activeSend?.abort()
}

/** 重试一条发送失败的用户消息 */
export function retryChat(clientId: string): void {
  const failed = state.messages.find((m) => m.clientId === clientId && m.failed)
  if (!failed) return
  set({ messages: state.messages.filter((m) => m.clientId !== clientId), error: '' })
  void sendChat(failed.originalText ?? failed.content, failed.imageData ?? '', failed.previews ?? [])
}

/** 删除会话；删的是当前会话时回到空态。失败抛错给 UI 显示。 */
export async function deleteConversation(conversationId: string): Promise<void> {
  const id = conversationId.trim()
  if (!id) return
  const res = await fetch(new URL('grape-worker-api/chat/conversations/delete', document.baseURI).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ conversation_id: id }),
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(String(data?.error || data?.message || `HTTP ${res.status}`))
  }
  const conversations = state.conversations.filter((c) => c.id !== id)
  if (state.conversationId === id) {
    chatRootSelect?.()
    set({ ...EMPTY, conversations })
  } else {
    set({ conversations })
  }
  void loadConversations()
}

/** 关闭当前对话（保留左侧会话列表） */
export function closeChat(): void {
  set({ target: null, conversationId: '', messages: [], loading: false, loadingOlder: false, sending: false, error: '' })
}

/** 撤回一条自己的 user 消息；同轮 agent 回复也会被平台软删除。 */
export async function recallChat(conversationId: string, messageId: number): Promise<void> {
  if (!conversationId || !messageId) return
  const res = await fetch(new URL('grape-worker-api/chat/messages/recall', document.baseURI).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ message_id: messageId }),
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(String(data?.error || data?.message || `HTTP ${res.status}`))
  }
  activeSend?.abort()
  const messages = await fetchMessages(conversationId)
  if (state.conversationId !== conversationId) return
  set({ messages, sending: false, error: '' })
}

/** 清空面板（保留已打开的面板入口） */
export function resetChat(): void {
  set({ ...EMPTY })
}