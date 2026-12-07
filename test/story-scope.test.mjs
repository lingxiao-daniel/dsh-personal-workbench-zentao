/**
 * 需求「全生命周期跟踪」回归测试。
 *
 * 这一组锁的是本轮反馈的核心：
 *   1. **严格按创建人**：openedBy 必须真的等于当前账号（不用 assignedbyme——
 *      实测它的语义是"我最后编辑的"，与"我创建的"不符）。
 *   2. **纳入评审维度**：reviewer（数组！）/ reviewedBy 都算参与。
 *   3. **全生命周期**：已关闭的也要留，不能因状态被过滤掉。
 *   4. **转派不跟丢**：这是最关键的一条，也是最容易实现错的一条——
 *      转派后 assignedTo 变成别人，后续编辑/关闭还会覆盖 lastEditedBy/closedBy，
 *      所以必须靠动作历史 + 本地台账，字段筛选必然丢失（实测 13/13 全丢）。
 *   5. **失败不能伪装成"没有"**：拉取失败要 degraded，而不是静静返回空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchStore } from '../lib/workbench-store.mjs'
import {
  buildParticipation,
  toLedgerEntries,
  matchedDimensions,
  actionInvolvement,
  lifecyclePhase,
  needsMyAction,
  isDelegatedAway,
} from '../lib/story-scope.mjs'
import { ZentaoClient, isOwnedBy } from '../index.js'

const BASE = 'http://zentao.example/biz/api.php/v2'

function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-story-'))
  const store = new WorkbenchStore(join(dir, 'workbench.db')).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}

/**
 * 造一个只读假禅道。
 * 注意第三个参数是 **workbench store**（台账），与第二个凭据 store 不是一回事。
 */
function makeClient(t, handler, storeExtra = {}, workbench = undefined) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url)
    calls.push({ path: parsed.pathname.replace('/biz/api.php/v2', ''), query: parsed.searchParams })
    const result = handler(parsed, init)
    const status = result?.status ?? 200
    const body = status === 200 ? result.body : result.raw
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }
  t.after(() => {
    globalThis.fetch = original
  })
  const accountStore = {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw' }),
    ...storeExtra,
  }
  return { client: new ZentaoClient({}, accountStore, workbench), calls }
}

const loginBody = () => ({ status: 'success', token: 'tk', user: { account: 'me', realname: '我' } })
const pager = (recTotal) => ({ pager: { recTotal, recPerPage: 1000, pageID: 1, pageTotal: 1 } })

// ---------- 纯函数层 ----------

test('isOwnedBy：支持数组（需求的 reviewer 实测是数组）', () => {
  // 这是真实踩过的坑：早期实现只拆逗号串，遇到数组会整体字符串化后按逗号拆。
  assert.equal(isOwnedBy(['alice', 'me'], 'me'), true, '数组里命中当前账号')
  assert.equal(isOwnedBy(['alice', 'bob'], 'me'), false, '数组里没有当前账号')
  assert.equal(isOwnedBy([' me '], 'me'), true, '数组元素要 trim')
  assert.equal(isOwnedBy('a,me,b', 'me'), true, '逗号串仍然支持')
  assert.equal(isOwnedBy('me', ''), false, '空账号一律 false')
})

test('matchedDimensions：评审维度要能识别（reviewer 与 reviewedBy 语义不同）', () => {
  const story = {
    openedBy: 'other',
    assignedTo: 'me',
    reviewer: ['me', 'x'],       // 待我评审
    reviewedBy: ',me',            // 我评审过
    closedBy: '',
    lastEditedBy: 'other',
  }
  const dims = matchedDimensions(story, 'me', isOwnedBy)
  assert.deepEqual(dims.sort(), ['assignedTo', 'reviewedBy', 'reviewer'].sort(),
    '指派的、待我评审、我评审过的都要命中')
  assert.ok(!dims.includes('openedBy'), '不是创建人就不该算"我创建"')
})

test('actionInvolvement：转派识别（禅道动作码是 assigned，记录 actor + 新处理人）', () => {
  const actions = [
    { actor: 'other', action: 'opened' },
    { actor: 'me', action: 'assigned', extra: 'someoneelse' },
    { actor: 'other', action: 'closed' },
  ]
  const result = actionInvolvement(actions, 'me')
  assert.equal(result.mine, true, '历史里有我')
  assert.equal(result.assignedByMe, true, 'assigned 动作要能识别为"我转派过"')
  assert.equal(actionInvolvement(actions, 'nobody').mine, false)
  assert.equal(actionInvolvement([], 'me').mine, false)
})

