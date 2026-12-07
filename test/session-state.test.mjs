/**
 * 会话状态联动测试（批次 2 / P1-3）。
 *
 * 这是本批次**最容易悄悄写错**的一段：把 DSH 的几份快照揉成一个状态，
 * 边界全是"有没有会话 / 归档了没 / 跑完没 / 在等人吗"。所以全部走**真实源码**
 * （从 client.js 里切出函数体执行），而不是在这里抄一份实现——
 * 抄一份的实现即使全绿也证明不了线上代码对。
 *
 * 重点锁住一条**产品级约定**：
 *   **绝不把「不 running」当成「已完成」。**
 * 手动停止 / 报错中断 / 输出截断 / 跑完待验收，在 `running=false` 上长得一模一样。
 * 没有 completionUnread 时只能收敛成 `ended`（已结束），
 * 绝不能显示成 `done`（已结束·待你核对）或暗示"AI 干完了"。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 从源码里按起止标记切一段（保证测的是真实实现）。 */
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return source.slice(start, end)
}

/**
 * 把 client.js 里的会话状态判定层整段取出，在 Node 里执行。
 *
 * 切的范围：从 `LIVE_STATE_RANK` 一直到 `useLiveSessionStates` 之前，
 * 覆盖常量 + liveSortWeight + readFrom / isArchived / resolveLiveState /
 * resolveSessionState（**必须整段切**：这些常量分散在 liveSortWeight 前后，
 * 切窄了就会像第一次那样 `ReferenceError: ASK_KIND_KEYS is not defined`）。
 * 这些函数只依赖 `C`，而 `C` 只在渲染里用，所以桩成最小对象即可。
 */
