/**
 * 回归：grape_get_repo_project_info 的仓库名参数映射（Issue #78）。
 *
 * 症状：调用方传 { owner, repo_name } 时，工具只读 args.repo（undefined），
 * 拼出 `--repo undefined`，CLI 返回 403 `Repository <owner>/undefined is not hosted`。
 *
 * 测试 seam：`lib/tools/repos.js#createRepoTools` 产出的工具定义（schema + execute），
 * 用探针脚本充当 CLI 可执行文件，捕获实际传入的 argv，验证：
 *   - repo_name / repo 两条映射路径都生成 `--repo <正确仓库名>`
 *   - repo 优先于 repo_name
 *   - 仓库名缺失/空串时前置报错且不发起 CLI 调用
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createRepoTools } from '../lib/tools/repos.js'

const CLI_CONFIG = {
  bin: 'grape',
  baseUrl: 'https://grape.example.com',
  token: 'grape_test_token_placeholder',
  timeout: 30,
}

function getTool() {
  const tools = createRepoTools(CLI_CONFIG)
  const tool = tools.find((t) => t.name === 'grape_get_repo_project_info')
  assert.ok(tool, 'grape_get_repo_project_info 必须仍注册（工具名是对外契约）')
  return tool
}

/** 造一个探针 CLI：把收到的 argv 逐行写入日志文件，并输出空 JSON 对象 */
function makeProbe() {
  const dir = mkdtempSync(join(tmpdir(), 'grape-probe-'))
  const log = join(dir, 'argv.log')
  const bin = join(dir, 'probe-cli.sh')
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nprintf '{}\\n'\n`)
  chmodSync(bin, 0o755)
  return {
    config: { ...CLI_CONFIG, bin },
    readArgs() {
      if (!existsSync(log)) return null
      return readFileSync(log, 'utf8').split('\n').filter((l) => l !== '')
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const signal = new AbortController().signal

test('schema：owner 必填，repo 与 repo_name 均可传（兼容既有 repo 调用）', () => {
  const tool = getTool()
  const props = tool.parameters.properties

  assert.equal(props.owner?.type, 'string')
  assert.equal(props.repo?.type, 'string', '必须声明 repo 参数（既有调用兼容）')
  assert.equal(props.repo_name?.type, 'string', '必须声明 repo_name 参数（复现场景入参）')
  assert.ok(tool.parameters.required.includes('owner'), 'owner 仍必填')
  assert.equal(
    tool.parameters.required.includes('repo') && tool.parameters.required.includes('repo_name'),
    false,
    'repo 与 repo_name 不应同时必填（二者为同一语义的别名）',
  )
})

test('传 { owner, repo_name } 生成 --repo <repo_name>，不出现 undefined', async () => {
  const probe = makeProbe()
  try {
    const tool = createRepoTools({
      ...CLI_CONFIG,
      bin: probe.config.bin,
    }).find((t) => t.name === 'grape_get_repo_project_info')
    await tool.execute({ owner: 'acme', repo_name: 'demo-repo' }, { signal })

    const argv = probe.readArgs()
    assert.ok(argv, '必须实际调用 CLI')
    const idx = argv.indexOf('--repo')
    assert.ok(idx >= 0, '必须传入 --repo')
    assert.equal(argv[idx + 1], 'demo-repo', ' --repo 必须是传入的 repo_name')
    assert.equal(argv.includes('undefined'), false, 'argv 不得出现字面量 undefined')
  } finally {
    probe.cleanup()
  }
})

test('传 { owner, repo } 生成 --repo <repo>（既有调用保持兼容）', async () => {
  const probe = makeProbe()
  try {
    const tool = createRepoTools({
      ...CLI_CONFIG,
      bin: probe.config.bin,
    }).find((t) => t.name === 'grape_get_repo_project_info')
    await tool.execute({ owner: 'acme', repo: 'legacy-repo' }, { signal })

    const argv = probe.readArgs()
    assert.ok(argv, '必须实际调用 CLI')
    const idx = argv.indexOf('--repo')
    assert.equal(argv[idx + 1], 'legacy-repo')
    assert.equal(argv.includes('undefined'), false, 'argv 不得出现字面量 undefined')
  } finally {
    probe.cleanup()
  }
})

test('同时传 repo 与 repo_name 时 repo 优先', async () => {
  const probe = makeProbe()
  try {
    const tool = createRepoTools({
      ...CLI_CONFIG,
      bin: probe.config.bin,
    }).find((t) => t.name === 'grape_get_repo_project_info')
    await tool.execute({ owner: 'acme', repo: 'primary', repo_name: 'alias' }, { signal })

    const argv = probe.readArgs()
    assert.ok(argv)
    assert.equal(argv[argv.indexOf('--repo') + 1], 'primary')
  } finally {
    probe.cleanup()
  }
})

test('repo 为空串时回落 repo_name（不把空值拼进 --repo）', async () => {
  const probe = makeProbe()
  try {
    const tool = createRepoTools({
      ...CLI_CONFIG,
      bin: probe.config.bin,
    }).find((t) => t.name === 'grape_get_repo_project_info')
    await tool.execute({ owner: 'acme', repo: '', repo_name: 'fallback' }, { signal })

    const argv = probe.readArgs()
    assert.ok(argv)
    assert.equal(argv[argv.indexOf('--repo') + 1], 'fallback')
  } finally {
    probe.cleanup()
  }
})

test('仓库名缺失时前置报明确错误，不执行 CLI（无 undefined 调用）', async () => {
  const probe = makeProbe()
  try {
    const tool = createRepoTools({
      ...CLI_CONFIG,
      bin: probe.config.bin,
    }).find((t) => t.name === 'grape_get_repo_project_info')
    await assert.rejects(
      () => tool.execute({ owner: 'acme' }, { signal }),
      (err) => {
        assert.match(String(err?.message ?? err), /repo|仓库名|repository/i)
        assert.equal(/undefined is not hosted/.test(String(err?.message ?? err)), false)
        return true
      },
    )
    assert.equal(probe.readArgs(), null, '仓库名缺失时不得发起 CLI 调用')
  } finally {
    probe.cleanup()
  }
})

test('仓库名为空串/空白时前置报错，不执行 CLI', async () => {
  for (const args of [
    { owner: 'acme', repo: '' },
    { owner: 'acme', repo: '   ' },
    { owner: 'acme', repo_name: '' },
    { owner: 'acme', repo_name: '  ' },
    { owner: 'acme', repo: '', repo_name: '' },
  ]) {
    const probe = makeProbe()
    try {
      const tool = createRepoTools({
        ...CLI_CONFIG,
        bin: probe.config.bin,
      }).find((t) => t.name === 'grape_get_repo_project_info')
      await assert.rejects(
        () => tool.execute(args, { signal }),
        /repo|仓库名|repository/i,
        `空值入参应报错: ${JSON.stringify(args)}`,
      )
      assert.equal(probe.readArgs(), null, `空值入参不得发起 CLI 调用: ${JSON.stringify(args)}`)
    } finally {
      probe.cleanup()
    }
  }
})