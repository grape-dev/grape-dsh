/**
 * Issue #70：令牌传递统一为「0700 目录 + 0600 文件 + GRAPE_AUTH_FILE」单一通道。
 *
 * 契约（三场景统一，值通道下线）：
 *   · 插件直 spawn（execGrape）：argv 无 `--token`、子进程 env 无令牌**值**
 *     （GRAPE_API_TOKEN / GRAPE_SESSION_TOKEN / DSH_GRAPE_SESSION_TOKEN 全部剔除），
 *     只有 `GRAPE_AUTH_FILE` 指向 0600 文件（目录 0700）；
 *   · 模型 shell（agent bash）：dsh 子进程 scrub（名字命中 /KEY|PASSWORD|SECRET|TOKEN/i 的
 *     env 变量被剔除）之后 `GRAPE_AUTH_FILE` 必须存活并指向可读的令牌文件；
 *   · headless worker：同一通道、同一文件模块，env 里同样没有令牌值；
 *   · 生命周期：进程级复用、热改重建、退出清理、外部误删自愈、非零退出/abort 不误删、
 *     启动清扫 24h 只清「所属进程已死」的残留（在用文件不删）；
 *   · 口径说明（Spec AC「非零退出清理、abort 清理」的落地语义）：清理是**进程级**的，
 *     不是调用级 —— 单次非零退出 / abort 时文件**不删**（在途调用可能仍在读），
 *     统一在进程退出 / 插件卸载（dispose）时回收。下面 :334 / :346 即该口径的正向断言：
 *     「调用失败不误删 + dispose 可清」；功能目标「退出无残留 + 在途不断」由 :361 覆盖。
 *   · takeover 工作区令牌文件复用同一写入实现（0600 文件 + 父目录 0700）。
 *
 * 为什么跑 `lib/`：本仓零测试框架，`npm test` 先 tsc 再跑 node:test 产物。
 * 测试令牌均为假值（`grape_fake_...`），非真实凭据。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'

import {
  buildAuthChildEnv,
  createShellAuthContributor,
  disposeAuthFiles,
  ensureAuthFile,
  publishAuthFileEnv,
  publishShellAuthFile,
  resolveCliAuthFile,
  resolveShellAuthFile,
  stripTokenValueChannels,
  sweepStaleAuthDirs,
  writeAuthFileAt,
} from '../lib/auth-file.js'
import { execGrape } from '../lib/cli-client.js'

/** 测试专用假令牌（非真实凭据；嵌入 fake bin 做 env 泄漏自检） */
const FAKE_TOKEN = 'grape_fake_tok_TEST_ONLY_0123456789abcdef'
const FAKE_SESSION_TOKEN = 'grape_fake_session_k1_abcdef0123456789'

/** dsh 子进程服务的 env scrub 正则（宿主侧真实规则，逐字照抄） */
const SCRUB_RE = /KEY|PASSWORD|SECRET|TOKEN/i

const POSIX = process.platform !== 'win32'

/**
 * 生成 fake grape 可执行文件：
 *   无参数       → 打印 { argv, authEnv, cliMode, authFile:{content,mode,dirMode}, envLeakKeys }
 *   含 `--fail`  → 退出码 3（覆盖非零退出路径）
 *   含 `--sleep` → 挂 5 秒（覆盖 abort 路径）
 */
function makeFakeGrape(dir) {
  const bin = join(dir, 'fake-grape.cjs')
  const script = `#!/usr/bin/env node
const { readFileSync, statSync } = require('node:fs')
const { dirname } = require('node:path')
if (process.argv.includes('--fail')) process.exit(3)
if (process.argv.includes('--sleep')) {
  setTimeout(() => process.exit(0), 5000)
  process.stdout.write('')
} else {
  const out = {
    argv: process.argv.slice(2),
    authEnv: process.env.GRAPE_AUTH_FILE,
    cliMode: process.env.GRAPE_CLI_MODE,
    envLeakKeys: Object.entries(process.env)
      .filter(([, v]) => typeof v === 'string' && v.includes(${JSON.stringify(FAKE_TOKEN)}))
      .map(([k]) => k),
  }
  try {
    if (out.authEnv) {
      out.authFile = {
        content: readFileSync(out.authEnv, 'utf8'),
        mode: (statSync(out.authEnv).mode & 0o777).toString(8),
        dirMode: (statSync(dirname(out.authEnv)).mode & 0o777).toString(8),
      }
    }
  } catch (err) {
    out.authFileError = String(err)
  }
  process.stdout.write(JSON.stringify(out))
}
`
  writeFileSync(bin, script, { mode: 0o755 })
  chmodSync(bin, 0o755)
  return bin
}