function buildLiveLayer() {
  const block = slice('const LIVE_STATE_RANK =', 'function readSessionSnapshot')
  const code = `
    const C = { brand: 'brand', sub: 'sub', dim: 'dim' }
    ${block}
    return { LIVE_STATE_RANK, ASK_KIND_KEYS, LIVE_STATE_KEYS, LIVE_STATE_COLORS,
             resolveLiveState, readFrom, isArchived, resolveSessionState, liveSortWeight }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)()
}

// ---------- resolveLiveState：纯判定 ----------

test('状态判定：running 为真 → running', () => {
  const L = buildLiveLayer()
  assert.equal(L.resolveLiveState({ running: true }), 'running')
})

test('状态判定：在等用户回答 → ask（优先级高于 running）', () => {
  const L = buildLiveLayer()
  // 审批/方案确认时 turn 往往仍在跑，但"球在用户这边"必须优先表达出来。
  assert.equal(L.resolveLiveState({ running: true, pendingInteraction: { kind: 'approval' } }), 'ask')
  assert.equal(L.resolveLiveState({ running: false, pendingInteraction: { kind: 'question' } }), 'ask')
  assert.equal(L.resolveLiveState({ running: false, pendingInteraction: { kind: 'plan-review' } }), 'ask')
})

test('状态判定：空/畸形的 pendingInteraction 不算在等用户', () => {
  const L = buildLiveLayer()
  // 没有挂运行态时，这些都应落回 ended，而不是被误判成 ask。
  assert.equal(L.resolveLiveState({ pendingInteraction: null }), 'ended')
  assert.equal(L.resolveLiveState({ pendingInteraction: {} }), 'ended')
  assert.equal(L.resolveLiveState({ pendingInteraction: { kind: '' } }), 'ended')
  assert.equal(L.resolveLiveState({ pendingInteraction: { kind: 123 } }), 'ended')
  assert.equal(L.resolveLiveState({}), 'ended')
  assert.equal(L.resolveLiveState(), 'ended')
})

test('状态判定：跑完且用户没看过 → done（待你核对）', () => {
  const L = buildLiveLayer()
  assert.equal(L.resolveLiveState({ running: false, completionUnread: true }), 'done')
})

test('【关键】状态判定：不 running 且没有"未读完成"提醒 → ended，绝不报 done', () => {
  const L = buildLiveLayer()
  // 手动停止 / 报错中断 / 输出截断 / 跑完已看过，这四种在 running=false 上完全一样。
  // 没有更细的信号时只能收敛成 ended —— 不能替用户宣布"AI 干完了"。
  assert.equal(L.resolveLiveState({ running: false }), 'ended')
  assert.equal(L.resolveLiveState({ running: false, completionUnread: false }), 'ended')
  // 明确断言它与 done 不同（这是本条测试真正要守的东西）。
  assert.notEqual(L.resolveLiveState({ running: false }), 'done')
})

test('状态判定：已归档优先于一切（归档的会话不报"处理中"催用户）', () => {
  const L = buildLiveLayer()
  assert.equal(L.resolveLiveState({ archived: true }), 'archived')
  assert.equal(L.resolveLiveState({ archived: true, running: true }), 'archived')
  assert.equal(L.resolveLiveState({ archived: true, pendingInteraction: { kind: 'approval' } }), 'archived')
  assert.equal(L.resolveLiveState({ archived: true, completionUnread: true }), 'archived')
})

// ---------- resolveSessionState：接线层（Map / 对象两种形状） ----------

test('接线：statuses 是 Map、byId 是普通对象，两种形状都要认', () => {
  const L = buildLiveLayer()
  const statuses = new Map([['s1', { running: true, pendingInteraction: null, completionUnread: false }]])
  const byId = { s1: { running: true }, s2: { running: false } }
  assert.equal(L.resolveSessionState({ statuses, byId }, 's1').state, 'running')
  // s2 只在 byId 里，也必须能解析（uiSession 可能还没有它的状态）。
  assert.equal(L.resolveSessionState({ statuses, byId }, 's2').state, 'ended')
})

test('接线：statuses 用普通对象（非 Map）也能读', () => {
  const L = buildLiveLayer()
  const statuses = { s1: { running: true, completionUnread: false } }
  assert.equal(L.resolveSessionState({ statuses }, 's1').state, 'running')
})

test('接线：两份快照都查不到该会话 → null（不撒谎说它"已结束"）', () => {
  const L = buildLiveLayer()
  const statuses = new Map([['other', { running: true }]])
  const byId = { other: { running: true } }
  // 会话已被删除：返回 null 让调用方不渲染徽标；返回 ended 会让人以为它好好结束了。
  assert.equal(L.resolveSessionState({ statuses, byId }, 'missing'), null)
  assert.equal(L.resolveSessionState({}, 's1'), null)
  assert.equal(L.resolveSessionState({ statuses, byId }, ''), null)
})

test('接线：归档集合支持 Set / 数组 / 对象三种形状', () => {
  const L = buildLiveLayer()
  const byId = { s1: { running: false } }
  assert.equal(L.resolveSessionState({ byId, archivedIds: new Set(['s1']) }, 's1').state, 'archived')
  assert.equal(L.resolveSessionState({ byId, archivedIds: ['s1'] }, 's1').state, 'archived')
  assert.equal(L.resolveSessionState({ byId, archivedIds: { s1: true } }, 's1').state, 'archived')
  assert.equal(L.resolveSessionState({ byId, archivedIds: new Set(['s2']) }, 's1').state, 'ended')
  // 归档集缺失不等于"全都归档"。
  assert.equal(L.resolveSessionState({ byId, archivedIds: null }, 's1').state, 'ended')
})

test('接线：pendingKind 只在 ask 时透出，并保留细分类型', () => {
  const L = buildLiveLayer()
  const statuses = new Map([['s1', { running: true, pendingInteraction: { kind: 'plan-review' } }]])
  const resolved = L.resolveSessionState({ statuses }, 's1')
  assert.equal(resolved.state, 'ask')
  assert.equal(resolved.pendingKind, 'plan-review', '细分类型要能给到 UI 选文案')
  // 非 ask 时不带 pendingKind（避免渲染层误用）。
  const running = L.resolveSessionState({ statuses: new Map([['s2', { running: true }]]) }, 's2')
  assert.equal(running.pendingKind, '')
})

test('接线：快照读取抛异常时不崩（宿主实现变了也要能降级）', () => {
  const L = buildLiveLayer()
  const hostile = {
    get() {
      throw new Error('boom')
    },
  }
  assert.doesNotThrow(() => L.resolveSessionState({ statuses: hostile, byId: hostile }, 's1'))
  assert.equal(L.resolveSessionState({ statuses: hostile, byId: hostile }, 's1'), null)
  assert.equal(L.isArchived(hostile, 's1'), false)
})

// ---------- 排序权重 ----------

test('排序：只有 ask 被提前，其他状态一律不插队', () => {
  const L = buildLiveLayer()
  assert.equal(L.liveSortWeight({ state: 'ask' }), 0, '等你决策应排最前')
  // 其余全部返回同一个权重：这样排序只做"两段式"，组内完全保留原有风险序。
  for (const state of ['running', 'done', 'ended', 'archived']) {
    assert.equal(L.liveSortWeight({ state }), 1, `${state} 不该插队`)
  }
  assert.equal(L.liveSortWeight(undefined), 1, '没有会话的条目保持原序')
  assert.equal(L.liveSortWeight(null), 1)
  assert.equal(L.liveSortWeight({}), 1)
})

test('排序不变量：一条 P0 逾期缺陷不会被"正在跑"的低优先任务挤到后面', () => {
  const L = buildLiveLayer()
  // 这正是"不把 running 塞进排序关键字"要保护的东西。
  const runningLow = L.liveSortWeight({ state: 'running' })
  const plainCritical = L.liveSortWeight(undefined)
  assert.equal(runningLow, plainCritical, 'running 与无关联必须同权，风险序才不会被破坏')
})

// ---------- 渲染层接线 ----------

test('徽标：无关联会话时不渲染（不给每条都加噪音）', () => {
  const badge = slice('function LiveBadge(', 'const REFRESH = {')
  assert.match(badge, /if \(!live \|\| typeof live\.state !== 'string'\) return null/, '无状态必须返回 null')
})

test('徽标：ask 与 running 带动画，结束/归档不动（不抢注意力）', () => {
  const badge = slice('function LiveBadge(', 'const REFRESH = {')
  assert.match(badge, /live\.state === 'ask' \|\| live\.state === 'running'/, '只有这两种带动画')
  assert.match(badge, /zt-live-pulse/, '呼吸动画的类名')
})

test('i18n：新增的会话状态文案中英文都齐', () => {
  for (const key of ['live.ask', 'live.running', 'live.done', 'live.ended', 'live.archived']) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
  for (const key of ['live.ask.approval', 'live.ask.planReview', 'live.ask.question']) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
})

test('服务取用一律走 lookupService，不写进 inject（缺了要能降级）', () => {
  // 会话联动是**增强**：精简宿主里没有 sessions/uiSession 时，面板必须照常可用。
  // 写进 inject 就变成"服务不在就不激活本插件"，那是错的。
  assert.match(source, /inject: \['slots', 'locale'\]/, 'inject 不应包含会话服务')
  assert.match(source, /SESSIONS = lookupService\('sessions'\)/)
  assert.match(source, /UI_SESSION = lookupService\('uiSession'\)/)
  assert.match(source, /UI_WORKSPACE = lookupService\('uiWorkspace'\)/)
})

test('实时状态靠订阅而非轮询（宿主推变化，不设 setInterval）', () => {
  const hook = slice('function useLiveSessionStates(', 'function LiveBadge(')
  assert.match(hook, /handle\.subscribe\(bump\)/, '要订阅 sessionStatus / list')
  assert.doesNotMatch(hook, /setInterval/, '不应轮询')
})

test('转为会话：先 connectWorkspace 拿 sessionId，再 startSession 打开它', () => {
  const modal = slice('function SessionModal(', '/** 新建按钮：弹窗填必填字段后提交。 */')
  // startSession 返回 void，拿不到 id；必须靠先 connectWorkspace 解析出 blank。
  assert.match(modal, /await UI_WORKSPACE\.connectWorkspace\(selected\)/, '要 await 拿到 sessionId')
  assert.match(modal, /UI_WORKSPACE\.startSession\(selected === '' \? undefined : selected/, '仍由 startSession 打开')
  // 回写关联失败不能阻断创建。
  assert.match(modal, /await api\('\/session-links', \{/, '要回写关联')
  // 关联写失败必须被吞掉：用户已经跳去会话了，报错也回不来。
  assert.match(modal, /关联写失败：静默降级/, '失败要静默降级')
})
