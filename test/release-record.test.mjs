/**
 * 版本一致性与 RELEASE-RECORD 登记自检（Issue #66）。
 *
 * seam：仓库根的三个对外契约文本面（`package.json` / `package-lock.json` / `docs/RELEASE-RECORD.md`），
 * 只读文件断言，不依赖构建产物与实现细节（npm 分发契约 = 版本号语义，属对外契约面）。
 *
 * 守护四件事：
 * 1. `package.json.version` = 本次发布目标版本（预发布号形如 `X.Y.Z-next.N`）；
 * 2. `package-lock.json` 的 `version` / `packages[""].version` 与 `package.json` 逐字一致（bump 漏改 lock = 红）；
 * 3. `docs/RELEASE-RECORD.md` 已登记该版本行，且行内含 commit / 发布原因 / `dist-tag`；
 * 4. 台账守恒：历史行不丢（含 `0.5.7` 的 npm registry 行与既有摘要），预发布号不得声称占用 `latest`。
 *
 * 失败即「版本不一致或台账缺行」——修到一致才绿。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

function gitPackageVersion(rev) {
  const r = spawnSync('git', ['show', `${rev}:package.json`], { cwd: repoRoot, encoding: 'utf8' })
  assert.equal(r.status, 0, `git show ${rev}:package.json 应可读：${r.stderr || ''}`)
  return JSON.parse(r.stdout).version
}

function assertBumpCommitChangesVersion(commitCell, expectedVersion) {
  const sha = String(commitCell).match(/`?([0-9a-f]{7,40})`?/)?.[1]
  assert.ok(sha, `commit 列应含可解析的 sha：${commitCell}`)
  assert.equal(
    gitPackageVersion(sha),
    expectedVersion,
    `台账 commit ${sha} 必须是把 package.json version 推进到 ${expectedVersion} 的 bump 提交`,
  )
  const parent = spawnSync('git', ['rev-parse', `${sha}^`], { cwd: repoRoot, encoding: 'utf8' })
  assert.equal(parent.status, 0, `git rev-parse ${sha}^ 应可读：${parent.stderr || ''}`)
  assert.notEqual(
    gitPackageVersion(`${sha}^`),
    expectedVersion,
    `台账 commit ${sha} 须为本次 bump 提交（其父提交版本不得已是 ${expectedVersion}）`,
  )
}

/** 本单发布目标版本（Issue #89：next 预发通道 0.7.1-next.0，承载 #88 renderDashboard 渲染修复）。随每次发版同步更新此常量。 */
const RELEASE_TARGET = '0.7.1-next.0'
/** 本次发布应落的 dist-tag（稳定号走 latest，预发号走 next） */
const RELEASE_TAG = 'next'
/**
 * 本单台账行所处的发布语境：
 * - `dry-run`：演练行，须标注演练且未真实发布（Issue #67 语境）；
 * - `published`：已真实发包的行（sre 回读三证后补记）；
 * - `pending`：尚未发包的行，须标注待发布、且不得声称已发布。
 * Issue #89 = `pending`：coding 只做 bump 与 next 预发登记，发包与三证回填由 sre 发布链承接。
 */
const RELEASE_STATE = 'pending'
/** 台账中已真实发布的对照行（#68，npm next 通道），用于验证「真实发布」语境断言分支。 */
const PUBLISHED_REFERENCE = '0.6.0-next.1'
/** 预发布期间必须保持不动的 stable 通道版本 */
const STABLE_LATEST = '0.5.7'
/** 本轮 next 预发期间 `latest` 当前所处版本（0.7.0；预发推进不得占用 stable 通道） */
const STABLE_LATEST_NOW = '0.7.0'
/** 台账中 0.5.7 npm registry 行的摘要（历史行守恒锚点） */
const STABLE_LATEST_SHA256 = '0b92336fc3b121d6d14183e561a0495397d1854ca951626a6867aeed6bdc4dcc'
/** 全表数据行数基线（本次只许增，不许减）：历史基数 36 + 本次新增 1（0.7.1-next.0 待发布行）= 37 */
const LEDGER_ROW_BASELINE = 37
/** `记录表`（真值行）历史行数：版本推进不得删改既有真值行（当前 25 行，pending 登记不新增真值行） */
const LEDGER_TRUTH_ROWS_BASELINE = 25
/** `next 预发通道条目` 节行数：历史 5 行保留 + 本次新增 0.7.1-next.0 = 6（稳定号不入本节） */
const NEXT_CHANNEL_ROWS_EXPECTED = 6
/** `next 预发通道条目` 节历史版本顺序（只增不删；稳定号不入本节） */
const NEXT_CHANNEL_VERSIONS = ['0.6.0-next.0', '0.6.0-next.1', '0.6.0-next.2', '0.6.1-next.1', '0.6.1-next.2', '0.7.1-next.0']

