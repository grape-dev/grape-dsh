/**
 * 「反馈」弹层（Issue #47）：表单 → `POST /grape-worker-api/feedback`
 * → 平台 `POST /api/feedback`（写 user_feedback），由平台 bot 代建 Issue。
 *
 * 职责边界：
 *  · 用户只需要 Grape 账号，不再要求对 grape-dev/grape-dsh 有 GitCode 建单权限；
 *  · 建单是异步的（平台 reconcile，最长 5 分钟）：提交后只回一条提醒 + 反馈 ID；
 *  · 草稿放模块级变量：关闭/卸载不丢，成功后清空；失败保留可重试；
 *  · 环境信息只读预览保留；观察 issue 段与「我的反馈」历史段均已移除；
 *  · 回执态不放底部按钮，用户点右上角 X 关闭。
 */

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, Input, Modal } from './ui/primitives.js'
import { track } from './track.js'
import {
  CLIENT_CHANNEL_LABELS,
  FEEDBACK_DESCRIPTION_MAX,
  FEEDBACK_EXPECTED_MAX,
  FEEDBACK_STEPS_MAX,
  FEEDBACK_TITLE_MAX,
  clientVersionLabel,
  type ClientChannel,
  type FeedbackType,
} from '../feedback.js'

/** 类型选项（value 与服务端 FEEDBACK_TYPES 白名单一致） */
const TYPE_OPTIONS: { value: FeedbackType; label: string }[] = [
  { value: 'bug', label: 'Bug' },
  { value: 'feature', label: '功能建议' },
  { value: 'ux', label: '体验问题' },
  { value: 'other', label: '其他' },
]

/** 会话级草稿（模块级：关闭弹层再打开不丢，成功后清空） */
interface FeedbackDraft {
  type: FeedbackType
  title: string
  description: string
  steps: string
  expected: string
}
const draft: FeedbackDraft = { type: 'bug', title: '', description: '', steps: '', expected: '' }

/** 提交回执（异步建单：只做一条成功提醒，Issue 号不在弹窗里展示） */
interface FeedbackReceipt {
  id: string
}

/** 宿主预览返回的环境字段（只读展示，顺序即展示顺序） */
interface FeedbackEnvPreview {
  plugin_version: string
  dsh_version: string
  os: string
  time: string
  /** 客户端渠道：决定「版本」行的标签与「渠道」行的文案（AI Shell / DSH） */
  channel: ClientChannel
}

/** 预览里的渠道：只认 aishell，其余按 dsh（与宿主 resolveClientChannel 的兜底同口径） */
function previewChannel(v: unknown): ClientChannel {
  return v === 'aishell' ? 'aishell' : 'dsh'
}

