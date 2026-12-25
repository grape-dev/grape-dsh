/**
 * Issue #80：自动预览可见/恢复可见强制刷新、数据时间更新、刷新失败保留旧数据并标过期。
 *
 * 覆盖：
 *   · 纯判定 shouldRefreshPreview（新鲜窗口内不重复拉，到期才强制刷新）；
 *   · browse-store：force 刷新会更新 savedAt（数据时间）；刷新失败保留旧数据、标 stale、
 *     savedAt 不变（不假装新数据）；
 *   · preview-store.refreshPreviewForRepo：强制刷新 /issues 与「已缓存」的 /pipeline，
 *     未缓存 pipeline 不额外发请求（Issue #28 不新增网络请求）；
 *   · 源码接线：usePreview 绑定 visibilitychange 并调用刷新入口；PreviewCard 标过期。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PREVIEW_REFRESH_MS, shouldRefreshPreview } from '../lib/preview-select.js'
import { installBrowserGlobals, loadClientModule } from './client-bundle.mjs'

const nativeSetTimeout = globalThis.setTimeout

async function flush(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => nativeSetTimeout(r, 0))
}

test('shouldRefreshPreview：无数据不触发（交给首次加载）；新鲜窗口内跳过；到期强制刷新', () => {
  assert.equal(shouldRefreshPreview({ savedAt: undefined, now: 100_000 }), false)
  assert.equal(PREVIEW_REFRESH_MS, 15_000)
  assert.equal(shouldRefreshPreview({ savedAt: 100_000, now: 100_000 + 14_999 }), false)
  assert.equal(shouldRefreshPreview({ savedAt: 100_000, now: 100_000 + 15_000 }), true)
  assert.equal(shouldRefreshPreview({ savedAt: 100_000, now: 100_000 + 60_000 }), true)
})

function installFetch(handler) {
  const log = []
  globalThis.fetch = async (url, init = {}) => {
    log.push(`${init.method || 'GET'} ${url}`)
    return handler(String(url), init, log)
  }
  return log
}

function okEnvelope(data) {
  return { ok: true, status: 200, json: async () => ({ ok: true, data, baseUrl: 'https://grape.example.com' }) }
}

async function loadStores() {
  installBrowserGlobals()
  return loadClientModule(
    "export { ensureIssuesLoaded, refreshIssues, refreshCachedPipeline, pushView, viewState, cachedIssues } from './src/client/browse-store.ts'\n" +
      "export { refreshPreviewForRepo } from './src/client/preview-store.ts'\n",
    { cacheKey: 'preview-browse' },
  )
}

test('browse-store：force 刷新更新 savedAt；失败保留旧数据并标 stale（savedAt 不变）', async () => {
  const mod = await loadStores()
  let fail = false
  let payload = { issues: [{ issue_number: '5', status: 'processing', title: 'old' }], total: 1 }
  const log = installFetch(async (url) => {
    if (fail) return { ok: false, status: 502, json: async () => ({ ok: false, message: 'boom' }) }
    return okEnvelope(payload)
  })

  mod.ensureIssuesLoaded('o', 'r', 'gitcode')
  await flush()
  const first = mod.viewState({ kind: 'issues', owner: 'o', repo: 'r', platform: 'gitcode' })
  assert.equal(first.data.issues[0].title, 'old')
  assert.equal(first.stale, false)
  assert.ok(first.savedAt > 0, '成功取数必须写入数据时间')
  assert.ok(log.some((l) => l.includes('grape-panel-api/issues')), '必须走宿主 /issues 代理')

  const savedAtBefore = first.savedAt
  await new Promise((r) => nativeSetTimeout(r, 5))
  fail = true
  mod.refreshIssues?.('o', 'r', 'gitcode')
  await flush()
  const failed = mod.viewState({ kind: 'issues', owner: 'o', repo: 'r', platform: 'gitcode' })
  assert.equal(failed.data.issues[0].title, 'old', '刷新失败必须保留旧数据（不清空卡片）')
  assert.equal(failed.stale, true, '刷新失败必须标注过期')
  assert.equal(failed.savedAt, savedAtBefore, '失败不得把数据时间刷新成现在')
  assert.match(String(failed.error), /boom/)

  fail = false
  payload = { issues: [{ issue_number: '5', status: 'pending_review', title: 'new' }], total: 1 }
  await new Promise((r) => nativeSetTimeout(r, 5))
  mod.refreshIssues('o', 'r', 'gitcode')
  await flush()
  const recovered = mod.viewState({ kind: 'issues', owner: 'o', repo: 'r', platform: 'gitcode' })
  assert.equal(recovered.data.issues[0].title, 'new', '恢复后展示最新数据')
  assert.equal(recovered.stale, false, '成功刷新清除过期标记')
  assert.ok(recovered.savedAt > savedAtBefore, '成功刷新必须更新数据时间')
  // 刷新请求（首次之后的两次 /issues）必须都带 force=1（绕过本地有数据跳过与宿主 TTL）
  const issueReqs = log.filter((l) => l.includes('grape-panel-api/issues'))
  assert.equal(issueReqs.length, 3, '首次加载 + 失败刷新 + 恢复刷新共 3 次 /issues 请求')
  assert.doesNotMatch(issueReqs[0], /force=1/, '首次加载不强制刷新')
  assert.match(issueReqs[1], /force=1/, 'refreshIssues 必须带 force=1')
  assert.match(issueReqs[2], /force=1/, 'refreshIssues 必须带 force=1')
})

test('refreshIssues 必须带 force=1；preview 刷新只刷新已缓存 pipeline（未缓存不另发请求）', async () => {
  const mod = await loadStores()
  const log = installFetch(async (url) => {
    if (String(url).includes('/pipeline')) return okEnvelope({ segments: [{ tag: 'coding', status: 'running', seq: 1 }] })
    return okEnvelope({ issues: [{ issue_number: '5', status: 'processing', title: 'x' }], total: 1 })
  })

  // 先让 /issues 有缓存
  mod.ensureIssuesLoaded('o', 'r', 'gitcode')
  await flush()
  // 未缓存 pipeline 时：预览刷新不得为 pipeline 另发请求
  mod.refreshPreviewForRepo({ owner: 'o', repo: 'r', platform: 'gitcode' }, { owner: 'o', repo: 'r', number: '5', platform: 'gitcode' })
  await flush()
  assert.equal(log.filter((l) => l.includes('/pipeline')).length, 0, '未缓存 pipeline 不得为了预览额外取数')

  // 缓存 pipeline（模拟用户先前在浏览里打开过）
  mod.pushView({ kind: 'pipeline', owner: 'o', repo: 'r', number: '5', platform: 'gitcode' })
  await flush()
  assert.equal(log.filter((l) => l.includes('/pipeline')).length, 1)
  log.length = 0

  mod.refreshPreviewForRepo({ owner: 'o', repo: 'r', platform: 'gitcode' }, { owner: 'o', repo: 'r', number: '5', platform: 'gitcode' })
  await flush()
  const issuesReqs = log.filter((l) => l.includes('grape-panel-api/issues'))
  const pipeReqs = log.filter((l) => l.includes('grape-panel-api/pipeline'))
  assert.equal(issuesReqs.length, 1, '预览可见刷新必须强制刷新 /issues 一次')
  assert.match(issuesReqs[0], /force=1/, '/issues 强刷必须带 force=1')
  assert.equal(pipeReqs.length, 1, '已缓存 /pipeline 必须一起强刷')
  assert.match(pipeReqs[0], /force=1/, '/pipeline 强刷必须带 force=1')
})

test('集成：刷新失败保留旧数据 → 实时面板仍渲染 PreviewCard 且含过期标注', async () => {
  installBrowserGlobals()
  let fail = false
  let payload = { issues: [{ issue_number: '5', status: 'processing', title: 'old-title' }], total: 1 }
  installFetch(async (url) => {
    if (String(url).includes('/issues')) {
      if (fail) return { ok: false, status: 502, json: async () => ({ ok: false, message: 'boom' }) }
      return okEnvelope(payload)
    }
    return okEnvelope({})
  })
  const mod = await loadClientModule(
    "import React from 'react'\n" +
      "import { renderToStaticMarkup } from 'react-dom/server'\n" +
      "import { GrapeFocusPanel } from './src/client/GrapeFocusPanel.tsx'\n" +
      "export { pushView, refreshIssues } from './src/client/browse-store.ts'\n" +
      "export function renderPanel() { return renderToStaticMarkup(React.createElement(GrapeFocusPanel)) }\n",
    { cacheKey: 'preview-panel-integration', nodeRequire: true },
  )

  mod.pushView({ kind: 'issues', owner: 'o', repo: 'r', platform: 'gitcode' })
  await flush()
  const okHtml = mod.renderPanel()
  assert.match(okHtml, /自动预览/, '成功取数后显示预览卡')
  assert.match(okHtml, /#5 old-title/, '成功取数后预览卡显示 issue')
  assert.doesNotMatch(okHtml, /数据可能已过期/, '成功取数不标过期')

  fail = true
  mod.refreshIssues('o', 'r', 'gitcode')
  await flush()
  const failedHtml = mod.renderPanel()
  assert.match(failedHtml, /自动预览/, '刷新失败旧预览卡不得消失')
  assert.match(failedHtml, /#5 old-title/, '刷新失败仍展示旧数据')
  assert.match(failedHtml, /刷新失败，数据可能已过期/, '刷新失败必须有过期标注')
})

test('接线：usePreview 绑定 visibilitychange 调刷新入口；PreviewCard 显示过期标注', () => {
  const preview = readFileSync(new URL('../src/client/preview-store.ts', import.meta.url), 'utf8')
  assert.match(preview, /refreshPreviewForRepo/, '预览 store 必须提供/调用统一刷新入口')
  assert.match(preview, /visibilitychange/, '恢复可见时必须触发预览刷新')
  assert.match(preview, /shouldRefreshPreview/, '可见打开时按新鲜窗口决定是否强制刷新')
  // Issue #28 约束仍成立：preview-store 自身不得直连网络或落盘
  assert.doesNotMatch(preview, /panelGet/, '预览不得直接发面板请求（经 browse-store）')
  assert.doesNotMatch(preview, /\bfetch\s*\(/, '预览不得直接调用 fetch')
  assert.doesNotMatch(preview, /localStorage/, '预览不得写 localStorage')

  const panel = readFileSync(new URL('../src/client/GrapeFocusPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /刷新失败|数据可能已过期/, '刷新失败时预览卡必须标注数据可能过期')
  assert.match(panel, /stale=\{preview\.stale\}/, '预览卡必须接收 stale 标记')
})