test('lifecyclePhase：需求全生命周期阶段（closed 是终点）', () => {
  assert.equal(lifecyclePhase('draft').phase, 'draft')
  assert.equal(lifecyclePhase('reviewing').phase, 'review')
  assert.equal(lifecyclePhase('active').phase, 'active')
  assert.equal(lifecyclePhase('changing').phase, 'changing')
  assert.equal(lifecyclePhase('closed').closed, true, 'closed 必须标记为已结束')
  assert.equal(lifecyclePhase('active').closed, false, '未关闭不能算结束')
  assert.equal(lifecyclePhase('').phase, 'unknown')
})

/**
 * 「未关闭」视图 = 还需要我处理的。
 *
 * 用户确认：转派出去的收进「全部」里。
 * 转派在禅道里就是「指派」动作，转派后 assignedTo 已是别人 —— 球不在我手上，不该算我的待办。
 */
test('needsMyAction：只有「处理人是我」或「待我评审」才算需要我处理', () => {
  const own = (story) => needsMyAction(story, 'me', isOwnedBy)

  // 需要我处理：
  assert.equal(own({ status: 'active', assignedTo: 'me' }), true, '指派给我 → 我做')
  assert.equal(own({ status: 'reviewing', reviewer: ['me', 'x'] }), true, '待我评审 → 我做（reviewer 是数组）')

  // 不需要我处理（球已不在我手上）——这些正是"我参与过但不必我做"：
  assert.equal(own({ status: 'active', openedBy: 'me', assignedTo: 'other' }), false,
    '我创建但已转派给别人 → 不算我的待办')
  assert.equal(own({ status: 'active', reviewedBy: ',me' }), false, '我已评审完 → 不算待办')
  assert.equal(own({ status: 'active', lastEditedBy: 'me' }), false, '只是我编辑过 → 不算待办')
  assert.equal(own({ status: 'active', closedBy: 'me' }), false, '我关闭的（若未关闭状态矛盾）→ 不算待办')

  // 已关闭一律不需要我处理，哪怕处理人还写着我的名字。
  assert.equal(own({ status: 'closed', assignedTo: 'me' }), false, '已关闭就不再需要我处理')
  assert.equal(own({ status: 'active', assignedTo: 'someoneelse' }), false, '不相关的不算')
})

test('isDelegatedAway：与 needsMyAction 互补，转出的都要能标出来', () => {
  const delegated = (story) => isDelegatedAway(story, 'me', isOwnedBy)
  assert.equal(delegated({ status: 'active', openedBy: 'me', assignedTo: 'other' }), true, '我转出的')
  assert.equal(delegated({ status: 'closed', assignedTo: 'me' }), true, '已关闭的')
  assert.equal(delegated({ status: 'active', assignedTo: 'me' }), false, '要我做的不算转出')
})

test('buildParticipation：字段命中 + 动作确认 + 台账三层合并', () => {
  const stories = [
    { id: 1, openedBy: 'me', status: 'active', title: '我创建' },
    { id: 2, assignedTo: 'me', status: 'closed', title: '指派给我（已关闭）' },
    { id: 3, assignedTo: 'other', status: 'closed', title: '我转派出去的' },
    { id: 4, openedBy: 'other', assignedTo: 'other', status: 'active', title: '与我无关' },
  ]
  const ledger = [{ id: 3, reason: 'action', dimensions: 'assigned', lastStatus: 'closed' }]
  const result = buildParticipation({
    account: 'me',
    stories,
    ledger,
    isOwned: isOwnedBy,
    // 动作历史确认：#3 是我转派出去的（字段里已经没有我）。
    actionResults: { 3: { mine: true, assignedByMe: true } },
  })
  const ids = [...result.entries.keys()].sort((a, b) => a - b)
  assert.deepEqual(ids, [1, 2, 3], '应含我创建、指派给我、以及我转派过的；不含无关的 #4')
  assert.equal(result.entries.get(1).reason, 'field')
  assert.equal(result.entries.get(3).reason, 'action', '动作确认优先于字段')
  assert.ok(result.entries.get(3).dimensions.includes('assigned'), '要标出"我转派过"')
  // 已关闭的 #2 必须在，否则"跟踪到关闭"无从谈起。
  assert.ok(ids.includes(2), '已关闭但指派给我的需求必须保留（全生命周期）')
})

