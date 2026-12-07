import test from 'node:test';
import assert from 'node:assert/strict';

import { Tracker, REDACTED, QUEUE_MAX, normalizeProps, isValidName } from '../lib/track/core.js';
import events from '../lib/track/catalog.js';
import { memory } from '../lib/track/transport.js';

function make(opts = {}) {
  const transport = memory();
  const tracker = new Tracker({
    app: { id: 'grape-dsh', version: '0.5.5', channel: 'dsh' },
    transport,
    catalog: events,
    flushIntervalMs: 600000, // 测试里不靠定时器
    ...opts,
  });
  return { tracker, transport };
}

test('页面 PV：同页 1.5s 内去重', () => {
  const { tracker } = make();
  assert.equal(tracker.pageview('grape.panel.browse'), true);
  assert.equal(tracker.pageview('grape.panel.browse'), false, '1.5s 内同页应被去重');
  assert.equal(tracker.snapshot().queued, 1);
});

test('页面 PV：切到别的页再切回来会计数（1.5s 后）', () => {
  let t = 1000;
  const { tracker } = make({ now: () => t });
  tracker.pageview('grape.panel.live');
  t += 2000;
  tracker.pageview('grape.panel.browse');
  t += 2000;
  tracker.pageview('grape.panel.live');
  assert.equal(tracker.snapshot().queued, 3);
});

test('事件名校验：非法名被拒，目录外事件被拒', () => {
  const { tracker } = make();
  assert.equal(tracker.event('Bad-Name'), false);
  assert.equal(tracker.event('takeover.nope'), false, '未注册事件应被拒');
  assert.equal(tracker.snapshot().rejected, 2);
});

test('脱敏：敏感键与凭据形态的值都替换为 [redacted]', () => {
  const { tracker } = make();
  tracker.event('takeover.start', {
    node: 'coding',
    title: '客户A的需求标题',
    token: 'x',
    note: 'grape_abcdefgh1234',
  });
  const evt = tracker.queue[0];
  assert.equal(evt.props.node, 'coding');
  assert.equal(evt.props.title, REDACTED);
  assert.equal(evt.props.token, REDACTED);
  assert.equal(evt.props.note, REDACTED, '值形态命中黑名单也要替换');
  assert.equal(tracker.snapshot().redacted, 3, 'redacted 计数应累加（title/token/note）');
});

test('归一化：嵌套对象/数组整键丢弃，超长字符串截断', () => {
  const { props, rejected } = normalizeProps({
    ok: true,
    nested: { a: 1 },
    arr: [1, 2],
    long: 'x'.repeat(200),
  });
  assert.equal(props.nested, undefined);
  assert.equal(props.arr, undefined);
  assert.equal(rejected, 2);
  assert.equal(props.long.length, 128);
});

test('队列上限：满 200 丢最旧，dropped 计数', () => {
  const tracker = new Tracker({
    app: { id: 'grape-dsh' },
    catalog: events,
    flushIntervalMs: 600000,
  }); // 不给 transport：flush 直接返回，队列会涨
  for (let i = 0; i < QUEUE_MAX + 50; i++) tracker.event('config.save', { ok: true });
  const s = tracker.snapshot();
  assert.equal(s.pending, QUEUE_MAX);
  assert.ok(s.dropped >= 50, `dropped 应为 50，实际 ${s.dropped}`);
});

test('flush：批量发给 transport，成功后 sent 计数', async () => {
  const { tracker, transport } = make();
  tracker.event('takeover.start', { node: 'qa' });
  tracker.event('takeover.confirm_done', { node: 'qa', elapsed_bucket: '5_30m' });
  await tracker.flush();
  assert.equal(transport.sent.length, 2);
  assert.equal(tracker.snapshot().sent, 2);
  assert.equal(tracker.snapshot().pending, 0);
});

test('坏事件名不进队列，也不影响后续正常事件', () => {
  const { tracker } = make();
  tracker.event('NOT VALID');
  assert.equal(tracker.pageview('grape.chat'), true);
  assert.equal(tracker.snapshot().pending, 1);
});

test('isValidName 边界', () => {
  assert.equal(isValidName('takeover.start'), true);
  assert.equal(isValidName('a'), false);
  assert.equal(isValidName('Takeover.start'), false);
  assert.equal(isValidName('x'.repeat(70)), false);
});

test('心跳：带上客户端自计数，节流生效，无数据不发', async () => {
  let t = 1000;
  const { tracker } = make({ now: () => t });
  assert.equal(tracker.heartbeat(true), false, '没有数据时不应发心跳');

  tracker.pageview('grape.panel.live');
  tracker.event('takeover.start', { node: 'qa' });
  assert.equal(tracker.heartbeat(), true, '首次心跳应发出');

  const hb = tracker.queue.find((e) => e.name === 'sys.heartbeat');
  assert.ok(hb, '队列里应有心跳事件');
  assert.equal(hb.type, 'sys');
  assert.equal(hb.props.local_pv, 1);
  assert.equal(hb.props.local_events, 1);
  assert.equal(hb.props.dropped, 0);

  assert.equal(tracker.heartbeat(), false, '5 分钟内不应重复发');
  t += 5 * 60 * 1000 + 1;
  assert.equal(tracker.heartbeat(), true, '超过最小间隔应再发一次');
});

test('repoRef：写到信封级 repo_ref，形状非法则丢弃', () => {
  const { tracker } = make();
  assert.equal(tracker.event('takeover.start', { node: 'qa' }, { repoRef: 'developer_ch/hello-flask' }), true);
  const ok = tracker.queue.find((e) => e.name === 'takeover.start');
  assert.equal(ok.repo_ref, 'developer_ch/hello-flask', 'repoRef 应落在信封（evt.repo_ref），不进 props');
  assert.equal(ok.props.repo_ref, undefined);

  // 非法形状（带协议 / 缺斜杠 / 段为空）不上报，避免服务端换码失败
  for (const bad of ['https://gitcode.com/a/b', 'noslash', 'a/', '/b', 'a b/c']) {
    tracker.event('takeover.start', { node: 'qa' }, { repoRef: bad });
  }
  const withRef = tracker.queue.filter((e) => e.name === 'takeover.start' && e.repo_ref !== undefined);
  assert.equal(withRef.length, 1, '只有合法的那一条带 repo_ref');
});

test('shutdown 前会强制发一次心跳', async () => {
  const { tracker, transport } = make();
  tracker.pageview('grape.chat');
  await tracker.shutdown();
  const names = transport.sent.map((e) => e.name);
  assert.ok(names.includes('grape.chat'));
  assert.ok(names.includes('sys.heartbeat'), 'shutdown 应补发心跳');
});