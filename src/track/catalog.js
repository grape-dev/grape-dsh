// 事件目录（业务事件 + 1 系统心跳）—— 与 opes_track_event_catalog 同源
// 改动这里必须同步 catalog/events.json（供 CLI / 服务端注册使用）
export default {
  schema: 1,
  owner: 'grape-dsh',
  events: [
    // 页面 PV（5）
    { name: 'grape.panel.live', type: 'pageview' },
    { name: 'grape.panel.browse', type: 'pageview' },
    { name: 'grape.panel.machine', type: 'pageview' },
    { name: 'grape.chat', type: 'pageview' },
    { name: 'grape.config', type: 'pageview' },

    // 接管（4）
    // 反馈（2）—— 唯一的主动反馈信号；正文/步骤/期望一律不上报
    { name: 'grape.feedback.open', type: 'action' },
    {
      name: 'grape.feedback.submit',
      type: 'action',
      props: { type: { enum: ['bug', 'feature', 'ux', 'other'] }, ok: { type: 'boolean' } },
    },

    // 对话动作（2）
    {
      name: 'grape.chat.send',
      type: 'action',
      props: {
        has_image: { type: 'boolean' },
        len_bucket: { enum: ['lt50', '50_200', 'gt200'] },
        ok: { type: 'boolean' },
      },
      carriesRepoRef: true,
    },
    {
      name: 'grape.chat.open',
      type: 'action',
      props: { source: { enum: ['list', 'focus', 'browse'] } },
      carriesRepoRef: true,
    },

    // 观察列表 / Pin（2）
    {
      name: 'grape.pin.toggle',
      type: 'action',
      props: { target: { enum: ['issue', 'repo'] }, on: { type: 'boolean' } },
      carriesRepoRef: true,
    },
    {
      name: 'grape.pin.add',
      type: 'action',
      props: { target: { enum: ['issue', 'repo'] } },
      carriesRepoRef: true,
    },

    // 本机接入（3）—— 状态只报枚举，绝不上报 baseUrl / worker URL / 设备名
    {
      name: 'grape.machine.check',
      type: 'action',
      props: { state: { enum: ['found', 'not_found', 'env_mismatch', 'read_error', 'error'] } },
    },
    {
      name: 'grape.machine.onboard',
      type: 'action',
      props: { phase: { enum: ['start', 'done', 'failed'] }, ok: { type: 'boolean' } },
    },
    {
      name: 'grape.machine.worker',
      type: 'action',
      props: { action: { enum: ['start', 'restart', 'logout'] }, ok: { type: 'boolean' } },
    },

    // 流水线改派（2）
    {
      name: 'takeover.redispatch',
      type: 'action',
      props: { ok: { type: 'boolean' } },
      carriesRepoRef: true,
    },
    {
      name: 'issue.handoff',
      type: 'action',
      props: { ok: { type: 'boolean' }, to_scene: { type: 'string', max: 64 } },
      carriesRepoRef: true,
    },

    {
      name: 'takeover.start',
      type: 'action',
      props: { node: { type: 'string', max: 64 } },
      carriesRepoRef: true,
    },
    {
      name: 'takeover.session.open',
      type: 'action',
      props: { resumed: { type: 'boolean' } },
      carriesRepoRef: true,
    },
    {
      name: 'takeover.abort',
      type: 'action',
      props: {
        reason: {
          enum: ['user_abort', 'rpc_failed', 'env_mismatch', 'no_permission', 'missing_context', 'unknown'],
        },
      },
      carriesRepoRef: true,
    },
    {
      name: 'takeover.confirm_done',
      type: 'action',
      props: {
        node: { type: 'string', max: 64 },
        elapsed_bucket: { enum: ['lt5m', '5_30m', '30_2h', '2_12h', 'gt12h'] },
      },
      carriesRepoRef: true,
    },

    // 创建需求（2）
    {
      name: 'issue.create.submit',
      type: 'action',
      props: { mode: { enum: ['execute', 'takeover', 'plain'] } },
      carriesRepoRef: true,
    },
    {
      name: 'issue.create.result',
      type: 'action',
      props: {
        ok: { type: 'boolean' },
        code: { enum: ['OK', 'NO_TOKEN', 'VALIDATION', 'NO_PERMISSION', 'NOT_READY', 'UPSTREAM', 'TIMEOUT', 'UNKNOWN'] },
      },
      carriesRepoRef: true,
    },

    // 配置（1）
    {
      name: 'config.save',
      type: 'action',
      props: { changed_fields: { type: 'integer', min: 0, max: 20 }, ok: { type: 'boolean' } },
    },

    // 异常（1）—— 只采阻断性错误
    {
      name: 'ui.error',
      type: 'action',
      props: {
        surface: { enum: ['panel', 'browse', 'live', 'machine', 'chat', 'config', 'takeover'] },
        code: { enum: ['NO_TOKEN', 'TIMEOUT', 'HTTP_4XX', 'HTTP_5XX', 'SCHEMA', 'UNKNOWN'] },
        status: { type: 'integer', min: 0, max: 599 },
        retry: { type: 'boolean' },
      },
    },

    // 宿主工具调用（1）—— 覆盖 39 个 grape_* 工具；不收工具入参/仓库信息
    {
      name: 'tool.invoke',
      type: 'action',
      props: {
        tool: { type: 'string', max: 64 },
        duration_ms: { type: 'integer', min: 0 },
        outcome: { enum: ['ok', 'error', 'timeout'] },
        channel: { enum: ['native', 'cli', 'run'] },
      },
    },

    // 系统（1，不计入业务事件）
    {
      name: 'sys.heartbeat',
      type: 'sys',
      props: {
        local_pv: { type: 'integer', min: 0 },
        local_events: { type: 'integer', min: 0 },
        dropped: { type: 'integer', min: 0 },
        local_tool_invokes: { type: 'integer', min: 0 },
        local_tool_dropped: { type: 'integer', min: 0 },
      },
    },
  ],
};