test('buildParticipation：台账里的需求即使本轮池里没有也要保留', () => {
  const result = buildParticipation({
    account: 'me',
    stories: [],
    ledger: [{ id: 999, reason: 'action', dimensions: 'assigned', lastStatus: 'closed' }],
    isOwned: isOwnedBy,
    actionResults: {},
  })
  assert.ok(result.entries.has(999), '台账是"我参与过"的持久记录，不能被本轮空结果抹掉')
  assert.equal(result.entries.get(999).fromLedger, true)
})

test('buildParticipation：空账号不做任何判定（不能把别人的需求算成我的）', () => {
  const result = buildParticipation({
    account: '',
    stories: [{ id: 1, openedBy: 'me' }],
    ledger: [{ id: 2 }],
    isOwned: isOwnedBy,
    actionResults: {},
  })
  assert.equal(result.entries.size, 0, '拿不到账号时一个都不认领')
})

test('toLedgerEntries：只写必要字段，reason 归一为 field/action', () => {
  const entries = new Map([
    [1, { id: 1, reason: 'action', dimensions: 'assigned', status: 'closed' }],
    [2, { id: 2, reason: 'field', dimensions: 'openedBy', status: 'active' }],
  ])
  const rows = toLedgerEntries(entries)
  assert.equal(rows.length, 2)
  assert.equal(rows.find((r) => r.id === 1).reason, 'action')
  assert.equal(rows.find((r) => r.id === 2).reason, 'field')
})

// ---------- 台账持久化 ----------

test('参与台账：只增不删，重复写不覆盖 first_seen，维度取并集', (t) => {
  const store = makeStore(t)
  store.recordStoryParticipation('me', [{ id: 10, reason: 'field', dimensions: 'assignedTo', status: 'active' }])
  const first = store.listStoryParticipation('me')[0]
  assert.ok(first.firstSeen, '要记 first_seen')

  // 第二次：换成另一个维度、且带了新状态。
  store.recordStoryParticipation('me', [{ id: 10, reason: 'field', dimensions: 'reviewer', status: 'closed' }])
  const second = store.listStoryParticipation('me')[0]
  assert.equal(second.firstSeen, first.firstSeen, 'first_seen 不能被覆盖')
  assert.ok(second.dimensions.includes('assignedTo') && second.dimensions.includes('reviewer'),
    '维度应取并集，不能把上次的抹掉')
  assert.equal(second.lastStatus, 'closed', '最后已知状态要更新')
  assert.equal(store.listStoryParticipation('me').length, 1, '同一需求只占一行')
})

test('参与台账：reason 一旦是 action 就不会被 field 降级', (t) => {
  const store = makeStore(t)
  store.recordStoryParticipation('me', [{ id: 11, reason: 'action', dimensions: 'assigned' }])
  store.recordStoryParticipation('me', [{ id: 11, reason: 'field', dimensions: 'assignedTo' }])
  assert.equal(store.listStoryParticipation('me')[0].reason, 'action',
    'action 是更可靠的来源，不能被后续的 field 写成 field')
})

test('参与台账：按账号隔离，且能统计条数', (t) => {
  const store = makeStore(t)
  store.recordStoryParticipation('me', [{ id: 1 }, { id: 2 }])
  store.recordStoryParticipation('other', [{ id: 3 }])
  assert.deepEqual(store.listStoryParticipation('me').map((r) => r.id).sort((a, b) => a - b), [1, 2])
  assert.deepEqual(store.listStoryParticipation('other').map((r) => r.id), [3])
  assert.equal(store.countStoryParticipation('me'), 2)
  assert.equal(store.countStoryParticipation(''), 3, '不传账号统计全部')
  assert.equal(store.listStoryParticipation('').length, 0, '空账号不返回任何台账')
})

// ---------- 端到端：myStories ----------