/** 本次测试独立工作目录（fake bin 隔离） */
const WORK = mkdtempSync(join(tmpdir(), 'grape-dsh-auth-test-'))
const BIN = makeFakeGrape(WORK)

function makeConfig(token) {
  return { bin: BIN, baseUrl: 'http://example.test', token, timeout: 10 }
}

/** env 里所有「值含令牌明文」的键（泄漏自检） */
function leakKeys(env) {
  return Object.entries(env)
    .filter(([, v]) => typeof v === 'string' && (v.includes(FAKE_TOKEN) || v.includes(FAKE_SESSION_TOKEN)))
    .map(([k]) => k)
}

/** 复刻 dsh 的父进程 env scrub（剥掉名字命中 /KEY|PASSWORD|SECRET|TOKEN/i 的变量） */
function scrub(env) {
  const out = {}
  for (const [k, v] of Object.entries(env)) {
    if (SCRUB_RE.test(k)) continue
    out[k] = v
  }
  return out
}

/**
 * 以「新 shell / headless worker 的进程 env」跑一次 grape CLI 等价调用：
 * 子进程只拿 scrub 后的 env（令牌值一律不在里面），靠 GRAPE_AUTH_FILE 指向的文件鉴权。
 */
function runChildWithEnv(env) {
  const probe = join(WORK, 'probe.cjs')
  writeFileSync(probe, `#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const p = process.env.GRAPE_AUTH_FILE || ''
const out = { authEnv: p, cliMode: process.env.GRAPE_CLI_MODE || '', envLeakKeys: [] }
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === 'string' && (v.includes(${JSON.stringify(FAKE_TOKEN)}) || v.includes(${JSON.stringify(FAKE_SESSION_TOKEN)}))) out.envLeakKeys.push(k)
}
try { out.content = p ? readFileSync(p, 'utf8') : '' } catch (err) { out.error = String(err) }
process.stdout.write(JSON.stringify(out))
`)
  const r = spawnSync(process.execPath, [probe], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, `探针进程应 exit 0：${r.stderr}`)
  return JSON.parse(r.stdout)
}

// ───────────────────── 场景①插件直 spawn ─────────────────────

test('场景①直 spawn：argv 无令牌、子进程 env 无令牌值，只经 GRAPE_AUTH_FILE 传递', async () => {
  const prevApi = process.env.GRAPE_API_TOKEN
  const prevSession = process.env.GRAPE_SESSION_TOKEN
  process.env.GRAPE_API_TOKEN = FAKE_TOKEN          // 宿主机上残留的值通道不得跟着进子进程
  process.env.GRAPE_SESSION_TOKEN = FAKE_SESSION_TOKEN
  try {
    const out = await execGrape(makeConfig(FAKE_TOKEN), ['issues', 'list', '--json-out'])

    // argv：无 --token 旗标、无令牌值（ps aux / /proc/<pid>/cmdline 零泄露）
    assert.equal(out.argv.indexOf('--token'), -1, `argv 不应含 --token：${JSON.stringify(out.argv)}`)
    assert.ok(!out.argv.some((a) => String(a).includes(FAKE_TOKEN)), 'argv 不应含令牌值')

    // env：只增 GRAPE_AUTH_FILE（路径），既有 GRAPE_CLI_MODE 行为保留
    assert.equal(out.cliMode, 'USER')
    assert.equal(typeof out.authEnv, 'string')
    assert.ok(out.authEnv.length > 0, 'env.GRAPE_AUTH_FILE 应非空')

    // env 零泄露：值通道一律剔除（连宿主残留的 GRAPE_API_TOKEN 都不许带进去）
    assert.deepEqual(out.envLeakKeys, [], `子进程 env 泄漏令牌：${JSON.stringify(out.envLeakKeys)}`)

    // 文件：内容=令牌，0600；目录 0700（POSIX）
    assert.equal(out.authFile?.content, FAKE_TOKEN)
    if (POSIX) {
      assert.equal(out.authFile?.mode, '600', `令牌文件权限应为 600，实际 ${out.authFile?.mode}`)
      assert.equal(out.authFile?.dirMode, '700', `令牌目录权限应为 700，实际 ${out.authFile?.dirMode}`)
    }
  } finally {
    if (prevApi === undefined) delete process.env.GRAPE_API_TOKEN
    else process.env.GRAPE_API_TOKEN = prevApi
    if (prevSession === undefined) delete process.env.GRAPE_SESSION_TOKEN
    else process.env.GRAPE_SESSION_TOKEN = prevSession
  }
})

