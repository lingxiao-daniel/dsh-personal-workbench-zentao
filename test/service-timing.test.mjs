/**
 * 回归测试：宿主服务句柄的**取用时机**（2026-12-17「转为会话」永久失效）。
 *
 * 真实故障：升级到 DSH 0.3.0-rc.3 后点「创建会话」永远提示
 * 「当前环境无法新建会话，已把上下文复制到剪贴板」，重启无效。
 *
 * 机制：cordis 的 `ctx.get(name)` 默认 **strict=true**，见
 * `packages/cordis/src/reflect.ts`：
 *
 * ```ts
 * get(name: string, strict = true) {
 *   return getTraceable(this.ctx, this._getImpl(name, strict)?.value)
 * }
 * _getImpl(name, strict = true) {
 *   const impl = key && this.store[key]
 *   if (!impl) return
 *   if (strict && impl.ctx.fiber.state !== FiberState.ACTIVE) return
 *   return impl
 * }
 * ```
 *
 * 即：**提供该服务的 fiber 只要还没进 ACTIVE，就返回 undefined**。
 *
 * 本插件的 `apply()` 里一次性取句柄并缓存到 `UI_WORKSPACE` 等模块级变量。
 * 面板插件的 apply 与 ui-workspace 的激活顺序由宿主插件图决定，取早了就是
 * null，而且**再也不会重取** —— 于是功能永久不可用，重启也未必好。
 *
 * 修法（两层）：
 *   1. `lookupService` 加非 strict 兜底：`ctx.get(name, false)`；
 *   2. 真正的使用点（弹窗打开时 / 点「创建会话」时）重新 `bindServiceHandles()`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const rawSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')
const src = rawSrc
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')

/** 取某个函数/语句起点之后的一段源码，用于按段断言。 */
function slice(start, end, len = 6000) {
  const a = src.indexOf(start)
  assert.ok(a >= 0, `未找到起点：${start}`)
  const b = end === null ? a + len : src.indexOf(end, a)
  assert.ok(b > a, `未找到终点：${end}`)
  return src.slice(a, b)
}

test('lookupService 有非 strict 兜底（fiber 未 ACTIVE 时也能取到）', () => {
  const body = slice('function lookupService(', 'function bindServiceHandles(')
  // 主路径：strict 取一次
  assert.match(body, /HOST_CTX\?\.get\?\.\(name\)/, '应先按默认（strict）取一次')
  // 兜底：strict 拿不到时用 get(name, false)
  assert.match(
    body,
    /HOST_CTX\?\.get\?\.\(name,\s*false\)/,
    'strict 取不到时必须用 ctx.get(name, false) 再取一次 —— 否则 fiber 尚未 ACTIVE 就永久拿不到',
  )
})

test('有 bindServiceHandles()，且四个句柄都在里面统一重取', () => {
  const body = slice('function bindServiceHandles(', 'function describeServiceHandles(')
  for (const [variable, service] of [
    ['UI_WORKSPACE', 'uiWorkspace'],
    ['SESSIONS', 'sessions'],
    ['UI_SESSION', 'uiSession'],
    ['WORKSPACES', 'workspaces'],
  ]) {
    assert.match(
      body,
      new RegExp(`${variable} = lookupService\\('${service}'\\)`),
      `${variable} 应在 bindServiceHandles 里重新解析 ${service}`,
    )
  }
})

test('apply 改用 bindServiceHandles，不再逐个手工赋值', () => {
  const seg = slice('HOST_CTX = ctx', 'ctx.effect(() => {', 4000)
  assert.match(seg, /bindServiceHandles\(\)/, 'apply 应调用 bindServiceHandles()')
  // 反证：apply 段里不得再出现逐个 lookupService 赋值（那会绕过统一入口）
  assert.doesNotMatch(
    seg,
    /^\s*WORKSPACES = lookupService\('workspaces'\)/m,
    'WORKSPACES 不应在 apply 里单独赋值，应走 bindServiceHandles',
  )
})

test('「转为会话」弹窗打开时重绑服务（这是本次故障的直接修复点）', () => {
  const seg = slice('function SessionModal(', 'const create = () =>', 9000)
  assert.match(seg, /bindServiceHandles\(\)/, '弹窗打开（useEffect 内）应重新解析服务句柄')
})

test('点「创建会话」时再重绑一次', () => {
  const seg = slice('const create = () =>', 'const body = h(')
  assert.match(seg, /bindServiceHandles\(\)/, '创建前应重新解析服务句柄')
})

test('创建失败不再被吞成「已复制到剪贴板」', () => {
  const seg = slice('const create = () =>', 'const body = h(')
  // 原始错误消息必须交给 setError 显示
  assert.match(seg, /setError\(message\)/, '失败时必须把真实错误消息显示出来')
  // 剪贴板兜底文案只能作为补充提示（hint），不能顶替错误
  assert.match(seg, /setHint\(t\('session\.copied'\)\)/, '剪贴板文案应留在 hint')
  // 反证：不得再用 ui-workspace-unavailable 这个哨兵值去抹掉错误
  assert.doesNotMatch(
    seg,
    /ui-workspace-unavailable/,
    '不得再用 ui-workspace-unavailable 哨兵把错误信息吃掉',
  )
})

test('connectWorkspace 的失败不再被静默吞掉', () => {
  const seg = slice('const create = () =>', 'const body = h(')
  const at = seg.indexOf('connectWorkspace(selected)')
  assert.ok(at > 0, '应调用 connectWorkspace(selected)')
  // 调用点前后不得再包一个只打日志就吞掉的 catch
  const around = seg.slice(Math.max(0, at - 700), at + 300)
  assert.doesNotMatch(
    around,
    /catch \(connectErr\)/,
    'connectWorkspace 失败必须往上抛 —— 原先 catch 后退回 startSession 是双重静默',
  )
})

test('诊断代码已彻底移除', () => {
  assert.ok(!rawSrc.includes('PW-DIAG'), '临时诊断代码（PW-DIAG）必须清干净')
})

test('缺失服务时给出可诊断的说明，而不是空错误', () => {
  const seg = slice('const create = () =>', 'const body = h(')
  assert.match(seg, /session\.noService/, '服务缺失应有专门文案')
  assert.match(seg, /describeServiceHandles\(\)/, '应把各服务是否就绪一并显示')
  const desc = slice('function describeServiceHandles(', '\n    }', 800)
  for (const name of ['UI_WORKSPACE', 'WORKSPACES', 'SESSIONS', 'UI_SESSION']) {
    assert.ok(desc.includes(name), `describeServiceHandles 应报告 ${name} 的状态`)
  }
})
