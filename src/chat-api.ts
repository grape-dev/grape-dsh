/**
 * 平台 issue 对话最小客户端（左侧栏「Grape 对话」面板 MVP）。
 *
 * 只做三件事：ensure-issue 会话、拉历史消息、发一条消息拿回复。
 * 平台接口的 token 只进 `Authorization` 头，**不进日志、不进错误消息**。
 *
 * 依赖注入 `fetchImpl` 是为了单测（Linux/CI 不需要真连平台）。
 */

import { normalizeBaseUrl } from './host-fetch.js'
import { appHeaders } from './app-headers.js'

export type ChatApiCode = 'not-configured' | 'http' | 'schema' | 'timeout' | 'network'

/** 聊天接口错误：code 供上层区分「没配好 / 平台错误 / 网络」 */
export class ChatApiError extends Error {
  readonly code: ChatApiCode
  readonly status: number

  constructor(code: ChatApiCode, message: string, status = 0) {
    super(message)
    this.name = 'ChatApiError'
    this.code = code
    this.status = status
  }
}

/** 与 `GrapeCliConfig` 的同名子集对齐，避免循环依赖 */
export interface ChatApiConfig {
  baseUrl: string
  token: string
  /** 秒；缺省 30 */
  timeout?: number
}

/** 面板渲染用的消息（已窄化；`deleted=1` 的不返回） */
export interface ChatMessageItem {
  id: number
  role: string
  content: string
  createdAt: string
}

export interface ChatFetchOptions {
  fetchImpl?: typeof fetch | null
  timeoutMs?: number
}

/** 会话列表项（issue 任务会话为主） */
export interface ChatConversationItem {
  id: string
  title: string
  repoKey: string
  issueNumber: string
  updatedAt: string
  convType: string
}

const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** 配置是否齐（baseUrl + token） */
export function chatApiConfigured(cfg: ChatApiConfig): boolean {
  return Boolean(normalizeBaseUrl(cfg.baseUrl) && (cfg.token || '').trim())
}

const DEFAULT_TIMEOUT_MS = 30_000

function resolveFetch(opts?: ChatFetchOptions): typeof fetch {
  const impl = opts?.fetchImpl === undefined
    ? (globalThis as { fetch?: typeof fetch }).fetch
    : opts.fetchImpl
  if (typeof impl !== 'function') {
    throw new ChatApiError('not-configured', '宿主环境不支持 fetch')
  }
  return impl
}

