# Issue #11 Plan — 展示层文案替换

## 方案

纯字符串/JSX 文案替换：只改用户可见字面量，所有标识符、工具注册表、写确认映射、CLI 参数与协议字段保持不变，再从 TS/TSX 源码重建 `lib/`。

## 改动点

| 文件 | 改动 |
|------|------|
| `locale/zh.json` / `locale/en.json` | `meta.description` 中「场景管理」→「Loop 管理」；`scenes` → `loops` |
| `src/tools/scenes.ts` | 工具 description、参数描述、`presentCall.title`、`actionName` 的 Scene/场景 → Loop |
| `src/index.ts` | `grape_apply_scene` 写确认提示文案 → Loop，映射键不变 |
| `src/render/tables.ts` | `renderSceneTable` 空态与计数、Issue 表格列名、详情行 → Loop |
| `src/client/GrapeBrowsePanel.tsx` | 概览摘要、流水线场景标题、搜索占位、筛选标签 → Loop |
| `src/client/GrapeMachinePanel.tsx` | 机器接入面板可见文案「按场景」→「按 Loop」 |
| `src/tools/pipeline.ts` | `grape_get_pipeline_info` / `grape_get_pipeline_roadmap` 描述中的 scene → loop |
| `src/tools/repos.ts` / `src/tools/issues.ts` | 工具描述与 `scene_id` 参数描述中的 scene → loop（参数名不变） |
| `docs/TESTING-CHECKLIST.md` | 补充 Loop 文案与写确认联调预期 |
| `README.md` 等用户文档 | 工具分组与示例提问中的产品术语 → Loop |

## 测试 seam

在 `renderSceneTable` / `renderIssueTable` / `renderIssueDetail` 的字符串返回值 seam 上断言 Loop 文案与无「场景」残留；locale 直接读 JSON 断言术语值；`lib/tools/*` 全量工具工厂产出的 description / 参数 description 再做一次全量扫描，防同类术语从别的文件漏出。使用 red→green 两个提交。

## 验证

```bash
npm run typecheck
npm run build
node --test test/loop-terminology.test.mjs
```