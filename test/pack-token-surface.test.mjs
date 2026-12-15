/**
 * Issue #70 产物面自检：令牌文件不得进 npm 归档，也不得进版本库（忽略规则 ↔ 发布白名单双向）。
 *
 * 三向断言：
 *   ① `package.json` 的 `files[]` 白名单展开后**放不进来**任何运行时落盘物（令牌文件、
 *      takeover 脚本、tgz、打包临时目录）—— 防「白名单被放宽成整仓打包」；
 *   ② `npm pack --dry-run` 的**真实归档清单**里没有这些条目（真跑 npm，不靠猜）；
 *   ③ `.gitignore` 对每个仓内落盘物都有规则（`git check-ignore --no-index`，路径不必存在）；
 *   ④ 令牌文件实际落在 `os.tmpdir()`（仓库之外），所以它连「进不进归档」的资格都没有。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { AUTH_DIR_PREFIX, AUTH_FILE_NAME, disposeAuthFiles, ensureAuthFile } from '../lib/auth-file.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

/** 运行时落盘物（插件会写到工作区/仓库根的东西）：都不得进仓、不得进包 */
const RUNTIME_ARTIFACTS = [
  '.grape-takeover-token',
  '.grape-takeover-env.sh',
  '.grape-takeover-env.ps1',
  '.grape-takeover-report.sh',
  '.grape-takeover-request-finish.ps1',
  '.grape-takeover-skills/skill/SKILL.md',
  `${AUTH_DIR_PREFIX}12345-abcdef/${AUTH_FILE_NAME}`,
  'dist/grape-dev-grape-dsh-0.6.0.tgz',
  '_pkg_1700000000/lib/index.js',
  '_pkg_stage/x/lib/index.js',
  '_unpack_check/lib/index.js',
  '.tmp/run.json',
]

/** npm `files[]` 的 glob → 正则（`**` 跨目录、`*` 单段、`?` 单字符；与 npm 语义一致） */
function globToRegExp(pattern) {
  const glob = String(pattern).replaceAll('\\', '/')
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
    } else if (ch === '?') {
      source += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      source += `\\${ch}`
    } else {
      source += ch
    }
  }
  return new RegExp(`^${source}$`)
}

function readPackage() {
  return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
}

test('① files[] 白名单展开后放不进任何运行时落盘物（且没有被放宽成整仓打包）', () => {
  const files = readPackage().files || []
  assert.ok(files.length > 0, 'files[] 不应为空（空 = 打包全部）')

  for (const pattern of files) {
    for (const loose of ['*', '**', '**/*', '.', './', '']) {
      assert.notEqual(String(pattern), loose, `files[] 不得放宽成整仓：${pattern}`)
    }
  }

  const matchers = files.map(globToRegExp)
  for (const artifact of RUNTIME_ARTIFACTS) {
    const hit = matchers.find((re) => re.test(artifact))
    assert.equal(hit, undefined, `运行时落盘物不得被 files[] 放行：${artifact}（命中 ${hit ?? '无'}）`)
  }
})

test('② npm pack --dry-run 真实归档清单里没有令牌文件 / takeover 落盘物', () => {
  const result = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: repoRoot, encoding: 'utf8', shell: process.platform === 'win32' },
  )
  assert.equal(result.status, 0, `npm pack --dry-run 应 exit 0：${result.stdout}${result.stderr}`)

  const entries = (JSON.parse(result.stdout)?.[0]?.files || []).map((f) => String(f.path || ''))
  assert.ok(entries.length > 0, '归档清单不应为空')

  const offending = entries.filter((path) => {
    const p = path.replaceAll('\\', '/')
    if (p.startsWith('.grape-takeover-')) return true
    if (p.includes(AUTH_DIR_PREFIX)) return true
    if (p.endsWith('.tgz')) return true
    if (p.startsWith('_pkg_') || p.startsWith('_unpack_check/')) return true
    if (p.startsWith('.tmp/')) return true
    if (/(^|\/)\.env($|\.)/.test(p)) return true
    return false
  })
  assert.deepEqual(offending, [], `归档里不得出现令牌/落盘物：${JSON.stringify(offending)}`)
})

test('③ .gitignore 覆盖每个仓内落盘物（git check-ignore 机检，双向的「忽略」半边）', () => {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' })
  if (probe.status !== 0) {
    assert.ok(true, 'git 不可用：跳过（npm 侧断言已覆盖发布面）')
    return
  }
  const missing = []
  for (const artifact of RUNTIME_ARTIFACTS) {
    const r = spawnSync('git', ['check-ignore', '-q', '--no-index', artifact], { cwd: repoRoot })
    if (r.status !== 0) missing.push(artifact)
  }
  assert.deepEqual(missing, [], `.gitignore 未覆盖这些落盘物：${JSON.stringify(missing)}`)
})

test('④ 令牌文件落在 os.tmpdir()（仓库之外），连进归档的资格都没有', () => {
  const file = ensureAuthFile('grape_fake_pack_probe_token')
  try {
    assert.ok(existsSync(file))
    assert.equal(relative(repoRoot, file).startsWith('..'), true, `令牌文件应在仓库之外：${file}`)
    assert.ok(String(file).includes(AUTH_DIR_PREFIX), '令牌文件应落在隔离目录里')
    assert.equal(isAbsolute(file), true)
    // 仓库根目录下不得出现任何令牌文件（本单不再往工作区写临时令牌）
    assert.equal(existsSync(join(repoRoot, '.grape-auth')), false)
    assert.equal(existsSync(join(repoRoot, AUTH_FILE_NAME)), false)
  } finally {
    disposeAuthFiles()
  }
})