function readText(relPath) {
  return readFileSync(join(repoRoot, relPath), 'utf8')
}

function readJson(relPath) {
  return JSON.parse(readText(relPath))
}

/** 抽出 markdown 表格的数据行（去掉表头与分隔行），按列裁剪后返回二维数组 */
function tableRows(markdown) {
  return markdown
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'))
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim()),
    )
    .filter((cells) => cells.length >= 3)
    .filter((cells) => !cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === ''))
}

/** 取「版本列（第 2 列）」等于给定版本的数据行 */
function rowsForVersion(markdown, version) {
  return tableRows(markdown).filter((cells) => cells[1] === version)
}

/**
 * 断言台账行与其「发布语境」自洽（语境由调用方参数化，避免通用台账测试把措辞硬编码）：
 * - `dry-run` 演练行：须显式标注演练措辞，且标注未真实发布；
 * - `published` 真实发布行：须显式标注发布完成语义，且不得标成 dry-run；
 * - `pending` 待发布行（coding 阶段版本推进）：须显式标注待发布，且不得声称已发布。
 *
 * 修复 QA Defect 1：原实现把演练措辞无条件并入按 `RELEASE_TARGET` 复用的通用台账测试，
 * 下一次真实发版推进会误判真实发布行为红；此处按语境分路径，各语境互不误套。
 * Issue #72 追加 `pending` 语境：coding 只登记、发包归 sre，待发布行不得写成「已发布」。
 */
function assertReleaseVerdict(line, version, state) {
  if (state === 'dry-run') {
    assert.match(line, /dry-run|DRY-RUN|演练/, `${version}: 演练条目须显式标注 dry-run/演练`)
    assert.match(
      line,
      /未真实发布|未真实发包|不真实发布|未发布/,
      `${version}: 演练条目须显式标注未真实发布，避免台账失真`,
    )
    return
  }

  if (state === 'pending') {
    assert.match(line, /待发布|未发布|未真实发包/, `${version}: 待发布条目须显式标注待发布/未发布`)
    assert.doesNotMatch(
      line,
      /已发布|npm 发布|发布完成|已上线/,
      `${version}: 尚未发包的条目不得声称已完成发布`,
    )
    return
  }

  assert.match(
    line,
    /已发布|npm 发布|发布完成|已上线/,
    `${version}: 真实发布条目须显式标注发布完成（已发布 / npm 发布）`,
  )
  assert.doesNotMatch(line, /dry-run|DRY-RUN/, `${version}: 真实发布条目不得标注为 dry-run 演练`)
}

test('发布目标版本与 dist-tag 自洽（稳定号走 latest，预发号走 next）', () => {
  if (RELEASE_TAG === 'next') {
    assert.match(RELEASE_TARGET, /^\d+\.\d+\.\d+-next\.\d+$/, '预发布目标应为 X.Y.Z-next.N 形态')
    assert.match(RELEASE_TARGET, /-next\.\d+$/, 'next 通道目标必须带 -next.N 预发后缀')
    // 预发通道只约束版本形态与 dist-tag，发布语境由 RELEASE_STATE 分支决定（next+published 为合法路径）
  } else {
    assert.equal(RELEASE_TAG, 'latest', '非预发目标只能落 latest 通道')
    assert.match(RELEASE_TARGET, /^\d+\.\d+\.\d+$/, `稳定目标应为 X.Y.Z 形态：${RELEASE_TARGET}`)
  }
})

test('package.json.version = 发布目标版本', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.version, RELEASE_TARGET, `package.json.version 应为 ${RELEASE_TARGET}`)
})

test('package-lock.json 版本与 package.json 一致（bump 不漏改 lock）', () => {
  const pkg = readJson('package.json')
  const lock = readJson('package-lock.json')

  assert.equal(lock.version, pkg.version, 'package-lock.json.version 应与 package.json.version 一致')
  assert.equal(
    lock.packages?.['']?.version,
    pkg.version,
    'package-lock.json.packages[""].version 应与 package.json.version 一致',
  )
  assert.equal(lock.name, pkg.name, 'package-lock.json.name 应与 package.json.name 一致')
})

