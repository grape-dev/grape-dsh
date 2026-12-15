/**
 * Issue #70 接线面（切片 2）：takeover 复用统一令牌通道 + 模型 shell / headless worker 接入。
 *
 * 三项契约：
 *   ① 接管工作区令牌文件走统一写入实现（0600 文件、新建目录 0700），
 *      env 文件只提供 `GRAPE_AUTH_FILE` 路径（`GRAPE_API_TOKEN` 值通道下线）；
 *   ② 插件挂载时把可用令牌文件发布进进程 env —— headless 部署（无 shellEnv 服务）
 *      靠它让 worker / shell 继承同一通道；已有引擎下发路径时不覆盖；
 *   ③ shellEnv 贡献者只转发**路径**（dsh scrub 后存活），不再转发令牌值。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { apply, prepareTakeoverWorkspace } from '../lib/index.js'
import { disposeAuthFiles } from '../lib/auth-file.js'

const POSIX = process.platform !== 'win32'
const FAKE_SESSION_TOKEN = 'grape_fake_takeover_k1_0123456789abcdef'

/** 最小宿主 ctx：只提供 apply() 实际用到的面（tools/on/inject），其余服务缺省不注入 */
function makeFakeCtx(captured) {
  const noop = () => () => {}
  return {
    tools: { register() {} },
    on() { return () => {} },
    inject(names, callback) {
      const name = Array.isArray(names) ? names[0] : String(names)
      if (name === 'shellEnv') {
        callback({
          shellEnv: {
            register(contributor) {
              captured.shellEnv.push(contributor)
              return () => {}
            },
          },
        })
      }
      // 其它服务（webServer / workspaceRegistry / terminalController …）缺省不注入：
      // 与真实 headless 部署一致，apply() 不能因此抛错。
      return () => {}
    },
  }
}

