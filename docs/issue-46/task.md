# Issue #46 任务拆解（Task）

| # | 任务 | 产物 | 验收 |
|---|---|---|---|
| 1 | 写失败测试（红）：`test/ui-select-style.test.mjs` 断言 `.gu-select` token 组合与三处 select 均已收敛 | `test/ui-select-style.test.mjs` | 当前产物下断言失败（`.gu-select` 不存在） |
| 2 | 实现（绿）：`src/client/ui/styles.ts` 增 `.gu-select`；三处 `<select>` 改 `className="gu-select"` | `styles.ts`、`FeedbackDialog.tsx`、`CreateIssueForm.tsx`、`GrapeFocusPanel.tsx` | 测试转绿 |
| 3 | 门禁加固：`scripts/check-ui-style.mjs` 规则 6（select 必须 `gu-select`、不得内联 border/background） | `scripts/check-ui-style.mjs` | `npm run check:ui` 通过；故意内联时会失败（手工验证一次） |
| 4 | 三主题可见性取证：light / dark / Grape 改前改后截图 + computed style | `/tmp` 临时页（不入库）+ PR/Issue 附件说明 | 三主题下改后均可见、改前不可见 |
| 5 | 全量门禁：`npm run typecheck`、`npm test` | 终端输出 | 全绿（0 fail） |
| 6 | 提交（原子拆分）、敏感扫描、建 PR、Issue 评论、A2A QA | PR + 评论 | PR base=`dev-ch`，QA 已交办 |