/**
 * 插件 UI 样式门禁（P3）。
 *
 * 规则（与 dsh-plugin-ui-style 技能一致）：
 *   1. 组件里不允许裸色值（`grape-theme.ts` 的调色板定义除外）
 *   2. 不允许 import Host Client 包（`@deepseek-ai/dsh-client-*`）
 *   3. 不允许 iframe / document.body
 *   4. 不允许 `var(--dsw-*, fallback)` 形式的兜底色值
 *   5. 字号只允许 11–18 / 20；圆角只允许 0 / 2 / 999（其余必须用 --dsw-radius-*）
 *   6. `<select>` 必须用 `.gu-select`（`className="gu-select"`），不得内联 border/background
 *      —— Issue #46：同源复制样式导致「类型 / 流水线 / 移交流水线」三处下拉框各写一套且 token 偏淡，
 *      收敛到 `styles.ts` 的唯一样式出处，防止第四次复制
 *
 * 用法：node scripts/check-ui-style.mjs（`npm test` 已串上）
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const clientDir = join(root, 'src', 'client')
const problems = []

const ALLOWED_FONT = new Set([11, 12, 13, 14, 15, 16, 17, 18, 20])
const ALLOWED_RADIUS = new Set([0, 2, 999])

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) { walk(p); continue }
    if (!/\.(ts|tsx)$/.test(name)) continue
    checkFile(p)
  }
}

function checkFile(file) {
  const rel = relative(root, file).replace(/\\/g, '/')
  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)
  const isTheme = rel.endsWith('/grape-theme.ts')

  lines.forEach((line, i) => {
    const where = `${rel}:${i + 1}`
    if (!isTheme && /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(line)) {
      problems.push(`${where}: 裸色值（请改用 --dsw-* token）`)
    }
    if (/from\s+['"]@deepseek-ai\/dsh-client/.test(line)) {
      problems.push(`${where}: 不允许 import Host Client 包`)
    }
    if (/iframe|document\.body/.test(line)) {
      problems.push(`${where}: 不允许 iframe / document.body`)
    }
    if (/var\(\s*--(dsw|dsh)-[a-z0-9-]+\s*,/.test(line)) {
      problems.push(`${where}: 不允许 var(--token, fallback) 兜底`)
    }
    for (const m of line.matchAll(/fontSize:\s*(\d+)/g)) {
      if (!ALLOWED_FONT.has(Number(m[1]))) problems.push(`${where}: 字号 ${m[1]} 不在白名单`)
    }
    for (const m of line.matchAll(/borderRadius:\s*(\d+)/g)) {
      if (!ALLOWED_RADIUS.has(Number(m[1]))) problems.push(`${where}: 圆角 ${m[1]} 必须用 --dsw-radius-*`)
    }
  })

  // 规则 6：下拉框样式收敛到 .gu-select（Issue #46）。只扫 .tsx：JSX 才会产出 <select>，
  // styles.ts 的 CSS 注释里出现的 `<select>` 字样不算控件。
  if (rel.endsWith('.tsx')) {
    for (const m of text.matchAll(/<select\b[^>]*>/gs)) {
      const tag = m[0]
      const lineNo = text.slice(0, m.index).split(/\r?\n/).length
      const where = `${rel}:${lineNo}`
      if (!/className="gu-select"/.test(tag)) {
        problems.push(`${where}: <select> 必须用 className="gu-select"（与输入框同 token）`)
      }
      if (/\bborder\s*:/.test(tag) || /\bbackground\s*:/.test(tag)) {
        problems.push(`${where}: <select> 不得内联 border/background（收敛到 .gu-select）`)
      }
    }
  }
}

walk(clientDir)

if (problems.length) {
  console.error(`UI style check failed (${problems.length}):`)
  for (const p of problems) console.error('  - ' + p)
  process.exit(1)
}
console.log('UI style check passed: tokens only, no Host Client imports, geometry within scale.')