test('RELEASE-RECORD 已登记发布目标版本行：版本 / commit / 发布原因 / dist-tag 齐全', () => {
  const record = readText('docs/RELEASE-RECORD.md')
  const rows = rowsForVersion(record, RELEASE_TARGET)

  assert.ok(rows.length >= 1, `docs/RELEASE-RECORD.md 应登记 ${RELEASE_TARGET} 行（当前 0 行）`)

  const row = rows[0]
  assert.ok(row.length >= 6, `${RELEASE_TARGET} 行应有 ≥6 列（日期/版本/commit/发布原因/dist-tag/状态），实得 ${row.length} 列`)
  assert.match(row[0], /^\d{4}-\d{2}-\d{2}$/, '第 1 列应为日期')
  assert.match(row[2], /`?[0-9a-f]{7,40}`?/, '第 3 列应为 commit（短 hash）')
  assertBumpCommitChangesVersion(row[2], RELEASE_TARGET)
  assert.match(row[2], /57b640a6/, `${RELEASE_TARGET} 行应同时保留 dev-zrr 基线 sha 记录`)
  assert.ok((row[3] || '').length >= 10, '第 4 列应为发布原因（非占位）')
  assert.ok(
    row.slice(4).some((cell) => cell.includes(RELEASE_TAG)),
    `该行应在 dist-tag 列标注 ${RELEASE_TAG}`,
  )

  const line = row.join(' | ')
  assertReleaseVerdict(line, RELEASE_TARGET, RELEASE_STATE)
})

test('台账语境判定：dry-run / 真实发布 / 待发布三条路径各自自洽（回归 QA Defect 1）', () => {
  const record = readText('docs/RELEASE-RECORD.md')

  const publishedRows = rowsForVersion(record, PUBLISHED_REFERENCE)
  assert.ok(publishedRows.length >= 1, `台账应保留 ${PUBLISHED_REFERENCE} 真实发布行`)
  const publishedRow = publishedRows.find((cells) => cells.some((cell) => /已发布|npm 发布/.test(cell)))
  assert.ok(publishedRow, `${PUBLISHED_REFERENCE} 真实发布行须可定位（含「已发布 / npm 发布」标注）`)
  const publishedLine = publishedRow.join(' | ')
  assertReleaseVerdict(publishedLine, PUBLISHED_REFERENCE, 'published')

  // 本单目标行按 RELEASE_STATE 参数化（Issue #89 = pending），不再把任一语境硬编码到 `RELEASE_TARGET` 分支。
  const targetRows = rowsForVersion(record, RELEASE_TARGET)
  assert.ok(targetRows.length >= 1, `台账应登记 ${RELEASE_TARGET} 行`)
  const targetLine = targetRows[0].join(' | ')
  assertReleaseVerdict(targetLine, RELEASE_TARGET, RELEASE_STATE)

  // 三条语境在真实台账行上都被实际执行：真实发布行误套 dry-run / 待发布语境、待发布行误套真实发布
  // 语境（QA Defect 1 的误判形态）都必须变红——不因本单 RELEASE_STATE 取值失去任一分支的覆盖
  // （本单目标行按 pending 分支断言，published 分支另以历史真值行与合成行取证）。
  const pendingSampleLine = [
    '2026-12-15',
    RELEASE_TARGET,
    '`b6cbcd6`（合成行：仅覆盖 pending 语境判定）',
    '尚未发包的样例条目，用于验证待发布语境分支',
    RELEASE_TAG,
    '**待发布**',
  ].join(' | ')
  assert.throws(
    () => assertReleaseVerdict(publishedLine, '真实发布行', 'dry-run'),
    /演练条目须显式标注/,
    '真实发布行误用 dry-run 语境判定须失败（QA Defect 1 回归面）',
  )
  assert.throws(
    () => assertReleaseVerdict(publishedLine, '真实发布行', 'pending'),
    /待发布条目须显式标注/,
    '真实发布行误用待发布语境判定须失败（防把已发包行降级成待发布）',
  )
  assert.throws(
    () => assertReleaseVerdict(pendingSampleLine, RELEASE_TARGET, 'published'),
    /真实发布条目须显式标注发布完成/,
    '待发布行误用真实发布语境判定须失败（防未发包就声称已发布）',
  )
})

test('台账守恒：历史行不丢，预发布号不得占用 latest', () => {
  const record = readText('docs/RELEASE-RECORD.md')
  const rows = tableRows(record)

  assert.ok(
    rows.length >= LEDGER_ROW_BASELINE,
    `记录表数据行数应 ≥ 历史基线 ${LEDGER_ROW_BASELINE}（防 rebase/解冲突丢行），实得 ${rows.length}`,
  )

  const stableRows = rowsForVersion(record, STABLE_LATEST)
  assert.ok(stableRows.length >= 2, `0.5.7 的历史行应保留（出包 + npm 发布），实得 ${stableRows.length}`)
  assert.ok(
    stableRows.some((cells) => cells.some((cell) => cell.includes(STABLE_LATEST_SHA256))),
    '0.5.7 的 npm registry 行（含其 sha256）必须保留，供部署侧复算对账',
  )

  for (const cells of rows) {
    if (!cells[1] || !/-\w+\.\d+$/.test(cells[1])) continue // 只看预发布号
    const line = cells.join(' | ')
    assert.ok(
      !/\blatest\b(?!\s*(?:不|维持|保持|不动))/.test(line) || /(不|维持|保持|不动)/.test(line),
      `预发布号 ${cells[1]} 的行不得声称占用 latest：${line}`,
    )
  }
})