test('myStories：只回我参与的，含已关闭；转派出去靠动作历史捞回', async (t) => {
  const store = makeStore(t)
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', users: { me: '我' } } }
    if (url.pathname.includes('/products/14/stories')) {
      const view = url.searchParams.get('browseType')
      if (view === 'unclosed') {
        return {
          body: {
            status: 'success',
            stories: [
              { id: 1, openedBy: 'me', status: 'active', title: '我创建' },
              { id: 4, openedBy: 'other', assignedTo: 'other', status: 'active', title: '与我无关' },
            ],
            ...pager(2),
          },
        }
      }
      if (view === 'closedbyme') {
        return { body: { status: 'success', stories: [{ id: 2, closedBy: 'me', status: 'closed', title: '我关闭的' }], ...pager(1) } }
      }
      return { body: { status: 'success', stories: [], ...pager(0) } }
    }
    // 我的动态：我转派过 #3。
    if (url.pathname.includes('/my/dynamic')) {
      return {
        body: {
          status: 'success',
          recTotal: 1000,
          dateGroups: {
            '2026年11月26日': [
              { objectType: 'story', objectID: '3', actor: 'me', action: 'assigned', extra: 'someoneelse' },
              { objectType: 'story', objectID: '4', actor: 'other', action: 'assigned', extra: 'x' },
              { objectType: 'bug', objectID: '9', actor: 'me', action: 'assigned', extra: 'y' },
            ],
          },
        },
      }
    }
    // #3 已转派出去、池里没有，需要走详情补全标题（否则界面上是空行）。
    // 注意要放在 /products/14/stories 分支**之前**判断更稳，这里用精确 id 匹配即可。
    if (/\/stories\/3$/.test(url.pathname)) {
      return { body: { status: 'success', story: { id: 3, title: '我转派出去的需求', status: 'closed', assignedTo: 'closed' } } }
    }
    return { body: { status: 'success' } }
  }, {}, store)

  const result = await client.myStories()
  const ids = result.stories.map((s) => s.id).sort((a, b) => a - b)
  assert.deepEqual(ids, [1, 2, 3], '应含我创建(#1)、我关闭(#2)、我转派过(#3)；不含无关的 #4')
  assert.equal(result.scope.onlyMine, true)
  assert.equal(result.scope.unavailable, false)
  assert.equal(result.scope.degraded, false, `没有失败就不该标 degraded；warnings=${JSON.stringify(result.scope.warnings)}`)

  // 转派那条要标出参与方式，否则处理人是别人、用户看不懂它为何在此。
  const reassigned = result.stories.find((s) => s.id === 3)
  assert.equal(reassigned.participation.reason, 'action')
  assert.ok(reassigned.participation.dimensions.includes('assigned'))
  // 池里没有的条目必须补齐标题，否则界面出现空行。
  assert.equal(reassigned.title, '我转派出去的需求', '转派过的需求要能补全标题')

  // 台账要落库，下次即使禅道字段全被覆盖也还记得。
  const ledger = store.listStoryParticipation('me')
  assert.deepEqual(ledger.map((r) => r.id).sort((a, b) => a - b), [1, 2, 3], '三条都应进台账')
})