async function callJson(
  cfg: ChatApiConfig,
  path: string,
  init: { method: string; body?: string },
  opts?: ChatFetchOptions,
): Promise<Record<string, unknown>> {
  if (!chatApiConfigured(cfg)) {
    throw new ChatApiError('not-configured', '未配置 baseUrl / token')
  }
  const fetchImpl = resolveFetch(opts)
  const url = `${normalizeBaseUrl(cfg.baseUrl)}${path}`
  const sec = typeof cfg.timeout === 'number' && cfg.timeout > 0 ? cfg.timeout : 30
  const timeoutMs = opts?.timeoutMs ?? Math.min(Math.max(sec * 1000, 5_000), 200_000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      method: init.method,
      body: init.body,
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${cfg.token}`,
        accept: 'application/json',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...appHeaders(),
      },
    })
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    const obj = rec(body)
    if (!res.ok) {
      const msg = str(obj?.message) || str(obj?.error) || str(obj?.detail) || `HTTP ${res.status}`
      throw new ChatApiError('http', msg, res.status)
    }
    if (!obj) throw new ChatApiError('schema', '响应不是 JSON 对象')
    return obj
  } catch (err) {
    if (err instanceof ChatApiError) throw err
    const e = err as { name?: string; message?: string }
    if (e?.name === 'AbortError') {
      throw new ChatApiError('timeout', `请求超时（${timeoutMs}ms）`)
    }
    throw new ChatApiError('network', e?.message || String(err))
  } finally {
    clearTimeout(timer)
  }
}

/** 平台消息 → 面板消息（丢弃已删除、按 id 升序由调用方保证） */
export function normalizeMessages(raw: unknown): ChatMessageItem[] {
  const arr = Array.isArray(raw) ? raw : []
  const out: ChatMessageItem[] = []
  for (const it of arr) {
    const o = rec(it)
    if (!o) continue
    if (Number(o.deleted) === 1) continue
    const role = str(o.role)
    const content = str(o.content)
    if (!content && !role) continue
    out.push({
      id: Number(o.id) || 0,
      role: role || 'assistant',
      content,
      createdAt: str(o.created_at),
    })
  }
  return out
}

/** 找到或创建 issue 会话（repo_key + issue_number） */
export async function ensureIssueConversation(
  cfg: ChatApiConfig,
  repoKey: string,
  issueNumber: unknown,
  opts?: ChatFetchOptions,
): Promise<string> {
  const rk = str(repoKey)
  const num = str(issueNumber)
  if (!rk || !num) throw new ChatApiError('schema', '缺少 repo_key 或 issue_number')
  const body = await callJson(cfg, '/api/chat/conversations/ensure-issue', {
    method: 'POST',
    body: JSON.stringify({ repo_key: rk, issue_number: num }),
  }, opts)
  const id = str(body.conversation_id)
  if (!id) throw new ChatApiError('schema', '响应缺少 conversation_id')
  return id
}

/** 拉一页历史（before=0 表示最新一页） */
export async function listChatMessages(
  cfg: ChatApiConfig,
  conversationId: string,
  before = 0,
  opts?: ChatFetchOptions,
): Promise<ChatMessageItem[]> {
  const id = str(conversationId)
  if (!id) throw new ChatApiError('schema', '缺少 conversation_id')
  const q = before > 0 ? `?before=${before}` : ''
  const body = await callJson(cfg, `/api/chat/messages/${encodeURIComponent(id)}${q}`, { method: 'GET' }, opts)
  if (!Array.isArray(body.messages)) throw new ChatApiError('schema', '响应缺少 messages')
  const messages = normalizeMessages(body.messages)
  const base = normalizeBaseUrl(cfg.baseUrl)
  if (!base) return messages
  // 平台图片标记是相对路径；宿主补成绝对 URL，面板不依赖 browse 的 baseUrl
  return messages.map((m) => ({
    ...m,
    content: m.content.replace(/\[chat_img:(\/api\/chat\/image\/[^\]]+)\]/g, (_all, path: string) => `[chat_img:${base}${path}]`),
  }))
}

/** 队列/远端引擎的 chat 任务：轮询 `/api/runtime/tasks/{id}/status` 直到 completed/failed。 */
async function waitChatTask(
  cfg: ChatApiConfig,
  taskId: string,
  opts?: ChatFetchOptions & { pollIntervalMs?: number; maxWaitMs?: number },
): Promise<string> {
  const interval = Math.max(0, opts?.pollIntervalMs ?? 1500)
  const deadline = Date.now() + (opts?.maxWaitMs ?? 170_000)
  const notFoundUntil = Date.now() + 30_000
  let lastStatus = ''
  while (true) {
    let body: Record<string, unknown>
    try {
      body = await callJson(cfg, `/api/runtime/tasks/${encodeURIComponent(taskId)}/status`, { method: 'GET' }, {
        fetchImpl: opts?.fetchImpl,
        timeoutMs: 30_000,
      })
    } catch (err) {
      // 任务刚入队 / 跨机器 DB 尚未可见时先容忍一段 404
      if (err instanceof ChatApiError && err.status === 404 && Date.now() < notFoundUntil) {
        if (interval > 0) await new Promise((resolve) => setTimeout(resolve, interval))
        continue
      }
      throw err
    }
    const status = str(body.status)
    lastStatus = status || lastStatus
    const text = str(body.result_text) || str(body.text) || str(body.result)
    if (status === 'done' || status === 'completed' || status === 'success') {
      return text || '（已完成）'
    }
    if (status === 'error' || status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'timeout') {
      throw new ChatApiError('http', text || str(body.errors) || `任务${status}`)
    }
    if (Date.now() >= deadline) {
      throw new ChatApiError('timeout', `等待 Grape 回复超时（任务 ${taskId} 状态：${lastStatus || 'unknown'}）`)
    }
    if (interval > 0) await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

/** 发一条消息；返回助手回复文本（队列模式自动轮询任务状态） */
export async function sendChatMessage(
  cfg: ChatApiConfig,
  conversationId: string,
  text: string,
  opts?: ChatFetchOptions & { imageData?: string; pollIntervalMs?: number; maxWaitMs?: number },
): Promise<string> {
  const id = str(conversationId)
  const msg = str(text).trim()
  if (!id || (!msg && !opts?.imageData)) throw new ChatApiError('schema', '缺少 conversation_id 或 message/image')
  const body = await callJson(cfg, '/api/chat/send', {
    method: 'POST',
    body: JSON.stringify({
      conversation_id: id,
      message: msg,
      ...(opts?.imageData ? { image_data: opts.imageData } : {}),
    }),
  }, { timeoutMs: 180_000, ...opts })
  const taskId = str(body.task_id)
  const reply = str(body.reply)
  if (taskId && (body.queued === true || !reply)) return waitChatTask(cfg, taskId, opts)
  if (!reply) throw new ChatApiError('schema', '响应缺少 reply')
  return reply
}

/** `/api/chat/submit` 的 chat 任务（chat_...）→ 轮询 `/api/chat/task/{id}/status`。 */
async function waitChatSubmitTask(
  cfg: ChatApiConfig,
  taskId: string,
  opts?: ChatFetchOptions & { pollIntervalMs?: number; maxWaitMs?: number },
): Promise<string> {
  const interval = Math.max(0, opts?.pollIntervalMs ?? 1500)
  const deadline = Date.now() + (opts?.maxWaitMs ?? 170_000)
  const notFoundUntil = Date.now() + 30_000
  let lastStatus = ''
  while (true) {
    let body: Record<string, unknown>
    try {
      body = await callJson(cfg, `/api/chat/task/${encodeURIComponent(taskId)}/status`, { method: 'GET' }, {
        fetchImpl: opts?.fetchImpl,
        timeoutMs: 30_000,
      })
    } catch (err) {
      if (err instanceof ChatApiError && err.status === 404 && Date.now() < notFoundUntil) {
        if (interval > 0) await new Promise((resolve) => setTimeout(resolve, interval))
        continue
      }
      throw err
    }
    const status = str(body.status)
    lastStatus = status || lastStatus
    const text = str(body.text) || str(body.result)
    if (status === 'done' || status === 'completed' || status === 'success') return text || '（已完成）'
    if (status === 'error' || status === 'failed' || status === 'cancelled' || status === 'canceled') {
      throw new ChatApiError('http', text || str(body.error) || `任务${status}`)
    }
    if (status === 'not_found') {
      if (Date.now() >= notFoundUntil) throw new ChatApiError('schema', `chat 任务不存在：${taskId}`)
    } else if (Date.now() >= deadline) {
      throw new ChatApiError('timeout', `等待 Grape 回复超时（chat 任务 ${taskId} 状态：${lastStatus || 'unknown'}）`)
    }
    if (interval > 0) await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

export interface ChatSubmitResult {
  taskId: string
  messageId: string
  conversationId: string
}

/** 只提交 chat（`/api/chat/submit`），立即返回 task_id/message_id，不等待回复。 */
export async function submitChatTask(
  cfg: ChatApiConfig,
  conversationId: string,
  text: string,
  opts?: ChatFetchOptions & { imageData?: string },
): Promise<ChatSubmitResult> {
  const id = str(conversationId)
  const msg = str(text).trim()
  if (!id || (!msg && !opts?.imageData)) throw new ChatApiError('schema', '缺少 conversation_id 或 message/image')
  const body = await callJson(cfg, '/api/chat/submit', {
    method: 'POST',
    body: JSON.stringify({
      conversation_id: id,
      message: msg,
      ...(opts?.imageData ? { image_data: opts.imageData } : {}),
    }),
  }, { timeoutMs: 120_000, ...opts })
  const taskId = str(body.task_id)
  if (!taskId) throw new ChatApiError('schema', 'submit 响应缺少 task_id')
  return {
    taskId,
    messageId: str(body.message_id),
    conversationId: str(body.conversation_id) || id,
  }
}

/** 提交 chat（`/api/chat/submit`，返回 chat_... 任务号并等待最终文本） */
export async function submitChatMessage(
  cfg: ChatApiConfig,
  conversationId: string,
  text: string,
  opts?: ChatFetchOptions & { imageData?: string; pollIntervalMs?: number; maxWaitMs?: number },
): Promise<string> {
  const id = str(conversationId)
  const msg = str(text).trim()
  if (!id || (!msg && !opts?.imageData)) throw new ChatApiError('schema', '缺少 conversation_id 或 message/image')
  const body = await callJson(cfg, '/api/chat/submit', {
    method: 'POST',
    body: JSON.stringify({
      conversation_id: id,
      message: msg,
      ...(opts?.imageData ? { image_data: opts.imageData } : {}),
    }),
  }, { timeoutMs: 60_000, ...opts })
  const taskId = str(body.task_id)
  if (!taskId) throw new ChatApiError('schema', 'submit 响应缺少 task_id')
  return waitChatSubmitTask(cfg, taskId, opts)
}

/** 撤回自己的 user 消息（平台软删除同轮 agent 回复，保留原文供重新编辑） */
export async function recallChatMessage(
  cfg: ChatApiConfig,
  messageId: string | number,
  opts?: ChatFetchOptions,
): Promise<void> {
  const id = str(messageId).trim()
  if (!id) throw new ChatApiError('schema', '缺少 message_id')
  await callJson(cfg, `/api/chat/messages/${encodeURIComponent(id)}/recall`, { method: 'POST' }, opts)
}

/** 会话列表窄化（只保留有 id 的项） */
export function normalizeConversations(raw: unknown): ChatConversationItem[] {
  const arr = Array.isArray(raw) ? raw : []
  const out: ChatConversationItem[] = []
  for (const it of arr) {
    const o = rec(it)
    if (!o) continue
    const id = str(o.id)
    if (!id) continue
    const repoKey = str(o.repo_key)
    const issueNumber = str(o.issue_number)
    out.push({
      id,
      title: str(o.title) || (issueNumber ? `Issue #${issueNumber}` : '对话'),
      repoKey,
      issueNumber,
      updatedAt: str(o.updated_at),
      convType: str(o.conv_type) || 'general',
    })
  }
  return out
}

/** 删除会话（平台会一并删除消息） */
export async function deleteChatConversation(
  cfg: ChatApiConfig,
  conversationId: string,
  opts?: ChatFetchOptions,
): Promise<void> {
  const id = str(conversationId).trim()
  if (!id) throw new ChatApiError('schema', '缺少 conversation_id')
  await callJson(cfg, `/api/chat/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }, opts)
}

/** 拉最近会话（可选按 repo_key 过滤） */
export async function listChatConversations(
  cfg: ChatApiConfig,
  repoKey = '',
  opts?: ChatFetchOptions,
): Promise<ChatConversationItem[]> {
  const q = repoKey ? `?repo_key=${encodeURIComponent(repoKey)}` : ''
  const body = await callJson(cfg, `/api/chat/conversations${q}`, { method: 'GET' }, opts)
  if (!Array.isArray(body.conversations)) throw new ChatApiError('schema', '响应缺少 conversations')
  return normalizeConversations(body.conversations)
}