/** 取 markdown 中某个标题到下一个标题（不含）之间的片段；缺标题即红，避免「段被删了还绿」。 */
function sectionText(markdown, startHeading, endHeading) {
  const start = markdown.indexOf(startHeading)
  assert.ok(start >= 0, `台账应包含段「${startHeading}」`)
  const end = endHeading ? markdown.indexOf(endHeading, start + startHeading.length) : -1
  return markdown.slice(start, end >= 0 ? end : markdown.length)
}

test('计数基数自检：next 通道条目节保持历史 6 行，记录表真值行不减', () => {
  const record = readText('docs/RELEASE-RECORD.md')

  const nextRows = tableRows(sectionText(record, '### next 预发通道条目', '### 开发分支待发布条目')).filter(
    (cells) => /^\d{4}-\d{2}-\d{2}$/.test(cells[0]),
  )
  assert.equal(
    nextRows.length,
    NEXT_CHANNEL_ROWS_EXPECTED,
    `next 通道条目节数据行数应为 ${NEXT_CHANNEL_ROWS_EXPECTED}（历史 5 行 + 本次 0.7.1-next.0），实得 ${nextRows.length}`,
  )
  const versions = nextRows.map((cells) => cells[1])
  assert.deepEqual(
    versions,
    NEXT_CHANNEL_VERSIONS,
    'next 通道条目节须按版本顺序保留历史行（丢行 = rebase/解冲突事故；稳定号不入本节）',
  )
  if (RELEASE_TAG === 'next') {
    assert.equal(versions.at(-1), RELEASE_TARGET, '预发推进时本节末行应为发布目标版本')
  } else {
    assert.ok(!versions.includes(RELEASE_TARGET), `稳定号 ${RELEASE_TARGET} 不应登记到 next 预发通道节`)
  }

  const truthRows = tableRows(sectionText(record, '## 记录表', '### next 预发通道条目')).filter((cells) =>
    /^\d{4}-\d{2}-\d{2}$/.test(cells[0]),
  )
  assert.ok(
    truthRows.length >= LEDGER_TRUTH_ROWS_BASELINE,
    `记录表真值行应 ≥ 历史基线 ${LEDGER_TRUTH_ROWS_BASELINE}（版本推进不得改删既有真值行），实得 ${truthRows.length}`,
  )
})

test('next 通道段落指针：预发推进写目标版本，稳定号收敛写 latest 未推进口径', () => {
  const record = readText('docs/RELEASE-RECORD.md')
  const header = sectionText(record, '**next 预发通道（`dev-zrr`）**', '**当前源码版本')

  assert.ok(
    header.includes(RELEASE_TARGET),
    `next 预发通道段落应提及发布目标 ${RELEASE_TARGET}（当前段落未提及）`,
  )
  if (RELEASE_TAG === 'next') {
    assert.match(
      header,
      new RegExp('`latest`\\s*仍为\\s*`' + STABLE_LATEST_NOW.replaceAll('.', '\\.') + '`'),
      `预发推进时 next 段落须写明「latest 仍为 ${STABLE_LATEST_NOW}」（预发不得占用 stable 通道）`,
    )
  } else {
    assert.match(header, /预发线(已)?收敛为稳定号/, '稳定号收敛时 next 段落须写明「预发线收敛为稳定号」')
    if (RELEASE_STATE === 'published') {
      assert.ok(
        header.includes(`\`latest\` 已推进至 \`${RELEASE_TARGET}\``),
        `发包完成后 next 段落须写明「latest 已推进至 ${RELEASE_TARGET}」的真实发版后事实`,
      )
      assert.ok(
        !header.includes(`将在 sre 发包后由 \`${STABLE_LATEST_NOW}\` 推进至 \`${RELEASE_TARGET}\``),
        '发包完成后不得残留「将在 sre 发包后推进」的未完成口径',
      )
    } else {
      assert.ok(
        header.includes(`将在 sre 发包后由 \`${STABLE_LATEST_NOW}\` 推进至 \`${RELEASE_TARGET}\``),
        `coding 阶段 latest 尚未推进：next 段落须写明「将在 sre 发包后由 ${STABLE_LATEST_NOW} 推进至 ${RELEASE_TARGET}」的未完成口径`,
      )
      assert.ok(
        !header.includes(`\`latest\` 已推进至 \`${RELEASE_TARGET}\``),
        'coding 阶段（pending）不得预填「latest 已推进至目标版本」的发版后事实——断言守真值，不守已写好的结论',
      )
    }
  }
})