// ───────────────────── 场景②模型 shell ─────────────────────

test('场景②模型 shell：scrub 后 GRAPE_AUTH_FILE 存活，新 shell 凭文件鉴权成功', () => {
  const token = FAKE_TOKEN
  const env = {}
  publishAuthFileEnv(ensureAuthFile(token), env)
  const shellEnv = scrub(env)

  // scrub 只按变量名清洗：GRAPE_AUTH_FILE 不命中 → 存活
  assert.ok(shellEnv.GRAPE_AUTH_FILE, 'scrub 后 GRAPE_AUTH_FILE 必须存活')
  assert.deepEqual(leakKeys(shellEnv), [], 'shell env 不应含令牌值')

  const child = runChildWithEnv(shellEnv)
  assert.equal(child.authEnv, shellEnv.GRAPE_AUTH_FILE)
  assert.equal(child.content, token, '新 shell 应能从 0600 文件读到令牌（鉴权通道成立）')
  assert.deepEqual(child.envLeakKeys, [], '子进程 env 不应含令牌值')
})

test('场景②模型 shell：新建 shell 不继承令牌值，靠文件路径恢复', () => {
  // 宿主 env 里放一个「值通道」，scrub 会把它洗掉；文件通道必须独立存活
  const hostEnv = { GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN }
  const shellEnv = scrub(hostEnv)

  assert.equal(shellEnv.GRAPE_SESSION_TOKEN, undefined, '前置：GRAPE_SESSION_TOKEN 应被 scrub 洗掉')

  const path = resolveShellAuthFile({ env: { GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN }, configToken: FAKE_TOKEN })
  assert.ok(path, '应能由 session token 生成可用文件路径')
  const child = runChildWithEnv({ GRAPE_AUTH_FILE: path })
  assert.equal(child.content, FAKE_SESSION_TOKEN, '恢复语义：文件里是该 shell 原本该用的令牌')
})

test('场景②resolveShellAuthFile 优先级：引擎下发 GRAPE_AUTH_FILE > session token > 配置 token', () => {
  // 引擎下发的是**外部**文件（不在插件自己的 grape-dsh-tok-* 目录里），插件对它不校验不覆盖。
  const engineDir = mkdtempSync(join(tmpdir(), 'grape-dsh-engine-fixture-'))
  const enginePath = join(engineDir, 'session.tok')
  writeFileSync(enginePath, 'grape_fake_engine_file_token', { mode: 0o600 })
  try {
    // ① 引擎已下发文件（任务身份）：原样沿用，不覆盖
    assert.equal(
      resolveShellAuthFile({ env: { GRAPE_AUTH_FILE: enginePath }, configToken: FAKE_TOKEN }),
      enginePath,
      '引擎下发路径应优先（不改变任务身份）',
    )
  } finally {
    rmSync(engineDir, { recursive: true, force: true })
  }

  // ② 无引擎文件但有 session token：生成 session token 的文件（任务身份不变）
  const sessionPath = resolveShellAuthFile({ env: { GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN }, configToken: FAKE_TOKEN })
  assert.equal(readFileSync(sessionPath, 'utf8'), FAKE_SESSION_TOKEN)

  // ③ 都没有：退回插件配置 token（单一来源 grape-tools.config.token）
  const cfgPath = resolveShellAuthFile({ env: {}, configToken: FAKE_TOKEN })
  assert.equal(readFileSync(cfgPath, 'utf8'), FAKE_TOKEN)

  // ④ 全缺：空串（调用方明确报配置缺失，不臆造）
  assert.equal(resolveShellAuthFile({ env: {}, configToken: '' }), '')
})