const labelStyle: CSSProperties = { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' }
const errorStyle: CSSProperties = { fontSize: 13, color: 'var(--dsw-alias-state-error-primary)' }
const textareaStyle: CSSProperties = {
  resize: 'vertical',
  boxSizing: 'border-box',
  font: 'inherit',
  fontSize: 14,
  lineHeight: '22px',
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '0.5px solid var(--dsw-alias-border-l4)',
  background: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  minHeight: 84,
}

/** 码点长度（与宿主校验同口径：emoji 不按 2 字计） */
function len(s: string): number {
  return [...s].length
}

/** 同源 JSON POST：返回状态 + 解析后的 body（网络异常归一成 status 0） */
async function postFeedback(body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  try {
    const res = await fetch(new URL('grape-worker-api/feedback', document.baseURI).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { status: res.status, data }
  } catch {
    return { status: 0, data: {} }
  }
}

/** 文本兜底：非空字符串保留，否则 unknown（与宿主 normalizeFeedbackEnv 同口径） */
function previewText(v: unknown): string {
  return (typeof v === 'string' && v.trim()) ? v.trim() : 'unknown'
}

/**
 * 拉一次「将附带的环境信息」（只读、无副作用）。
 * 任何失败都归一成可读文案：**只提示，不阻断填写与提交**。
 */
async function fetchEnvPreview(): Promise<
  { ok: true; env: FeedbackEnvPreview } | { ok: false; error: string }
> {
  try {
    const res = await fetch(new URL('grape-worker-api/feedback/env', document.baseURI).toString(), {
      headers: { accept: 'application/json' },
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    const env = data.env
    if (res.ok && data.ok === true && env && typeof env === 'object' && !Array.isArray(env)) {
      const row = env as Record<string, unknown>
      return {
        ok: true,
        env: {
          plugin_version: previewText(row.plugin_version),
          dsh_version: previewText(row.dsh_version),
          os: previewText(row.os),
          time: previewText(row.time),
          channel: previewChannel(row.channel),
        },
      }
    }
    return {
      ok: false,
      error: String(data.message || data.error || '') || `读取环境信息失败（HTTP ${res.status}）`,
    }
  } catch {
    return { ok: false, error: '读取环境信息失败（无法连接服务）' }
  }
}

/** 无 body 时的兜底文案（服务端通常已带回可读 message，这里只兜网络/解析失败） */
function fallbackMessage(status: number): string {
  if (status === 0) return '提交反馈失败（无法连接服务），请稍后重试'
  if (status === 401) return '登录已失效（401）：请在设置中更新 Grape Token 后重试'
  if (status === 403) return '无反馈权限（403）：请确认当前 Grape 账号可用后重试'
  if (status === 429) return '反馈提交过于频繁（429）：请稍后再试'
  if (status === 502) return '提交反馈失败（无法连接 Grape 服务），请稍后重试'
  return `提交反馈失败（HTTP ${status}）`
}

export interface FeedbackDialogProps {
  open: boolean
  onClose: () => void
}

export function FeedbackDialog(props: FeedbackDialogProps): ReactNode {
  const { open, onClose } = props
  // 草稿是模块级的：本地 state 只作渲染镜像（初始化一次，变更即写回模块级）
  const [, forceRender] = useState(0)
  const [busy, setBusy] = useState(false)
  const [fieldError, setFieldError] = useState('')
  const [serverError, setServerError] = useState('')
  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(null)
  const [envPreview, setEnvPreview] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    env: FeedbackEnvPreview | null
    error: string
  }>({ status: 'idle', env: null, error: '' })

  const sync = (): void => forceRender((n) => n + 1)

  // 打开弹层时拉一次环境预览（不阻断：失败的提示在预览区，提交照常可用）
  useEffect(() => {
    if (!open) return
    let alive = true
    setEnvPreview({ status: 'loading', env: null, error: '' })
    void fetchEnvPreview().then((r) => {
      if (!alive) return
      if (r.ok) setEnvPreview({ status: 'ready', env: r.env, error: '' })
      else setEnvPreview({ status: 'error', env: null, error: r.error })
    })
    return () => { alive = false }
  }, [open])

  /** 字段级校验（与宿主 validateFeedbackInput 同口径；返回首个错误并定位到字段） */
  const validateLocal = (): string => {
    if (!draft.title.trim()) return '标题不能为空'
    if (len(draft.title.trim()) > FEEDBACK_TITLE_MAX) return `标题不能超过 ${FEEDBACK_TITLE_MAX} 字`
    if (!draft.description.trim()) return '描述不能为空'
    if (len(draft.description.trim()) > FEEDBACK_DESCRIPTION_MAX) return `描述不能超过 ${FEEDBACK_DESCRIPTION_MAX} 字`
    if (draft.steps.trim() && len(draft.steps.trim()) > FEEDBACK_STEPS_MAX) return `复现步骤不能超过 ${FEEDBACK_STEPS_MAX} 字`
    if (draft.expected.trim() && len(draft.expected.trim()) > FEEDBACK_EXPECTED_MAX) return `期望结果不能超过 ${FEEDBACK_EXPECTED_MAX} 字`
    return ''
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    const local = validateLocal()
    setFieldError(local)
    if (local) return
    setServerError('')
    setBusy(true)
    try {
      const body = {
        type: draft.type,
        title: draft.title,
        description: draft.description,
        steps: draft.steps,
        expected: draft.expected,
      }
      const { status, data } = await postFeedback(body)
      const ok = data.ok === true
      // 埋点：只记类型与成败，不记标题/正文/步骤/期望
      track('grape.feedback.submit', { type: draft.type, ok })
      if (ok) {
        const id = String(data.id ?? '')
        // 清空草稿（成功后清空）；回执只显示一条提醒 + 反馈 ID
        draft.type = 'bug'
        draft.title = ''
        draft.description = ''
        draft.steps = ''
        draft.expected = ''
        setReceipt({ id })
        sync()
        return
      }
      // 失败保留草稿（可重试），展示服务端可读文案
      setServerError(String(data.message || data.error || '') || fallbackMessage(status))
    } finally {
      setBusy(false)
      sync()
    }
  }

  const close = (): void => {
    setFieldError('')
    setServerError('')
    setReceipt(null)
    onClose()
  }

  // 回执态只做提醒、不提供底部按钮；用户点右上角 X 关闭
  const footer = receipt ? null : (
    <Button variant="primary" className="gu-feedback-submit" disabled={busy} onClick={submit}>
      {busy ? '提交中…' : '提交反馈'}
    </Button>
  )

  const previewEnv = envPreview.env

  return (
    <Modal
      open={open}
      onClose={close}
      title="反馈"
      closeLabel="关闭反馈"
      className={receipt ? 'gu-modal-feedback gu-modal-feedback-receipt' : 'gu-modal-feedback'}
      footer={footer}
    >
      {receipt ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 8, padding: '8px 0 4px' }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 999,
              background: 'var(--dsw-alias-bg-layer-3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M5 12.5l4.5 4.5L19 7.5"
                stroke="var(--dsw-alias-state-done-primary)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div style={{ fontSize: 16, lineHeight: '24px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
            反馈已提交
          </div>
          <div style={{ ...labelStyle, lineHeight: '20px' }}>正在建单（最长 5 分钟）</div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 10px',
              border: '0.5px solid var(--dsw-alias-border-l3)',
              borderRadius: 999,
              background: 'var(--dsw-alias-bg-layer-1)',
              fontSize: 12,
              color: 'var(--dsw-alias-label-secondary)',
            }}
          >
            <span>反馈编号</span>
            <span style={{ fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>#{receipt.id}</span>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, ...labelStyle }}>
            <span>类型</span>
            <select
              value={draft.type}
              disabled={busy}
              data-modal-autofocus
              className="gu-select"
              onChange={(e) => { draft.type = e.target.value as FeedbackType; sync() }}
            >
              {TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, ...labelStyle }}>
            <span>标题（必填，≤{FEEDBACK_TITLE_MAX} 字）</span>
            <Input
              value={draft.title}
              maxLength={FEEDBACK_TITLE_MAX}
              placeholder="一句话说清问题或建议"
              disabled={busy}
              onChange={(e) => { draft.title = e.target.value; sync() }}
              style={{ fontSize: 13 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, ...labelStyle }}>
            <span>描述（必填，≤{FEEDBACK_DESCRIPTION_MAX} 字）</span>
            <textarea
              value={draft.description}
              placeholder="发生了什么？期望是什么？"
              maxLength={FEEDBACK_DESCRIPTION_MAX}
              rows={4}
              disabled={busy}
              onChange={(e) => { draft.description = e.target.value; sync() }}
              style={textareaStyle}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, ...labelStyle }}>
            <span>复现步骤（可选，≤{FEEDBACK_STEPS_MAX} 字）</span>
            <textarea
              value={draft.steps}
              placeholder="1. 打开 …&#10;2. 点击 …"
              maxLength={FEEDBACK_STEPS_MAX}
              rows={3}
              disabled={busy}
              onChange={(e) => { draft.steps = e.target.value; sync() }}
              style={textareaStyle}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, ...labelStyle }}>
            <span>期望结果（可选，≤{FEEDBACK_EXPECTED_MAX} 字）</span>
            <textarea
              value={draft.expected}
              placeholder="你期望的正确行为"
              maxLength={FEEDBACK_EXPECTED_MAX}
              rows={2}
              disabled={busy}
              onChange={(e) => { draft.expected = e.target.value; sync() }}
              style={textareaStyle}
            />
          </label>

          {/* 只读环境信息预览：打开即拉一次；失败只提示，不阻断填写与提交 */}
          <details open style={{ borderTop: '1px solid var(--dsw-alias-border-l3)', paddingTop: 8 }}>
            <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' }}>
              将附带的环境信息（只读）
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
              {envPreview.status === 'loading' ? <div style={labelStyle}>读取中…</div> : null}
              {envPreview.status === 'error' ? (
                <div style={errorStyle}>{envPreview.error}（不影响填写与提交）</div>
              ) : null}
              {previewEnv ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, ...labelStyle }}>
                  <div>插件版本：{previewEnv.plugin_version}</div>
                  <div>{clientVersionLabel(previewEnv.channel)}：{previewEnv.dsh_version}</div>
                  <div>操作系统：{previewEnv.os}</div>
                  <div>北京时间：{previewEnv.time}</div>
                  <div>渠道：{CLIENT_CHANNEL_LABELS[previewEnv.channel]}</div>
                </div>
              ) : null}
            </div>
          </details>

          {fieldError ? <div style={errorStyle}>{fieldError}</div> : null}
          {serverError ? <div style={errorStyle}>{serverError}</div> : null}
        </div>
      )}
    </Modal>
  )
}

export default FeedbackDialog