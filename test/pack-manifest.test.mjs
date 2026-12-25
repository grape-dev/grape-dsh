/**
 * npm 产物面自检（Issue #61）。
 *
 * 把 `package.json` 的 `files[]` 声明面与 `npm pack --dry-run --json` 实际归档条目做集合比对：
 * - 断言① 防夹带：归档条目 ⊆ files[] 允许面（npm glob 语义展开 + 强制连带项豁免）；
 * - 断言② 防漏带：lib 下的 .js 与 lib/types 下的 .d.ts 在场；`lib/` 不在场时 skip（不硬红）；
 * - 断言③ 必带件：`package.json` / `README.md` / `LICENSE` 在场。
 *
 * 只读：取归档清单用 `--dry-run --ignore-scripts`，不落盘、不发布；不改 package.json / 构建脚本。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

function readPackage() {
  return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
}

/** 把 npm files[] 的 glob 转成正则（`**` 跨目录、`*` 单段、`?` 单字符）。 */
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

/** 收集 exports 里所有字符串入口（去掉 `./` 前缀）。 */
function collectExportEntries(value, out = []) {
  if (typeof value === 'string') {
    out.push(value.replace(/^\.\//, ''))
  } else if (Array.isArray(value)) {
    for (const item of value) collectExportEntries(item, out)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectExportEntries(item, out)
  }
  return out
}

/** npm 强制连带项：package.json、根级 README 与 LICENSE/LICENCE 变体、main/types/bin/exports 入口。 */
function forcedMatchers(pkg) {
  const exact = new Set(['package.json'])
  if (typeof pkg.main === 'string') exact.add(pkg.main.replace(/^\.\//, ''))
  if (typeof pkg.types === 'string') exact.add(pkg.types.replace(/^\.\//, ''))
  for (const entry of collectExportEntries(pkg.exports)) exact.add(entry)
  if (pkg.bin && typeof pkg.bin === 'object') {
    for (const entry of Object.values(pkg.bin)) exact.add(String(entry).replace(/^\.\//, ''))
  } else if (typeof pkg.bin === 'string') {
    exact.add(pkg.bin.replace(/^\.\//, ''))
  }
  return {
    exact,
    root: [/^readme(\.[^/]*)?$/i, /^licen[cs]e(\.[^/]*)?$/i],
  }
}

function isAllowed(path, packageGlobs, forced) {
  if (forced.exact.has(path)) return true
  if (!path.includes('/') && forced.root.some((re) => re.test(path))) return true
  return packageGlobs.some((re) => re.test(path))
}

let cached
/** 获取 npm pack 归档条目；失败时把 stdout/stderr 一并抛出，便于定位。 */
function packEntries() {
  if (cached) return cached
  const result = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: repoRoot, encoding: 'utf8', shell: process.platform === 'win32' },
  )
  assert.equal(
    result.status,
    0,
    `npm pack --dry-run 应 exit 0（实际 ${result.status}）\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  )
  const parsed = JSON.parse(result.stdout)
  cached = (parsed?.[0]?.files || []).map((file) => String(file.path))
  return cached
}

test('断言① 防夹带：npm pack 归档条目 ⊆ package.json files[] 允许面', () => {
  const pkg = readPackage()
  const archive = packEntries()
  assert.ok(archive.length > 0, 'npm pack 归档应至少包含 package.json')

  const packageGlobs = (pkg.files || []).map(globToRegExp)
  const forced = forcedMatchers(pkg)
  const extra = archive.filter((path) => !isAllowed(path, packageGlobs, forced))

  assert.deepEqual(
    extra,
    [],
    `归档存在 files[] 之外的夹带条目（${extra.length} 条）：\n${extra.join('\n')}`,
  )
})

test('断言② 防漏带：lib/**/*.js 与 lib/types/**/*.d.ts 在归档中（lib/ 缺失时 skip）', (t) => {
  if (!existsSync(join(repoRoot, 'lib'))) {
    t.skip('lib/ 未构建，跳过产物断言（不硬红）')
    return
  }

  const archive = packEntries()
  const patterns = ['lib/**/*.js', 'lib/types/**/*.d.ts']
  const missing = patterns.filter((pattern) => {
    const re = globToRegExp(pattern)
    return !archive.some((path) => re.test(path))
  })

  assert.deepEqual(
    missing,
    [],
    `归档缺少构建产物模式（${missing.length} 条）：\n${missing.join('\n')}`,
  )
})

test('断言③ 必带件：package.json / README.md / LICENSE / CHANGELOG.md 在归档中', () => {
  const archive = new Set(packEntries())
  const required = ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']
  const missing = required.filter((path) => !archive.has(path))

  assert.deepEqual(missing, [], `归档缺少必带件（${missing.length} 条）：\n${missing.join('\n')}`)
})

test('断言④ 令牌文件制产物随包：lib/auth-file.js 与 lib/types/auth-file.d.ts 在归档中（lib/ 缺失时 skip）', (t) => {
  if (!existsSync(join(repoRoot, 'lib'))) {
    t.skip('lib/ 未构建，跳过产物断言（不硬红）')
    return
  }

  const archive = new Set(packEntries())
  const required = ['lib/auth-file.js', 'lib/types/auth-file.d.ts']
  const missing = required.filter((path) => !archive.has(path))

  assert.deepEqual(
    missing,
    [],
    `PR #79 令牌文件制能力面未随包交付（缺 ${missing.length} 条）：\n${missing.join('\n')}`,
  )
})