// ───────────────────── 场景③headless worker ─────────────────────

test('场景③headless worker：同一通道、env 无令牌值，worker 进程凭文件鉴权成功', () => {
  const path = resolveShellAuthFile({ env: { GRAPE_API_TOKEN: FAKE_TOKEN }, configToken: FAKE_TOKEN })
  const workerEnv = buildAuthChildEnv({ GRAPE_API_TOKEN: FAKE_TOKEN, PATH: process.env.PATH }, path)
  const scrubbed = scrub(workerEnv)

  assert.equal(scrubbed.GRAPE_AUTH_FILE, path, 'worker env 只认文件路径')
  assert.equal(scrubbed.GRAPE_API_TOKEN, undefined, 'worker env 不应再有值通道')
  assert.deepEqual(leakKeys(scrubbed), [], 'worker env 不应含令牌值')

  const child = runChildWithEnv(scrubbed)
  assert.equal(child.content, FAKE_TOKEN)
})

test('buildAuthChildEnv / stripTokenValueChannels：值通道一律剔除，文件路径保留', () => {
  const base = {
    PATH: '/usr/bin',
    GRAPE_API_TOKEN: FAKE_TOKEN,
    GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN,
    DSH_GRAPE_SESSION_TOKEN: FAKE_SESSION_TOKEN,
    GRAPE_CLI_MODE: 'USER',
  }
  const env = buildAuthChildEnv(base, '/tmp/x/token')

  assert.equal(env.GRAPE_API_TOKEN, undefined)
  assert.equal(env.GRAPE_SESSION_TOKEN, undefined)
  assert.equal(env.DSH_GRAPE_SESSION_TOKEN, undefined)
  assert.equal(env.GRAPE_AUTH_FILE, '/tmp/x/token')
  assert.equal(env.GRAPE_CLI_MODE, 'USER', '非令牌通道的原样保留')
  assert.equal(env.PATH, '/usr/bin')

  // 无文件（令牌为空）时也不得把值通道漏回来
  assert.equal(stripTokenValueChannels({ GRAPE_API_TOKEN: FAKE_TOKEN }).GRAPE_API_TOKEN, undefined)
  assert.equal(buildAuthChildEnv({ GRAPE_API_TOKEN: FAKE_TOKEN }, '').GRAPE_API_TOKEN, undefined)
})

// ───────────────────── 文件 / 目录权限 ─────────────────────

test('令牌文件 0600、令牌目录 0700（POSIX）；Windows 由目录隔离兜底', () => {
  const file = ensureAuthFile(FAKE_TOKEN)
  const fileMode = statSync(file).mode & 0o777
  const dirMode = statSync(dirname(file)).mode & 0o777

  if (POSIX) {
    assert.equal(fileMode.toString(8), '600', `文件权限应为 600，实际 ${fileMode.toString(8)}`)
    assert.equal(dirMode.toString(8), '700', `目录权限应为 700，实际 ${dirMode.toString(8)}`)
  } else {
    // Windows 上 chmod 只影响只读位，0600 不是真实 ACL 强度 —— 由 0700 目录隔离 + 不可继承声明兜底，
    // 故只断言文件确实落在本模块自己的隔离目录里（见 README「Windows 边界」）。
    assert.ok(String(file).includes('grape-dsh-tok-'), 'Windows 上令牌文件必须落在隔离目录内')
  }
})

