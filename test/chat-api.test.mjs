/**
 * 平台 issue 对话客户端（左侧栏「Grape 对话」MVP）单测。
 *
 * 只测纯逻辑与请求映射（注入 fetch），不连真实平台：
 *   - ensure / messages / send 的 URL、鉴权头、请求体；
 *   - 消息窄化（deleted 丢弃）；
 *   - HTTP / 网络 / 超时 / 未配置 的错误码。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ChatApiError,
  chatApiConfigured,
  deleteChatConversation,
  ensureIssueConversation,
  listChatConversations,
  listChatMessages,
  normalizeConversations,
  normalizeMessages,
  recallChatMessage,
  sendChatMessage,
  submitChatMessage,
  submitChatTask,
} from '../lib/chat-api.js'

const CFG = { baseUrl: 'https://grape.example.com/', token: 'grape_test_token', timeout: 30 }

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function capture(body, status = 200) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (body instanceof Error) throw body
    return jsonResponse(body, status)
  }
  return { calls, impl }
}

test('chatApiConfigured：缺 baseUrl / token 即 false', () => {
  assert.equal(chatApiConfigured({ baseUrl: '', token: 'x' }), false)
  assert.equal(chatApiConfigured({ baseUrl: 'https://a', token: '' }), false)
  assert.equal(chatApiConfigured({ baseUrl: 'https://a', token: 't' }), true)
})

test('ensureIssueConversation：POST ensure-issue 并带回 conversation_id', async () => {
  const { calls, impl } = capture({ conversation_id: 'conv-1' })
  const id = await ensureIssueConversation(CFG, 'gitee:o/r', 'IKXR3B', { fetchImpl: impl })
  assert.equal(id, 'conv-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://grape.example.com/api/chat/conversations/ensure-issue')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.authorization, 'Bearer grape_test_token')
  assert.deepEqual(JSON.parse(calls[0].init.body), { repo_key: 'gitee:o/r', issue_number: 'IKXR3B' })
})

test('ensureIssueConversation：缺参 / 响应缺 id 抛 schema', async () => {
  await assert.rejects(() => ensureIssueConversation(CFG, '', '1', { fetchImpl: async () => jsonResponse({}) }),
    (e) => e instanceof ChatApiError && e.code === 'schema')
  await assert.rejects(() => ensureIssueConversation(CFG, 'o/r', '1', { fetchImpl: async () => jsonResponse({}) }),
    (e) => e instanceof ChatApiError && e.code === 'schema')
})

test('listChatMessages：URL before 分页 + 消息窄化（丢弃 deleted）', async () => {
  const { calls, impl } = capture({
    messages: [
      { id: 2, role: 'user', content: 'hi', created_at: '2026-11-27T01:00:00Z' },
      { id: 1, role: 'assistant', content: 'deleted', created_at: '2026-11-27T00:59:00Z', deleted: 1 },
    ],
  })
  const msgs = await listChatMessages(CFG, 'conv-1', 7, { fetchImpl: impl })
  assert.equal(calls[0].url, 'https://grape.example.com/api/chat/messages/conv-1?before=7')
  assert.equal(calls[0].init.method, 'GET')
  assert.deepEqual(msgs, [{ id: 2, role: 'user', content: 'hi', createdAt: '2026-11-27T01:00:00Z' }])
})

test('normalizeMessages：非法输入与空消息被忽略', () => {
  assert.deepEqual(normalizeMessages(null), [])
  assert.deepEqual(normalizeMessages([{ role: '' }, { id: 3, content: 'x' }]),
    [{ id: 3, role: 'assistant', content: 'x', createdAt: '' }])
})

test('sendChatMessage：POST send 返回 reply；HTTP 错误带状态与文案', async () => {
  const ok = capture({ reply: '收到' })
  const reply = await sendChatMessage(CFG, 'conv-1', '  你好  ', { fetchImpl: ok.impl })
  assert.equal(reply, '收到')
  assert.deepEqual(JSON.parse(ok.calls[0].init.body), { conversation_id: 'conv-1', message: '你好' })

  const bad = capture({ message: '对话不存在' }, 404)
  await assert.rejects(() => sendChatMessage(CFG, 'conv-x', 'hi', { fetchImpl: bad.impl }),
    (e) => e instanceof ChatApiError && e.code === 'http' && e.status === 404 && /对话不存在/.test(e.message))
})

test('错误码：网络失败 / AbortError / 未配置', async () => {
  await assert.rejects(() => sendChatMessage(CFG, 'c', 'x', { fetchImpl: async () => { throw new Error('boom') } }),
    (e) => e instanceof ChatApiError && e.code === 'network')
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
  await assert.rejects(() => sendChatMessage(CFG, 'c', 'x', { fetchImpl: async () => { throw abort } }),
    (e) => e instanceof ChatApiError && e.code === 'timeout')
  await assert.rejects(() => sendChatMessage({ baseUrl: '', token: '' }, 'c', 'x', { fetchImpl: async () => jsonResponse({}) }),
    (e) => e instanceof ChatApiError && e.code === 'not-configured')
})

test('normalizeConversations：保留 id/title/repo/issue/updated/type，丢弃无 id', () => {
  const list = normalizeConversations([
    { id: 'c1', title: 'Issue #6', repo_key: 'gitcode:developer_ch/hello-flask', issue_number: 6, updated_at: '2026-11-27 11:00:00', conv_type: 'task' },
    { title: 'no id' },
  ])
  assert.equal(list.length, 1)
  assert.deepEqual(list[0], {
    id: 'c1', title: 'Issue #6', repoKey: 'gitcode:developer_ch/hello-flask',
    issueNumber: '6', updatedAt: '2026-11-27 11:00:00', convType: 'task',
  })
})

test('sendChatMessage：队列模式轮询 task status 直到 done', async () => {
  let statusCalls = 0
  const impl = async (url) => {
    const u = String(url)
    if (u.endsWith('/api/chat/send')) return jsonResponse({ task_id: 't1', reply: '', queued: true })
    if (u.includes('/api/runtime/tasks/t1/status')) {
      statusCalls += 1
      return jsonResponse(statusCalls < 2 ? { status: 'running', result_text: '' } : { status: 'completed', result_text: '最终回复' })
    }
    return jsonResponse({})
  }
  const reply = await sendChatMessage(CFG, 'c1', '在吗', { fetchImpl: impl, pollIntervalMs: 0, maxWaitMs: 1000 })
  assert.equal(reply, '最终回复')
  assert.equal(statusCalls, 2)
})

test('listChatMessages：把相对 chat_img 补成绝对 URL', async () => {
  const impl = async () => jsonResponse({
    messages: [{ id: 1, role: 'user', content: '看 [chat_img:/api/chat/image/c/a.jpg]', created_at: '' }],
  })
  const list = await listChatMessages(CFG, 'c1', 0, { fetchImpl: impl })
  assert.equal(list[0].content, '看 [chat_img:https://grape.example.com/api/chat/image/c/a.jpg]')
})

test('submitChatTask：立即返回 task_id/message_id，不等待回复', async () => {
  const { calls, impl } = capture({ task_id: 'chat_1', message_id: 42, conversation_id: 'c1' })
  const r = await submitChatTask(CFG, 'c1', '你好', { fetchImpl: impl })
  assert.deepEqual(r, { taskId: 'chat_1', messageId: '42', conversationId: 'c1' })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.endsWith('/api/chat/submit'))
})

test('submitChatMessage：chat submit 返回 chat_ 任务号并轮询 chat task status', async () => {
  let statusCalls = 0
  const impl = async (url) => {
    const u = String(url)
    if (u.endsWith('/api/chat/submit')) return jsonResponse({ task_id: 'chat_1', conversation_id: 'c1', status: 'running' })
    if (u.includes('/api/chat/task/chat_1/status')) {
      statusCalls += 1
      return jsonResponse(statusCalls < 2 ? { status: 'running', text: '' } : { status: 'done', text: 'submit 回复' })
    }
    return jsonResponse({})
  }
  const reply = await submitChatMessage(CFG, 'c1', '你好', { fetchImpl: impl, pollIntervalMs: 0, maxWaitMs: 1000 })
  assert.equal(reply, 'submit 回复')
  assert.equal(statusCalls, 2)
})

test('recallChatMessage：POST /api/chat/messages/{id}/recall', async () => {
  const { calls, impl } = capture({ recalled: true })
  await recallChatMessage(CFG, 123, { fetchImpl: impl })
  assert.ok(calls[0].url.endsWith('/api/chat/messages/123/recall'))
  assert.equal(calls[0].init.method, 'POST')
})

test('deleteChatConversation：DELETE /api/chat/conversations/{id}', async () => {
  const { calls, impl } = capture({})
  await deleteChatConversation(CFG, 'conv/1', { fetchImpl: impl })
  assert.ok(calls[0].url.endsWith('/api/chat/conversations/conv%2F1'))
  assert.equal(calls[0].init.method, 'DELETE')
  await assert.rejects(() => deleteChatConversation(CFG, ' ', { fetchImpl: impl }),
    (e) => e instanceof ChatApiError && e.code === 'schema')
})

test('listChatConversations：GET /api/chat/conversations，repo_key 编码 + Bearer', async () => {
  const { calls, impl } = capture({ conversations: [{ id: 'c1', title: 't', repo_key: 'gitcode:o/r', issue_number: 1 }] })
  const list = await listChatConversations(CFG, 'gitcode:o/r', { fetchImpl: impl })
  assert.equal(list.length, 1)
  assert.ok(calls[0].url.endsWith('/api/chat/conversations?repo_key=gitcode%3Ao%2Fr'))
  assert.equal(calls[0].init.headers.authorization, 'Bearer grape_test_token')
})