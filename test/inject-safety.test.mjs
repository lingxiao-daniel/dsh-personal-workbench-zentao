/**
 * 回归测试：宿主服务属性访问必须受保护（DSH 0.3.0 inject 限制）。
 *
 * 真实故障（2026-12-17，升级到 0.3.0-rc.3 后）：
 *   面板白屏，日志：`cannot get property "uiSession.sessionStatus" without inject`
 *   `[renderer.client] slot.crashed {"slot":"main"}`
 *
 * 机制（cordis createTraceable 的 get 陷阱）：
 *   服务对象声明了 associate（如 uiSession），读取它上面任意属性时会被
 *   重定向成对复合属性 `uiSession.<prop>` 的访问；而复合属性必须在插件的
 *   inject 里声明过，否则抛错。
 *
 * 我的代码用 `ctx.get('uiSession')` 拿句柄（这一步安全），但随后
 * `UI_SESSION?.sessionStatus` **在 useEffect 顶层、try 之外**执行 → 抛错
 * → React 卸载 → 整个 main slot 崩溃。
 *
 * 修法：统一走 readServiceChild()，内部 try 兜住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const rawSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')

/**
 * 剔除注释后的源码。
 *
 * 断言"不得出现某写法"时必须先去掉注释 —— 我的修复注释里**故意**引用了
 * 旧写法做说明（"原先 `for (const handle of [UI_SESSION?.sessionStatus...`"），
 * 不剔除就会把说明文字当成违规代码（初版测试就这样误报了两条）。
 */
const src = rawSrc
  .replace(/\/\*[\s\S]*?\*\//g, '')   // 块注释
  .replace(/(^|[^:])\/\/.*$/gm, '$1') // 行注释（避开 http:// 这类）

test('readServiceChild 存在且真的兜住异常', () => {
  const i = src.indexOf('function readServiceChild(')
  assert.ok(i >= 0, '应有 readServiceChild 定义')
  const body = src.slice(i, i + 700)
  assert.match(body, /service\[name\]/, '应通过下标读取子属性')
  assert.match(body, /catch\s*\{/, '必须有 catch 兜住代理抛出的 inject 错误')
  assert.match(body, /return null/, '失败应降级为 null 而不是抛出')
})

test('会话快照读取不再直接访问服务属性', () => {
  const seg = src.slice(src.indexOf('function readSessionSnapshot('), src.indexOf('function useLiveSessionStates('))
  assert.ok(seg.length > 0, '未找到 readSessionSnapshot')
  // 关键：不得出现 UI_SESSION.sessionStatus / SESSIONS.list 这种直接访问
  assert.doesNotMatch(seg, /UI_SESSION\s*\??\.\s*sessionStatus/, '不得直接访问 UI_SESSION.sessionStatus')
  assert.doesNotMatch(seg, /SESSIONS\s*\??\.\s*list/, '不得直接访问 SESSIONS.list')
  assert.match(seg, /readServiceChild\(UI_SESSION, 'sessionStatus'\)/, '应走 readServiceChild 取 uiSession.sessionStatus')
  assert.match(seg, /readServiceChild\(SESSIONS, 'list'\)/, '应走 readServiceChild 取 sessions.list')
})

test('useEffect 里的订阅句柄获取也在保护内（这是原本的崩溃点）', () => {
  // 原崩溃写法：`for (const handle of [UI_SESSION?.sessionStatus, SESSIONS?.list])`
  // 写在 useEffect 顶层、try 之外 —— 一抛错整个 main slot 就崩。
  const handlesAt = src.indexOf('const handles = [')
  assert.ok(handlesAt > 0, '应先把句柄收集到 handles（而不是在 for 里直接取属性）')
  const window = src.slice(handlesAt, handlesAt + 400)
  assert.match(window, /readServiceChild\(UI_SESSION, 'sessionStatus'\)/, '句柄获取必须走 readServiceChild')
  assert.match(window, /readServiceChild\(SESSIONS, 'list'\)/, '句柄获取必须走 readServiceChild')
  // 反证：原崩溃写法必须已消失
  assert.doesNotMatch(src, /for \(const handle of \[UI_SESSION\?\.sessionStatus/, '原崩溃写法必须已移除')
})

test('注入声明只含必需项（增强服务不写进 inject）', () => {
  // 设计取舍：会话联动是"增强"，写进 inject 就意味着宿主没装这些插件时面板不激活。
  // 所以 uiSession / sessions / uiWorkspace 必须留在 inject 之外，靠运行时降级。
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))
  const inject = pkg.dsh?.client?.inject ?? []
  for (const name of ['uiSession', 'sessions', 'uiWorkspace']) {
    assert.ok(
      !inject.includes(name),
      `${name} 不应写进 dsh.client.inject —— 它是增强能力，写进去会让精简宿主下面板直接不加载`,
    )
  }
  assert.ok(inject.length > 0, '至少有 locale/layout 这类必需依赖')
})
