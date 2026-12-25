# Issue #11 Spec — 统一展示层 Loop 术语

## 目标

把 DSH 插件面向用户的「Scene/场景」产品术语统一为「Loop」，覆盖工具描述、写操作确认、表格标题与列、React 仓库面板、中英 locale 与当前用户文档。

## 范围

- 修改：`locale/zh.json`、`locale/en.json`、`src/tools/scenes.ts`、`src/tools/pipeline.ts`、`src/tools/repos.ts`、`src/tools/issues.ts`、`src/index.ts`、`src/render/tables.ts`、`src/client/GrapeBrowsePanel.tsx`、`src/client/GrapeMachinePanel.tsx`。
- 文档：`docs/TESTING-CHECKLIST.md`（补充 Loop 文案联调项）、`README.md`、`USER-DEPLOYMENT-GUIDE.md`、`USER-DEPLOYMENT-GUIDE.zh.md`（当前用户文档中的产品术语）。
- 新增测试：`test/loop-terminology.test.mjs`（表格、详情与 locale 的 Loop 文案契约；并对 `lib/tools/*` 全量工具的 description 与参数 description 扫描，断言无「场景」/scene 产品词残留）。

## 非目标

- 不改工具名 `grape_list_scenes` / `grape_apply_scene` / `grape_list_scenes_for_repo`。
- 不改 CLI 参数 `scenes` / `scene_id`、响应字段 `scenes` / `scene_id` / `scene_name` / `dev_scene`。
- 不改 `GrapeScene` 字段、`sceneTable` 等 host/client 共享键。
- 不手改 `lib/` 生成物，不新增 Loop 工具别名。
- `docs/` 下历史设计文档中的「场景/Scene」为历史记录，不批量替换。

## 验收

- 用户可见文案显示 Loop 且中英一致。
- 工具 description / 参数 description 中无 scene 产品词残留（工具名、参数名 `scene_id`、响应字段不变）。
- 三个 Scene 工具注册与 `grape_apply_scene` 写确认映射不变。
- CLI 仍收 `scenes` 命令与 `scene_id` 参数。
- `npm run typecheck`、`npm run build`、`npm test` 通过。