test('myStories：每条都带 needsAction，且 counts 分清「待我处理」与「仅追踪」', async (t) => {
  const store = makeStore(t)
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', users: {} } }
    if (url.pathname.includes('/my/dynamic')) return { body: { status: 'success', dateGroups: {} } }
    if (url.pathname.includes('/products/14/stories')) {
      const view = url.searchParams.get('browseType')
      if (view === 'unclosed') {
        return {
          body: {
            status: 'success',
            stories: [
              // 需要我处理：处理人是我。
              { id: 1, assignedTo: 'me', status: 'active', title: '指派给我' },
              // 需要我处理：待我评审（reviewer 是数组）。
              { id: 2, reviewer: ['me'], status: 'reviewing', title: '待我评审' },
              // 不需要我处理：我创建但已转派给别人。
              { id: 3, openedBy: 'me', assignedTo: 'other', status: 'active', title: '我转派出去了' },
            ],
            ...pager(3),
          },
        }
      }
      if (view === 'closedbyme') {
        return { body: { status: 'success', stories: [{ id: 4, closedBy: 'me', status: 'closed', title: '我关闭的' }], ...pager(1) } }
      }
      return { body: { status: 'success', stories: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  }, {}, store)

  const result = await client.myStories()
  const byId = new Map(result.stories.map((s) => [s.id, s]))

  assert.equal(byId.get(1).needsAction, true, '处理人是我 → 需要我处理')
  assert.equal(byId.get(2).needsAction, true, '待我评审 → 需要我处理')
  assert.equal(byId.get(3).needsAction, false, '已转派给别人 → 不需要我处理（但仍被我参与跟踪）')
  assert.equal(byId.get(4).needsAction, false, '已关闭 → 不需要我处理')

  // counts：open 是"待我处理"的条数，tracking 是其余（仅追踪）。
  assert.equal(result.scope.counts.open, 2, '待我处理应是 #1 #2')
  assert.equal(result.scope.counts.tracking, 2, '仅追踪应是 #3 #4')
  assert.equal(result.scope.counts.total, 4, '总数仍是全部参与的')
  // 我转派出去的那条必须仍在结果里（"全部"要能追溯），只是不进"待我处理"。
  assert.ok(byId.has(3), '转派出去的仍要保留在参与集合里')
})

test('myStories：已关闭的需求不能被状态过滤掉（全生命周期）', async (t) => {
  const store = makeStore(t)
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', users: {} } }
    if (url.pathname.includes('/products/14/stories')) {
      const view = url.searchParams.get('browseType')
      if (view === 'unclosed') return { body: { status: 'success', stories: [], ...pager(0) } }
      // 我关闭的：全部已关闭。
      if (view === 'closedbyme') {
        return {
          body: {
            status: 'success',
            stories: [
              { id: 7, closedBy: 'me', status: 'closed', title: '很久以前关闭的' },
              { id: 8, closedBy: 'me', status: 'closed', title: '另一个已关闭' },
            ],
            ...pager(2),
          },
        }
      }
      return { body: { status: 'success', stories: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  }, {}, store)

  const result = await client.myStories()
  assert.deepEqual(result.stories.map((s) => s.id).sort((a, b) => a - b), [7, 8],
    '只有未关闭池是不够的——已关闭的需求必须仍被跟踪')
  assert.equal(result.scope.counts.open, 0)
  assert.equal(result.scope.counts.total, 2)
})

test('myStories：拉取失败必须 degraded，不能把"失败"伪装成"没有"', async (t) => {
  const store = makeStore(t)
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', users: {} } }
    if (url.pathname.includes('/products/14/stories')) {
      // 模拟禅道异常：返回 500。旧实现 `.catch(() => [])` 会把它变成"没有需求"。
      return { status: 500, raw: 'boom' }
    }
    return { body: { status: 'success' } }
  }, {}, store)

  const result = await client.myStories()
  assert.equal(result.scope.degraded, true, '有请求失败必须置 degraded')
  assert.ok(result.scope.warnings.length > 0, '要带上失败原因供界面展示')
  assert.equal(result.stories.length, 0)
})

test('myStories：拿不到账号时返回空并标记 unavailable', async (t) => {
  const store = makeStore(t)
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: { status: 'success', token: 'tk', user: {} } }
    return { body: { status: 'success' } }
  }, {
    read: () => ({ mode: 'password', baseUrl: BASE, account: '', password: '' }),
  }, store)

  const result = await client.myStories()
  assert.equal(result.scope.unavailable, true)
  assert.deepEqual(result.stories, [], '判定不了归属就不能展示')
})

test('myStories：转派后仍留在「我参与的」里（全生命周期跟踪的核心）', async (t) => {
  const store = makeStore(t)
  let stories = [{ id: 1, assignedTo: 'me', status: 'active', title: '待转派' }]
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', users: {} } }
    if (url.pathname.includes('/my/dynamic')) return { body: { status: 'success', dateGroups: {} } }
    if (url.pathname.includes('/products/14/stories')) {
      const rows = url.searchParams.get('browseType') === 'unclosed' ? stories : []
      return { body: { status: 'success', stories: rows, ...pager(rows.length) } }
    }
    return { body: { status: 'success' } }
  }, {}, store)

  const before = await client.myStories()
  assert.deepEqual(before.stories.map((s) => s.id), [1])
  assert.ok(store.listStoryParticipation('me').some((r) => r.id === 1), '首次确认后应进台账')

  // 转派出去：assignedTo 变成别人，字段里不再有我。
  stories = [{ id: 1, assignedTo: 'other', status: 'active', title: '已转派' }]
  client.invalidateMine()

  const after = await client.myStories()
  assert.deepEqual(after.stories.map((s) => s.id), [1],
    '转派后**仍然**要能看到——这正是"跟踪全生命周期、转派也不跟丢"的要求')
  // 而且必须能看出"我是转派方"而不是当前处理人，否则用户会误以为还要自己处理。
  const entry = after.stories[0]
  assert.equal(String(entry.assignedTo), 'other', '处理人已经不是我了')
  assert.equal(entry.participation.fromLedger, true, '这条是靠台账留住的（字段里已无我）')
})
