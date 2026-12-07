# Issue #45 任务拆解（Task）

| # | 任务 | 产物 | 验收映射 |
|---|------|------|---------|
| T1 | 纯函数契约测试先行（红） | `test/feedback.test.mjs` | R2/R3/R5/R6/R7 |
| T2 | `src/feedback.ts` 纯函数（绿） | 校验 / 环境归一 / 模板 / 错误映射 | R2/R3/R5/R6 |
| T3 | 宿主路由 `POST /grape-worker-api/feedback` | `src/index.ts` 新分支 | R3/R5 |
| T4 | `FeedbackDialog.tsx` 弹层 | 五字段表单 / 草稿 / 回执 | R1/R2/R4 |
| T5 | `GrapeTab.tsx` 顶栏入口 | 三模式共用按钮 | R1 |
| T6 | 文档 | 三件套 + README | R8 |
| T7 | 门禁 | typecheck / build / test 全绿 | R7 |

执行顺序：T1（红提交）→ T2（绿提交）→ T3+T4+T5+T6（接线提交）→ T7 自审查 → PR。
测试不真实建单：只测纯函数，不调 `grapeApiCall`、不发网络请求。

---

## 本轮复审修复（第 2 轮，PR #49 / feat/issue-45）

> 基线 `dev-ch-11` @ 159432d；本轮必需项 A/B/C/D，其余 QA Optional 不动。

### A. DSH 版本不得恒为 unknown

| 项 | 内容 |
|---|---|
| 实现 | `resolveDshVersion({env, readFile})` 纯函数：读 `$DSH_INSTALL_DIR/package.json` 的 `version`；env 缺失 / 文件不存在 / 坏 JSON / 空串 → `unknown`，不抛错、不阻断提交 |
| 宿主 | `dshVersionOrUnknown()` 惰性缓存（与 `pluginVersionOrUnknown` 同风格），POST 与预览路由共用 |
| 代码 | `src/feedback.ts`（`resolveDshVersion`）、`src/index.ts:884`（`dshVersionOrUnknown` 及其调用点） |
| 测试 | `test/feedback.test.mjs` — `dshVersion：DSH_INSTALL_DIR 指向 fixture → 读 package.json 的 version 真值` / `dshVersion：env 缺失 → unknown，且不读盘` / `dshVersion：坏 JSON / 读盘失败 / version 为空 → unknown，不抛错` |

**本机验证点**：源码/测试**不写死**本机版本号与路径（全部注入 fixture）。
Desktop（Electron）下 `$DSH_INSTALL_DIR/package.json` 可透明读 asar，本机实测该包为
`@deepseek-ai/dsh@0.2.2-rc.5`（运行时按实际读到的 `version` 上报，不写常量）。
本开发容器未注入 `DSH_INSTALL_DIR`（无 DSH 安装），用真实文件 fixture 复验解析路径：

```bash
mkdir -p /tmp/dsh-install-fixture && printf '{"name":"@deepseek-ai/dsh","version":"0.0.0-local-fixture"}' > /tmp/dsh-install-fixture/package.json
DSH_INSTALL_DIR=/tmp/dsh-install-fixture node --input-type=module -e "
import { readFileSync } from 'node:fs'
import { resolveDshVersion } from './lib/feedback.js'
console.log(resolveDshVersion({ env: process.env, readFile: (p) => readFileSync(p, 'utf8') }))"  # → 0.0.0-local-fixture
# 环境变量缺失 → unknown（单测同覆盖）
```

### B. 弹层展示「将附带的环境信息」

| 项 | 内容 |
|---|---|
| 宿主 | 新增只读预览 `GET /grape-worker-api/feedback/env`（在 `/grape-worker-api` 同源守卫内）；无副作用、不建单；返回 `{ok:true, env:{plugin_version,dsh_version,os,base_url,time}}`；配置缺失沿用 503 `not_configured` |
| 客户端 | 弹层底部只读折叠区「将附带的环境信息（只读）」：打开即拉一次并展示实际值；失败显示可读原因且**不阻断填写与提交**；注明「时间以提交时为准」 |
| 代码 | `src/index.ts`（GET 预览分支）、`src/client/FeedbackDialog.tsx`（`fetchEnvPreview` + `<details>` 区） |
| 测试 | 预览为只读接线；字段归一与 `unknown` 兜底由 `normalizeFeedbackEnv` 既有用例覆盖（`env：缺失一律 unknown 不阻断`、`env：全量输入 → 各字段保留…`） |

### C. 成功回执深链由宿主回传

| 项 | 内容 |
|---|---|
| 宿主 | 建单成功响应增加 `url`：`grapeAppUrl(auth.baseUrl, {view:'pipe', owner: FEEDBACK_OWNER, repo: FEEDBACK_REPO, number})` |
| 客户端 | 优先 `data.url`，缺失/空才回退 `grapeAppUrl(getBaseUrl(), …)`；复制与「在官网打开」用最终 URL |
| 代码 | `src/index.ts`（成功响应）、`src/feedback.ts`（`resolveFeedbackUrl`）、`src/client/FeedbackDialog.tsx` |
| 测试 | `url：宿主回传 url 优先；缺失/空/非字符串回退本地拼接` |

### D. 隐私：观察 issue 改为显式勾选，默认不勾

| 项 | 内容 |
|---|---|
| 客户端 | 「环境信息」区 checkbox「附带当前观察的 issue（会写入公开 issue）」，默认不勾；未勾不传 `observed`；勾选后预览展示将要写入的 pin 列表（只读），未勾显示「（未附带）」 |
| 模板 | 环境段 `当前观察 issue：${observed || '（未附带）'}`，未附带时无任何 pin 文本 |
| 代码 | `src/feedback.ts`（`selectObservedPins` + `buildFeedbackMarkdown`）、`src/client/FeedbackDialog.tsx` |
| 测试 | `observed：勾选才拼 pin 列表；不勾一律空串` / `observed：超上限按整条截断，不切半截 pin` / `markdown：未附带 observed → 环境段写「（未附带）」，不出现任何 pin` / `markdown：勾选附带 observed → pin 列表进环境段` |

### 门禁与文档

- `npm run typecheck` = 0；`npm run build` = OK；`npm test` = 490 pass / 0 fail（新增 8 条用例）。
- README 反馈条目同步：DSH 版本按 `$DSH_INSTALL_DIR/package.json` 实读、环境预览、观察 issue 默认不附带（需显式勾选）。
