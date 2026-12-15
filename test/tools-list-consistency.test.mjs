/**
 * 工具数三方一致性自检：README「Tools」明细表 ↔ docs/README.zh.md「工具」明细表
 * ↔ GRAPE_TOOL_NAMES 权威清单。
 *
 * 测试 seam：两份 README 的工具明细表是仓库对外声明的能力清单，唯一权威源是
 * `src/tool-names.ts` 的 GRAPE_TOOL_NAMES（经 lib/tool-names.js 构建产物引用，
 * 与 test/version-gate、test/security-hardening 同口径）。
 *
 * 每份文档三条断言（缺一即假绿）：
 *   ① 表内工具名集合 == GRAPE_TOOL_NAMES（双向差集为空）
 *   ② 表头声明计数 == 权威清单基数
 *   ③ 每个分组行声明的计数 == 该行实际工具数，且 Σ == 基数
 * 解析不到表头/表格直接 assert.fail，不静默 skip。
 *
 * 中文档格式与英文档不同（表头 `## 工具（39 个）`、分组 `| 场景（6） |` 用全角括号，
 * 列头为 `| 分组 | 工具 |`），因此按文档各自一套匹配规则解析，不硬套英文正则。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { GRAPE_TOOL_NAMES } from '../lib/tool-names.js'

const here = dirname(fileURLToPath(import.meta.url))

const separatorRe = /^(?:\|[-:\s]+)+\|$/

const FORMATS = {
  en: {
    label: 'README.md',
    file: join(here, '..', 'README.md'),
    headerRe: /^## Tools \((\d+)\)[^\n]*$/m,
    headerHint: '`## Tools (<N>)`',
    columnHeadRe: /^\|\s*Group\s*\|\s*Tools\s*\|/,
    columnHeadHint: '`| Group | Tools |`',
    groupRowRe: /^\|\s*([^\s|(][^|]*?)\s*\((\d+)\)\s*\|\s*(.*?)\s*\|$/,
  },
  zh: {
    label: 'docs/README.zh.md',
    file: join(here, '..', 'docs', 'README.zh.md'),
    headerRe: /^## 工具（(\d+) 个）[^\n]*$/m,
    headerHint: '`## 工具（<N> 个）`',
    columnHeadRe: /^\|\s*分组\s*\|\s*工具\s*\|/,
    columnHeadHint: '`| 分组 | 工具 |`',
    groupRowRe: /^\|\s*([^\s|（][^|]*?)（(\d+)）\s*\|\s*(.*?)\s*\|$/,
  },
}

function parseToolsTable(fmt) {
  const source = readFileSync(fmt.file, 'utf8')
  const { label, headerRe, headerHint, columnHeadRe, columnHeadHint, groupRowRe } = fmt

  const header = source.match(headerRe)
  assert.ok(header, `${label} 中未找到 ${headerHint} 章节标题，无法执行三方一致性自检`)
  const declaredTotal = Number(header[1])

  const lines = source.slice(header.index + header[0].length).split('\n')
  const columnHeadIndex = lines.findIndex((l) => columnHeadRe.test(l.trim()))
  assert.ok(
    columnHeadIndex >= 0,
    `${label} 工具章节内未找到 ${columnHeadHint} 列头行，无法解析明细表`,
  )

  const groups = []
  for (let i = columnHeadIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (line === '' || !line.startsWith('|')) break
    if (separatorRe.test(line)) continue
    const row = line.match(groupRowRe)
    assert.ok(
      row,
      `${label} 工具明细表分组行无法解析（格式应为 \`| Group (M) | 工具… |\`）: ${line}`,
    )
    const tools = [...row[3].matchAll(/`([^`]+)`/g)].map((m) => m[1])
    assert.ok(
      tools.length > 0,
      `${label} 分组「${row[1]}」行内未提取到任何反引号工具名: ${line}`,
    )
    groups.push({ name: row[1], declared: Number(row[2]), tools })
  }
  assert.ok(groups.length > 0, `${label} 工具明细表未解析到任何分组行`)

  const allTools = groups.flatMap((g) => g.tools)
  return { declaredTotal, groups, allTools }
}

function assertToolSetMatches(label, table) {
  const docSet = new Set(table.allTools)
  const listSet = new Set(GRAPE_TOOL_NAMES)
  const docOnly = [...docSet].filter((t) => !listSet.has(t))
  const listOnly = [...listSet].filter((t) => !docSet.has(t))
  assert.deepEqual(
    docOnly,
    [],
    `${label} 表中列出了不在权威清单 GRAPE_TOOL_NAMES 里的工具（多列）`,
  )
  assert.deepEqual(
    listOnly,
    [],
    `权威清单 GRAPE_TOOL_NAMES 中被 ${label} 表漏列的工具（缺列）`,
  )
}

function assertHeaderTotal(label, table) {
  assert.equal(
    table.declaredTotal,
    GRAPE_TOOL_NAMES.length,
    `${label} 表头计数 ${table.declaredTotal} 与 GRAPE_TOOL_NAMES.length=${GRAPE_TOOL_NAMES.length} 不一致`,
  )
}

function assertGroupTotals(label, table) {
  for (const g of table.groups) {
    assert.equal(
      g.declared,
      g.tools.length,
      `${label} 分组「${g.name}」声明 (${g.declared}) 与该行实际工具数 ${g.tools.length} 不符`,
    )
  }
  const sum = table.groups.reduce((s, g) => s + g.declared, 0)
  assert.equal(
    sum,
    GRAPE_TOOL_NAMES.length,
    `${label} 分组声明计数之和 ${sum} ≠ GRAPE_TOOL_NAMES.length=${GRAPE_TOOL_NAMES.length}（表头凑数或分组漏列）`,
  )
}

test('README Tools 明细表与 GRAPE_TOOL_NAMES 集合一致（双向差集为空）', () => {
  assertToolSetMatches('README.md', parseToolsTable(FORMATS.en))
})

test('README Tools 表头计数 N 等于权威清单基数', () => {
  assertHeaderTotal('README.md', parseToolsTable(FORMATS.en))
})

test('README Tools 分组行计数逐组相符且求和等于集合基数', () => {
  assertGroupTotals('README.md', parseToolsTable(FORMATS.en))
})

test('docs/README.zh.md 工具明细表与 GRAPE_TOOL_NAMES 集合一致（双向差集为空）', () => {
  assertToolSetMatches('docs/README.zh.md', parseToolsTable(FORMATS.zh))
})

test('docs/README.zh.md 表头工具数 N 等于权威清单基数', () => {
  assertHeaderTotal('docs/README.zh.md', parseToolsTable(FORMATS.zh))
})

test('docs/README.zh.md 分组行计数逐组相符且求和等于集合基数', () => {
  assertGroupTotals('docs/README.zh.md', parseToolsTable(FORMATS.zh))
})