test('writeAuthFileAt：takeover 复用同一写入实现（0600 文件 + 新建父目录 0700）', () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-takeover-ws-'))
  const nested = join(root, '.grape-takeover-auth')
  try {
    const out = writeAuthFileAt(join(nested, 'token'), FAKE_TOKEN)
    assert.equal(out.file, join(nested, 'token'))
    assert.equal(readFileSync(out.file, 'utf8'), FAKE_TOKEN)
    if (POSIX) {
      assert.equal((statSync(out.file).mode & 0o777).toString(8), '600')
      assert.equal((statSync(nested).mode & 0o777).toString(8), '700', '新建的目录应为 0700')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ───────────────────── 生命周期 ─────────────────────

test('进程级复用：同一令牌重复调用不新建文件（不制造垃圾，N 次调用一条通道）', async () => {
  disposeAuthFiles()
  const first = await execGrape(makeConfig(FAKE_TOKEN), ['ok'])
  const second = await execGrape(makeConfig(FAKE_TOKEN), ['ok'])
  assert.equal(second.authEnv, first.authEnv, '同令牌应复用同一文件')
  disposeAuthFiles()
  assert.ok(!existsSync(first.authEnv), 'dispose 后无残留')
})

test('热改重建：令牌变化即写新文件并清掉旧文件', async () => {
  disposeAuthFiles()
  const a = await execGrape(makeConfig('grape_fake_rotate_A'), ['ok'])
  const b = await execGrape(makeConfig('grape_fake_rotate_B'), ['ok'])

  assert.notEqual(b.authEnv, a.authEnv, '令牌变化应换文件')
  assert.equal(b.authFile?.content, 'grape_fake_rotate_B')
  assert.ok(!existsSync(a.authEnv), '旧令牌文件应被清理')
  assert.ok(!existsSync(dirname(a.authEnv)), '旧令牌目录应被清理')

  disposeAuthFiles()
})

test('外部误删自愈：缓存命中但文件已删 → 下次调用重写，鉴权不断', async () => {
  disposeAuthFiles()
  const token = 'grape_fake_selfheal'
  const first = await execGrape(makeConfig(token), ['ok'])
  rmSync(dirname(first.authEnv), { recursive: true, force: true })
  assert.ok(!existsSync(first.authEnv), '前置：文件已被外部删除')

  const second = await execGrape(makeConfig(token), ['ok'])
  assert.ok(existsSync(second.authEnv), '应自愈重写')
  assert.equal(second.authFile?.content, token)
  if (POSIX) assert.equal(second.authFile?.mode, '600', '自愈后权限位仍为 0600')

  disposeAuthFiles()
})

test('非零退出：调用失败不误删令牌文件（在途调用仍可用），dispose 可清', async () => {
  disposeAuthFiles()
  const cfg = makeConfig('grape_fake_exitpath')
  await assert.rejects(() => execGrape(cfg, ['--fail']), /grape CLI/)

  const out = await execGrape(cfg, ['ok'])
  assert.equal(out.authFile?.content, 'grape_fake_exitpath')

  disposeAuthFiles()
  assert.ok(!existsSync(out.authEnv), 'dispose 后无残留')
})

test('abort：取消调用不误删令牌文件，dispose 可清', async () => {
  disposeAuthFiles()
  const cfg = makeConfig('grape_fake_abortpath')
  const ac = new AbortController()
  const pending = execGrape(cfg, ['--sleep'], ac.signal)
  setTimeout(() => ac.abort(), 100)
  await assert.rejects(() => pending, /grape CLI|Aborted/)

  const out = await execGrape(cfg, ['ok'])
  assert.equal(out.authFile?.content, 'grape_fake_abortpath')

  disposeAuthFiles()
  assert.ok(!existsSync(out.authEnv), 'dispose 后无残留')
})

test('进程退出：exit 钩子自动回收令牌文件（SIGKILL 之外不留残留凭据）', () => {
  const probe = join(WORK, 'exit-probe.mjs')
  writeFileSync(probe, `
import { ensureAuthFile } from '${join(process.cwd(), 'lib', 'auth-file.js').replaceAll('\\', '/')}'
process.stdout.write(ensureAuthFile('${FAKE_TOKEN}'))
`)
  const r = spawnSync(process.execPath, [probe], { encoding: 'utf8' })
  assert.equal(r.status, 0, `探针进程应 exit 0：${r.stderr}`)
  const file = String(r.stdout).trim()
  assert.ok(file, '探针应输出令牌文件路径')
  assert.ok(!existsSync(file), `退出时应删除令牌文件：${file}`)
  assert.ok(!existsSync(dirname(file)), `退出时应删除令牌目录：${dirname(file)}`)
})

test('启动清扫：只清 24h 以上且所属进程已死的残留，在用文件与新近目录不误删', () => {
  const stamp = `${process.pid}-${Date.now()}`
  const deadPid = (() => {
    // 一个确定已退出的进程 pid（spawnSync 返回后即终止）
    const r = spawnSync(process.execPath, ['-e', ''])
    assert.equal(r.status, 0)
    return r.pid
  })()

  const deadDir = mkdirSync(join(tmpdir(), `grape-dsh-tok-${deadPid}-stale${stamp}`), { recursive: true })
  const liveDir = mkdirSync(join(tmpdir(), `grape-dsh-tok-${process.pid}-live${stamp}`), { recursive: true })
  const freshDir = mkdirSync(join(tmpdir(), `grape-dsh-tok-${deadPid}-fresh${stamp}`), { recursive: true })
  const past = new Date(Date.now() - 25 * 60 * 60 * 1000)
  utimesSync(deadDir, past, past)
  utimesSync(liveDir, past, past)   // 在用文件即便超过 24h 也不得被删

  try {
    sweepStaleAuthDirs()
    assert.ok(!existsSync(deadDir), '24h+ 且进程已死的残留目录应被清扫')
    assert.ok(existsSync(liveDir), '在用（同 pid 活进程）目录不得被清扫误删')
    assert.ok(existsSync(freshDir), '新近目录不得被删除')
  } finally {
    rmSync(deadDir, { recursive: true, force: true })
    rmSync(liveDir, { recursive: true, force: true })
    rmSync(freshDir, { recursive: true, force: true })
  }
})

test('publishAuthFileEnv：无路径时发布；已有外部路径（引擎下发）不覆盖；自己的旧路径失效即刷新', () => {
  const ours = ensureAuthFile(FAKE_TOKEN)

  // ① 宿主还没有 → 发布自己的文件路径
  const empty = {}
  assert.equal(publishAuthFileEnv(ours, empty), true)
  assert.equal(empty.GRAPE_AUTH_FILE, ours)

  // ② 宿主已有引擎下发路径 → 不覆盖（任务身份优先）
  const engine = { GRAPE_AUTH_FILE: '/engine/owned/session.tok' }
  assert.equal(publishAuthFileEnv(ours, engine), false)
  assert.equal(engine.GRAPE_AUTH_FILE, '/engine/owned/session.tok')

  // ③ 宿主残留的「自己上次发布、如今已不存在」的路径 → 刷新
  const stale = { GRAPE_AUTH_FILE: '/tmp/grape-dsh-tok-999999-abcdef/token' }
  assert.equal(publishAuthFileEnv(ours, stale), true)
  assert.equal(stale.GRAPE_AUTH_FILE, ours)

  // ④ 绝不发布令牌值（只发布路径）
  assert.deepEqual(leakKeys(empty), [], '发布面不得含令牌值')
})

test('buildAuthChildEnv：入参已有外部 GRAPE_AUTH_FILE（引擎下发）时保留，不被插件路径覆盖', () => {
  const env = buildAuthChildEnv(
    { PATH: '/usr/bin', GRAPE_AUTH_FILE: '/engine/owned/session.tok', GRAPE_API_TOKEN: FAKE_TOKEN },
    '/tmp/x/plugin-token',
  )
  assert.equal(env.GRAPE_AUTH_FILE, '/engine/owned/session.tok', '外部任务身份路径必须保留')
  assert.equal(env.GRAPE_API_TOKEN, undefined, '值通道仍然剔除')
  assert.equal(env.PATH, '/usr/bin')
})

test('组合①：引擎下发 GRAPE_AUTH_FILE + 插件 tool 调用 → 任务身份不被换成 config token', async () => {
  const engineDir = mkdtempSync(join(tmpdir(), 'grape-dsh-engine-auth-'))
  const engineFile = join(engineDir, 'session.tok')
  const engineToken = 'grape_fake_qa_engine_task_token'
  writeFileSync(engineFile, engineToken, { mode: 0o600 })

  const prev = process.env.GRAPE_AUTH_FILE
  process.env.GRAPE_AUTH_FILE = engineFile
  try {
    const out = await execGrape(makeConfig(FAKE_TOKEN), ['issues', 'list', '--json-out'])
    assert.equal(out.authEnv, engineFile, '子进程必须沿用引擎下发路径')
    assert.equal(out.authFile?.content, engineToken, '文件内容应是任务级 token，不是插件 config token')
  } finally {
    if (prev === undefined) delete process.env.GRAPE_AUTH_FILE
    else process.env.GRAPE_AUTH_FILE = prev
    rmSync(engineDir, { recursive: true, force: true })
  }
})

test('组合②：挂载期由 session token 派生的路径，插件 tool 调用后不得覆盖', async () => {
  disposeAuthFiles()
  const prev = process.env.GRAPE_AUTH_FILE
  const prevSession = process.env.GRAPE_SESSION_TOKEN
  delete process.env.GRAPE_AUTH_FILE
  // 宿主 session token 必须与派生文件的令牌一致（否则按轮换语义重建，正是另一条用例）
  process.env.GRAPE_SESSION_TOKEN = FAKE_SESSION_TOKEN
  try {
    const sessionPath = ensureAuthFile(FAKE_SESSION_TOKEN, 'shell', 'session')
    publishAuthFileEnv(sessionPath)                 // 模拟挂载期发布
    assert.equal(process.env.GRAPE_AUTH_FILE, sessionPath)

    const out = await execGrape(makeConfig(FAKE_TOKEN), ['ok'])
    assert.equal(out.authEnv, sessionPath, 'tool 调用不得把 session 派生路径换成 config token 文件')
    assert.equal(out.authFile?.content, FAKE_SESSION_TOKEN, '子进程读到的仍是 session token')
    assert.equal(process.env.GRAPE_AUTH_FILE, sessionPath, '进程 env 也不得被覆盖')
  } finally {
    if (prev === undefined) delete process.env.GRAPE_AUTH_FILE
    else process.env.GRAPE_AUTH_FILE = prev
    if (prevSession === undefined) delete process.env.GRAPE_SESSION_TOKEN
    else process.env.GRAPE_SESSION_TOKEN = prevSession
    disposeAuthFiles()
  }
})

// ───────────── 挂载期发布后的同一通道一致性（缓存项须记来源+令牌，不能短路）─────────────

/**
 * 挂载期 `apply()` 必调 `publishShellAuthFile`，所以运行期进程 env 里**总**有
 * `GRAPE_AUTH_FILE`。若解析函数见到自有路径就直接 return，缓存就成了「一次性快照」：
 * 配置热改不生效、外部误删不自愈（README Lifecycle / Spec AC）。下面三条用例把
 * 「挂载发布 → 后续调用」的组合钉住。
 *
 * 宿主 env 清干净（去掉引擎路径与 session token）后再跑，避免用例间串味。
 */
async function withCleanAuthEnv(fn) {
  disposeAuthFiles()
  const prev = { auth: process.env.GRAPE_AUTH_FILE, session: process.env.GRAPE_SESSION_TOKEN }
  delete process.env.GRAPE_AUTH_FILE
  delete process.env.GRAPE_SESSION_TOKEN
  try {
    await fn()
  } finally {
    if (prev.auth === undefined) delete process.env.GRAPE_AUTH_FILE
    else process.env.GRAPE_AUTH_FILE = prev.auth
    if (prev.session === undefined) delete process.env.GRAPE_SESSION_TOKEN
    else process.env.GRAPE_SESSION_TOKEN = prev.session
    disposeAuthFiles()
  }
}

test('挂载后热改：挂载期发布 config token A，热改为 B 后 tool 调用必须返回 B 文件', async () => {
  await withCleanAuthEnv(async () => {
    const A = 'grape_fake_mount_rotate_A'
    const B = 'grape_fake_mount_rotate_B'
    const mounted = publishShellAuthFile({ configToken: A })
    assert.equal(process.env.GRAPE_AUTH_FILE, mounted, '前置：挂载期把 A 的路径发布进进程 env')
    assert.equal(readFileSync(mounted, 'utf8'), A)

    const out = await execGrape(makeConfig(B), ['ok'])
    assert.equal(out.authFile?.content, B, '热改后子进程必须读到新令牌（不得被挂载期路径短路）')
    assert.notEqual(out.authEnv, mounted, '热改后不得继续返回旧文件路径')
    assert.ok(existsSync(out.authEnv), '新路径必须指向真实文件')
    assert.equal(process.env.GRAPE_AUTH_FILE, out.authEnv, '进程 env 应刷新到新路径')
    assert.ok(!existsSync(mounted), '旧令牌文件应随重建清理')
  })
})

test('挂载后外部误删：自有路径失效时 execGrape 与 shellEnv 贡献者都要重写（自愈）', async () => {
  await withCleanAuthEnv(async () => {
    const token = 'grape_fake_mount_selfheal'
    const mounted = publishShellAuthFile({ configToken: token })
    rmSync(dirname(mounted), { recursive: true, force: true })
    assert.ok(!existsSync(mounted), '前置：挂载期文件已被外部删除')

    const out = await execGrape(makeConfig(token), ['ok'])
    assert.ok(existsSync(out.authEnv), `tool 调用应重写令牌文件，实际返回 ${out.authEnv}`)
    assert.equal(out.authFile?.content, token)
    assert.notEqual(out.authEnv, mounted, '不得继续返回已删除的旧路径')

    // shellEnv 贡献者同规则：每次 resolve 重新校验存在性，不返回失效路径
    rmSync(dirname(out.authEnv), { recursive: true, force: true })
    assert.equal(existsSync(process.env.GRAPE_AUTH_FILE), false, '前置：published 路径再次被删')
    const resolved = createShellAuthContributor({ getConfigToken: () => token }).resolve()
    const shellPath = resolved.GRAPE_AUTH_FILE
    assert.ok(shellPath && existsSync(shellPath), `贡献者应给出可读路径，实际 ${shellPath}`)
    assert.equal(readFileSync(shellPath, 'utf8'), token)
  })
})

test('session 身份轮换：session 派生路径随新 session token 重建，不回退到 config token', async () => {
  await withCleanAuthEnv(async () => {
    const S1 = 'grape_fake_session_rotate_1'
    const S2 = 'grape_fake_session_rotate_2'
    const cfg = 'grape_fake_config_fallback'
    process.env.GRAPE_SESSION_TOKEN = S1
    const mounted = publishShellAuthFile({ configToken: cfg })
    assert.equal(readFileSync(mounted, 'utf8'), S1, '前置：挂载期用的是 session token')

    process.env.GRAPE_SESSION_TOKEN = S2
    const shellPath = resolveShellAuthFile({ configToken: cfg })
    assert.equal(readFileSync(shellPath, 'utf8'), S2, 'session 轮换后 shell 侧必须重建为新身份')
    const cliPath = resolveCliAuthFile({ configToken: cfg })
    assert.equal(readFileSync(cliPath, 'utf8'), S2, 'tool 调用同样不得退回 config token（任务身份优先）')
  })
})

test('引擎下发外部路径：不校验存在性也不覆盖（任务身份不由插件判定）', () => {
  const env = { GRAPE_AUTH_FILE: '/engine/owned/not-yet-mounted.tok' }
  assert.equal(
    resolveCliAuthFile({ env, configToken: FAKE_TOKEN }),
    '/engine/owned/not-yet-mounted.tok',
    'missing 外部路径也不得被插件改写',
  )
  assert.equal(
    resolveShellAuthFile({ env, configToken: FAKE_TOKEN }),
    '/engine/owned/not-yet-mounted.tok',
    'missing 外部路径也不得被插件改写',
  )
})

test('收尾清理', () => {
  disposeAuthFiles()
  rmSync(WORK, { recursive: true, force: true })
})