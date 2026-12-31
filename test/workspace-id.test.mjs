/**
 * 「转为会话」的工作区 id 匹配测试。
 *
 * 真实故障（2026-12-17，DSH 0.3.0-rc.3）：
 *   点「创建会话」提示「当前环境无法新建会话，已把上下文复制到剪贴板」。
 *
 * 根因：传给 DSH 的**工作区标识字段错了**。
 *   `uiWorkspace.startSession(workspaceId)` / `connectWorkspace(workspaceId)` 内部按
 *     items.find(item => item.workspaceId === x)
 *   匹配工作区；而我的 `/workspaces` 路由走 Host 的 `ctx.workspaceRegistry`，
 *   那里的实体只有 `id`（`constructor(host, id, record)`），**没有 workspaceId**。
 *
 *   于是传 `id` → find 匹配不到 → 抛 `unknown workspace <id>`
 *   → 被 catch 吞掉 → 界面降级成"无法新建会话"。
 *   症状像是"环境不支持"，实际只是字段不对。
 *
 * 修法：客户端优先从 `workspaces` 服务（其 items 带 workspaceId）取列表；
 * Host 路由也补上 workspaceId 字段作为回落。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const rawClient = readFileSync(join(here, '..', 'client.js'), 'utf8')
const rawIndex = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** 剔除注释后再断言（修复注释里会引用旧写法做说明）。 */
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const client = strip(rawClient)
const index = strip(rawIndex)

test('Host 的 listWorkspaces 同时返回 id 与 workspaceId', () => {
  // Host registry 的实体只有 id，但接口层必须补 workspaceId 给客户端用。
  const i = index.indexOf('async function listWorkspaces')
  assert.ok(i >= 0, '未找到 listWorkspaces')
  const body = index.slice(i, i + 2200)
  assert.match(body, /id:\s*String\(workspace\.id\)/, '应返回 id')
  assert.match(
    body,
    /workspaceId:\s*String\(workspace\.workspaceId \?\? workspace\.id\)/,
    '应返回 workspaceId（缺失时回落到 id）',
  )
})

test('Host 新建工作区的响应也带 workspaceId', () => {
  // POST /workspaces 返回的 entry 若缺 workspaceId，新建后立刻选中就会失败。
  const i = index.indexOf("registry.create(path)")
  assert.ok(i >= 0, '未找到 registry.create')
  const body = index.slice(i, i + 700)
  assert.match(body, /workspaceId:\s*String\(workspace\.workspaceId \?\? workspace\.id\)/, 'POST 响应也应带 workspaceId')
})

test('客户端优先从 workspaces 服务取列表（items 才带 workspaceId）', () => {
  // Host registry 的实体没有 workspaceId；客户端服务的 items 才有。
  const i = client.indexOf("readServiceChild(WORKSPACES, 'list')")
  assert.ok(i >= 0, '应从客户端 workspaces 服务读 list')
  const body = client.slice(Math.max(0, i - 400), i + 900)
  assert.match(body, /getSnapshot/, '应调用 getSnapshot 取快照')
  assert.match(body, /snap\?\.items/, '应读 items')
  assert.match(body, /workspaceId/, '应取 workspaceId')
})

test('选中值取 workspaceId 而不是 Host registry 的 id', () => {
  // 三处 setSelected 都必须用 workspaceId。
  const calls = [...client.matchAll(/setSelected\(([^)]{0,120})\)/g)].map((m) => m[1].trim())
  assert.ok(calls.length >= 3, `应有三处 setSelected，实际 ${calls.length}`)
  for (const expr of calls) {
    assert.match(expr, /workspaceId/, `setSelected 必须用 workspaceId，实际: ${expr}`)
  }
})

test('startSession / connectWorkspace 收到的是 workspaceId', () => {
  // selected 的状态语义必须是 workspaceId，两处调用直接用它。
  const start = client.match(/UI_WORKSPACE\.startSession\(([^)]{0,120})\)/)
  assert.ok(start, '未找到 startSession 调用')
  assert.match(start[1], /selected/, 'startSession 应传 selected')

  const connect = client.match(/UI_WORKSPACE\.connectWorkspace\(([^)]{0,80})\)/)
  assert.ok(connect, '未找到 connectWorkspace 调用')
  assert.match(connect[1], /selected/, 'connectWorkspace 应传 selected')
})

test('WORKSPACES 服务句柄真的被接线（不是恒 null）', () => {
  // 曾经的坑：变量声明了但从未赋值，于是所有 readServiceChild(WORKSPACES, ...) 恒 null。
  assert.match(client, /let WORKSPACES = null/, '应有声明')
  assert.match(client, /WORKSPACES = lookupService\('workspaces'\)/, '必须有赋值，否则恒为 null')
})

test('DSH 0.4 工作区存储域 v3：不再用 workspace.path / workspace.status()', () => {
  // 0.4.0 起 Workspace 实体改为持有 environment：path 与 status() 均被移除，
  // 主目录只能从 registry.environments.mainDirectory(defaultEnvironmentId) 读。
  // 一旦有人把旧写法写回来，这里就红——比等到「转为会话」列表坏掉才发现便宜得多。
  assert.doesNotMatch(index, /workspace\.status\s*\(/, 'workspace.status() 在 0.4 已移除')
  assert.doesNotMatch(index, /workspace\.path\b/, 'workspace.path 在 0.4 已移除')
  assert.match(index, /workspaceMainDirectory\s*\(/, '应通过 workspaceMainDirectory helper 读主目录')
  assert.match(
    index,
    /environments\?\.mainDirectory\?\.\(/,
    '应走 registry.environments.mainDirectory(defaultEnvironmentId)',
  )
})

test('engines.dsh 放行 0.4 线、挡住 0.3 与 0.5', () => {
  // 升级到 0.4.0-rc.1 后，旧的 `>=0.2.2-rc.5 <0.4.0-0` 会把新 Desktop 拒载，
  // 症状是左侧栏插件面板整块消失（bundle 被 incompatible-version 拦掉）。
  const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))
  const range = manifest?.engines?.dsh
  assert.ok(typeof range === 'string' && range !== '', 'package.json 应声明 engines.dsh')
  assert.doesNotMatch(range, /<\s*0\.4\.0-0/, '不能再用上界挡住 0.4 线')
  assert.match(range, /0\.4\.0-rc\.1/, '下界应精确拷当前运行版本（含 prerelease 后缀）')
})