test('takeover 工作区：令牌文件 0600、新建目录 0700、env 文件导出 GRAPE_AUTH_FILE 路径', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-wiring-'))
  const cwd = join(root, 'issue-70', 'coding')
  try {
    const ws = await prepareTakeoverWorkspace(cwd, {
      GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN,
      GRAPE_SERVER_URL: 'https://example.test',
      REPO_FULL_NAME: 'grape-dev/grape-dsh',
      ISSUE_NUMBER: '70',
    })

    assert.equal(ws.error, '')
    assert.equal(ws.created, true, '目录应被创建')
    assert.equal(ws.tokenFile, join(cwd, '.grape-takeover-token'))
    assert.equal(readFileSync(ws.tokenFile, 'utf8'), FAKE_SESSION_TOKEN)

    const envFile = readFileSync(ws.envFile, 'utf8')
    assert.match(envFile, new RegExp(`export GRAPE_AUTH_FILE='${ws.tokenFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`),
      'env 文件必须导出令牌文件路径（新 shell source 后靠路径恢复）')
    assert.ok(!envFile.includes('GRAPE_API_TOKEN'), 'GRAPE_API_TOKEN 值通道不得再出现')
    assert.ok(envFile.includes("REPO_FULL_NAME='grape-dev/grape-dsh'"), '非令牌白名单键照常导出')

    if (POSIX) {
      assert.equal((statSync(ws.tokenFile).mode & 0o777).toString(8), '600', '令牌文件应为 0600')
      assert.equal((statSync(ws.envFile).mode & 0o777).toString(8), '600', 'env 文件应为 0600')
      assert.equal((statSync(cwd).mode & 0o777).toString(8), '700', '新建的工作区目录应为 0700')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('takeover 工作区：无 session token 时不写令牌文件（不臆造凭据），env 文件照常可 source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-wiring-'))
  const cwd = join(root, 'no-token')
  try {
    const ws = await prepareTakeoverWorkspace(cwd, { REPO_FULL_NAME: 'grape-dev/grape-dsh' })
    assert.equal(ws.error, '')
    assert.equal(ws.tokenFile, '')
    assert.ok(existsSync(ws.envFile))
    assert.ok(!readFileSync(ws.envFile, 'utf8').includes('GRAPE_AUTH_FILE'), '无令牌时不得导出路径')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('takeover env 文件 source 后：新 shell 即便不继承令牌值也能凭路径调通', async () => {
  if (process.platform === 'win32') {
    assert.ok(true, 'Windows 走 .ps1 形态（dot-source），本断言只在 POSIX 上机检')
    return
  }
  const bash = spawnSync('bash', ['--version'], { encoding: 'utf8' })
  if (bash.status !== 0) {
    assert.ok(true, 'bash 不可用：跳过（其余用例已覆盖路径语义）')
    return
  }

  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-shell-'))
  const cwd = join(root, 'workspace')
  const probe = join(root, 'probe.cjs')
  writeFileSync(probe, `#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const p = process.env.GRAPE_AUTH_FILE || ''
const out = { authEnv: p, content: '', leakKeys: [] }
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === 'string' && (v.includes(${JSON.stringify(FAKE_SESSION_TOKEN)}) || v.startsWith('grape_fake_'))) out.leakKeys.push(k)
}
try { out.content = p ? readFileSync(p, 'utf8') : '' } catch (err) { out.error = String(err) }
process.stdout.write(JSON.stringify(out))
`)
  try {
    const ws = await prepareTakeoverWorkspace(cwd, {
      GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN,
      GRAPE_SERVER_URL: 'https://example.test',
    })
    assert.equal(ws.error, '')

    // 新 shell 的语义：source 环境文件拿到**路径**，然后把值通道清掉（新 shell 不继承令牌值），
    // 只剩 GRAPE_AUTH_FILE 时必须依然能读到令牌 —— 否则「靠文件恢复」就是空话。
    const script = [
      'set -a',
      `. '${ws.envFile}'`,
      'set +a',
      'unset GRAPE_SESSION_TOKEN GRAPE_API_TOKEN DSH_GRAPE_SESSION_TOKEN',
      `exec '${process.execPath}' '${probe}'`,
    ].join('; ')
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root } })
    assert.equal(r.status, 0, `shell 探针应 exit 0：${r.stderr}`)
    const out = JSON.parse(r.stdout)
    assert.equal(out.authEnv, ws.tokenFile, 'source 后 shell 里应拿到令牌文件路径')
    assert.equal(out.content, FAKE_SESSION_TOKEN, '凭文件即可鉴权（不依赖继承来的令牌值）')
    assert.deepEqual(out.leakKeys, [], `清掉值通道后 shell env 不应再有令牌值：${JSON.stringify(out.leakKeys)}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('插件挂载：把令牌文件发布进进程 env（headless worker / shell 的继承面）', () => {
  disposeAuthFiles()
  const prev = {
    authFile: process.env.GRAPE_AUTH_FILE,
    session: process.env.GRAPE_SESSION_TOKEN,
  }
  // 模拟「宿主没有引擎下发路径」的部署（纯 headless）：插件必须自己补上这条通道
  delete process.env.GRAPE_AUTH_FILE
  delete process.env.GRAPE_SESSION_TOKEN
  try {
    const configToken = 'grape_fake_mount_config_token'
    const captured = { shellEnv: [] }
    apply(makeFakeCtx(captured), { token: configToken })

    const published = process.env.GRAPE_AUTH_FILE || ''
    assert.ok(published, '挂载后进程 env 应带上 GRAPE_AUTH_FILE（headless 部署的继承面）')
    assert.ok(existsSync(published), `发布的路径应指向真实文件：${published}`)
    assert.equal(readFileSync(published, 'utf8'), configToken, '文件内容应为配置里的令牌')

    assert.equal(captured.shellEnv.length, 1, 'shellEnv 贡献者应注册一次')
    const contributor = captured.shellEnv[0]
    assert.equal(contributor.name, 'grape-auth-file')
    assert.ok(Object.keys(contributor.variables).includes('GRAPE_AUTH_FILE'), '贡献变量必须是路径变量')

    const resolved = contributor.resolve()
    assert.equal(resolved.GRAPE_AUTH_FILE, published, 'shell 侧只拿到路径')
    assert.deepEqual(Object.keys(resolved), ['GRAPE_AUTH_FILE'], 'shell 侧不得再出现令牌值变量')
  } finally {
    if (prev.authFile === undefined) delete process.env.GRAPE_AUTH_FILE
    else process.env.GRAPE_AUTH_FILE = prev.authFile
    if (prev.session === undefined) delete process.env.GRAPE_SESSION_TOKEN
    else process.env.GRAPE_SESSION_TOKEN = prev.session
    disposeAuthFiles()
  }
})

test('插件挂载：宿主已有引擎下发 GRAPE_AUTH_FILE 时不覆盖（任务身份优先）', () => {
  const prevAuth = process.env.GRAPE_AUTH_FILE
  const prevSession = process.env.GRAPE_SESSION_TOKEN
  process.env.GRAPE_AUTH_FILE = '/engine/owned/session.tok'
  delete process.env.GRAPE_SESSION_TOKEN
  try {
    apply(makeFakeCtx({ shellEnv: [] }), { token: 'grape_fake_mount_config_token' })
    assert.equal(process.env.GRAPE_AUTH_FILE, '/engine/owned/session.tok', '引擎下发路径不得被插件覆盖')
  } finally {
    if (prevAuth === undefined) delete process.env.GRAPE_AUTH_FILE
    else process.env.GRAPE_AUTH_FILE = prevAuth
    if (prevSession === undefined) delete process.env.GRAPE_SESSION_TOKEN
    else process.env.GRAPE_SESSION_TOKEN = prevSession
  }
})

test('值通道下线红线：lib 里不再注册 DSH_GRAPE_SESSION_TOKEN 值转发', () => {
  const src = readFileSync(join(process.cwd(), 'lib', 'index.js'), 'utf8')
  assert.ok(!/DSH_GRAPE_SESSION_TOKEN\s*:/.test(src), 'shellEnv 不再注册令牌值变量（值通道下线）')
  assert.ok(src.includes('createShellAuthContributor'), '模型 shell 应接统一的文件通道')
  assert.ok(src.includes('prepareTakeoverWorkspace'), 'takeover 入口仍在')
  const cli = readFileSync(join(process.cwd(), 'lib', 'auth-file.js'), 'utf8')
  assert.ok(cli.includes('GRAPE_AUTH_FILE'), '统一实现在 auth-file 模块')
  assert.ok(existsSync(join(process.cwd(), 'lib', 'auth-file.js')), 'auth-file 模块应编译产出')
  assert.ok(dirname(join(process.cwd(), 'lib', 'auth-file.js')), 'ok')
})