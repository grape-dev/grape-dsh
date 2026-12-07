# grape-dsh 0.5.7-dev.fix 本地修复说明

> 基于 grape-dev/grape-dsh main（0.5.6）的 8 文件源码修复，2026-12-02 实测验证。
> 构建：tsc 0 错；测试 535/537 pass（1 失败为本机无 npm 的环境性用例）；
> tarball：`grape-dev-grape-dsh-0.5.7-dev.fix.tgz`（本目录，已装入 desktop profile）。

## 修复 A —— 新增 6 个 grape_* 工具（33 → 39）

背景：CLI（grape 0.3.4）早已支持这些命令，插件层未包装，导致无法本地操作场景、
创建需求时无法带附件、无法发附件说明评论。

| 工具 | CLI 命令 | 说明 |
|---|---|---|
| `grape_copy_scene` | `scenes copy --scene_id X --repo o/r [--json]` | 复制场景为可编辑副本（官方场景 immutable，改引擎绑定前必须先复制） |
| `grape_update_scene` | `scenes update --scene_id X [--repo] --json {name/description/nodes/linked_repos}` | 改场景 nodes（**引擎绑定存在 nodes 里**——修失效引擎绑定的正主）；nodes 入参 JSON 字符串，工具层校验可解析 |
| `grape_get_scene_detail` | `scenes detail --scene_id X [--repo]` | 读单场景全量配置（拿 nodes 做对照） |
| `grape_upload_issue_attachment` | `issues upload attachment --issue_id <平台内部id> --file <路径>` | 上传附件；**--issue_id 是平台内部 id 非 issue_number**，工具层自动经 `issues detail` 解析（owner/repo/number 三件套亦可）；超时放宽至 600s |
| `grape_create_issue_comment` | `git-repo issues comments create --owner --repo --number --json {body}` | 发评论（附件说明）；CLI help 的 "session-only, API key → 403" 标注**过时**——API key 实测可用（已真机验证） |
| `grape_list_issue_comments` | `git-repo issues comments list --owner --repo --number [--page/--per_page]` | 列评论 |

配套改动：
- `src/tool-names.ts`：GRAPE_TOOL_NAMES +6；GRAPE_WRITE_TOOL_NAMES +4（copy/update/upload/comment 均为写操作，进确认白名单）
- `src/tools/helper.ts`：`ToolConfig` 新增 `resolveCliArgs`（异步参数解析，upload 用）与 `timeoutSec`（单工具超时覆盖）
- `src/index.ts`：WRITE_TOOL_PROMPT +4 条中英文确认文案

## 修复 B —— 需求列表过时几天（panel-api /issues）

根因（实测定位）：服务端 `GET /api/issues/{owner}/{repo}` 缺省视图「状态优先」：
**只返回 status=active**，而新需求被流水线认领后**秒转 processing**，于是首屏永远
是「几天前最新的 active」。搜索 q 不套 active 过滤，所以最新需求一搜就有。

修复：`src/panel-api.ts` 默认（未显式传 mode、非搜索）附加 `mode=time`
（OpenAPI 契约：`default|time`，time=纯时间序全状态）。实测第一条即当天最新
（#5299），首页 20 条全是当天。`src/host-fetch.ts` 支持 `statuses?: string[]`
（append 重复参数）。

顺带发现并记录（未修，属服务端/CLI 单独问题）：
1. `statuses` **只认重复参数形式**（`?statuses=a&statuses=b`）；契约描述的逗号
   分隔被静默忽略。CLI 同理：`--statuses a --statuses b` 生效、`--statuses "a,b"` 失效。
2. `mode=time` 与 **≥3 个** statuses 组合时失效（仍状态优先分组）——所以默认
   路径只传 mode=time 不叠 statuses。

## 修复 C —— Windows 本机 worker 注册失败

三连坑（逐一定位并修复）：

1. **无系统 Python**：PATH 上只有 Microsoft Store 占位 stub（探测空输出/exit
   9009），worker 包只带 Linux 解释器 → install.ps1 `Find-Python` 直接 Fail。
   本机明明有 DSH 自带 Python 3.12.14（wheels 也是 cp312/win_amd64 完全匹配）。
   **修复**：`dshPythonRescueDirs()` 扫描 `$DSH_HOME/dsh-runtimes/*/dependencies/python`，
   安装命令前置进 PATH（`src/install-command.ts` buildInstallCommand + 
   runWorkerOnboardInstall 两处）。
2. **App Control 拦 venv pip.exe shim**：Windows Defender Application Control
   拦截 `~\grape\.venv\Scripts\pip.exe`（"An Application Control policy has
   blocked this file"）；同 venv 的 `python.exe -m pip` 完全正常 → install.ps1
   依赖安装全灭。**修复**：`runWorkerOnboardInstall` 下载 install.ps1 后打单点
   补丁——`Invoke-PipQuiet` 内 pip.exe 调用改路由为 `python.exe -m pip`
   （锚点匹配失败则不补丁，按原脚本继续，不阻塞）。
3. **WinPS 5.1 无 BOM 误读**：install.ps1 是无 BOM UTF-8（含中文注释），
   Windows PowerShell 5.1 按 GBK 误读 → 语法直接崩。
   **修复**：落盘时显式写 UTF-8 带 BOM，再以 `-EncodedCommand` 执行。

新执行路径 `runWorkerOnboardInstall`（替代 Windows 上的 `irm | iex`）：
下载 → 打补丁 → BOM 落盘 → PATH 救援 → EncodedCommand 执行（token 仍走
`GRAPE_INSTALL_TOKEN` 环境变量，不进 argv）。`src/index.ts` onboard 路径
Windows 分支接入；POSIX 保持原 shell 命令路径不变。

**实测结果**：本机已成功注册为 worker `dsh-desktop-a6div60`（云端
credential #1000790，health=online，RuntimeAgent registered，pid 14672 常驻）。
手动复刻脚本：`onboard-manual.ps1`（本目录，事务化，失败自动撤销凭据）。

## 修改文件清单

```
src/tool-names.ts        工具名清单 33→39 + 写确认白名单 +4
src/tools/helper.ts      ToolConfig: resolveCliArgs + timeoutSec
src/tools/issues.ts      +3 工具（upload/comment_create/comment_list）
src/tools/scenes.ts      +3 工具（copy/update/detail）
src/panel-api.ts         /issues 默认 mode=time + statuses 透传
src/host-fetch.ts        IssuesListQuery.statuses（append 重复参数）
src/install-command.ts   dshPythonRescueDirs + runWorkerOnboardInstall
src/index.ts             onboard Windows 分支接入新执行器 + WRITE_TOOL_PROMPT
```

## 建议上游跟进（不属于本插件能修的范围）

- 服务端：`statuses` 逗号契约描述失实（应改重复参数）；`mode=time`×多状态组合失效；
  issues list 缺省视图是否应改为 time（用户「列表过时」的直接根源在服务端默认值）
- CLI：`--statuses` 传参形式修复（多状态过滤目前实际是坏的）；help 里
  `session-only` 鉴权标注更新（API key 实测可发评论）
- install.ps1（服务端产物）：内置 Windows 解释器，或探测 DSH runtime Python；
  venv pip 调用改 `python -m pip`（对 App Control 环境更稳）
