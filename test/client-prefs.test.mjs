/**
 * 本地偏好层测试（批次 1）。
 *
 * 覆盖三件事——都是"出错时很难查"的类型，所以必须锁住：
 *   ① 容错：localStorage 抛异常 / 存了非法 JSON / 类型不对，都不能影响面板
 *   ② 隔离：不同账号的筛选偏好互不串
 *   ③ 边界：`page` 这类临时态**不该**被持久化
 *
 * 做法：从 client.js 源码里抽出真实的函数实现（而非抄一份），
 * 在带 localStorage 桩的环境里执行，验证行为。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 从源码里截取一段（按起止标记），保证测的是真实实现。 */
function slice(startMarker, endMarker) {
  const s = source.indexOf(startMarker)
  assert.ok(s >= 0, `未找到起始标记：${startMarker}`)
  const e = source.indexOf(endMarker, s + startMarker.length)
  assert.ok(e > s, `未找到结束标记：${endMarker}`)
  return source.slice(s, e)
}

/**
 * 造一个可控的 localStorage 桩。
 * @param {{throwOnGet?: boolean, throwOnSet?: boolean, seed?: Record<string, string>}} opts
 */
function makeStorage(opts = {}) {
  const map = new Map(Object.entries(opts.seed ?? {}))
  return {
    _map: map,
    getItem(k) {
      if (opts.throwOnGet) throw new Error('storage unavailable')
      return map.has(k) ? map.get(k) : null
    },
    setItem(k, v) {
      if (opts.throwOnSet) throw new Error('quota exceeded')
      map.set(k, v)
    },
    removeItem(k) { map.delete(k) },
  }
}

/**
 * 在给定环境下构建偏好层的函数集合。
 * 抽的是真实源码片段：常量 + 四个函数。
 */
function buildPrefLayer(storage) {
  const consts = slice("const PREF_PREFIX = 'dsh-personal-workbench.'", '/**\n     * 跨页签保留的筛选状态')
  // 三段标记必须与 client.js 的注释文本一致（改了注释就要同步这里，否则 slice 直接报错）。
  // 顺序：INITIAL_VIEW/VIEW → resetView+偏好读写 → commitView。
  const viewBlock = slice('/**\n     * 跨页签保留的筛选状态', '/**\n     * 把跨页签筛选状态复位')
  const resetBlock = slice('/**\n     * 把跨页签筛选状态复位', '/**\n     * 把一组筛选值写回')
  const fnBlock = slice('/**\n     * 把一组筛选值写回 `VIEW`', '    /** 未指派在筛选下拉里的取值。 */')

  const code = `
    ${consts}
    ${viewBlock}
    ${resetBlock}
    ${fnBlock}
    return { PREF_PREFIX, PREF_KEYS, PERSISTED_VIEW_KEYS, INITIAL_VIEW, VIEW,
             readPref, writePref, removePref, persistView, hydrateViewPrefs, commitView,
             applyViewPrefs, viewPrefKey, resetView,
             setAccountKnown: (v) => { VIEW_ACCOUNT_KNOWN = v },
             account: () => VIEW_ACCOUNT }
  `
  // eslint-disable-next-line no-new-func
  return new Function('localStorage', code)(storage)
}

// ---------- ① 容错 ----------

test('偏好：localStorage 抛异常时读回退默认、写静默失败（不抛）', () => {
  const bad = makeStorage({ throwOnGet: true, throwOnSet: true })
  const P = buildPrefLayer(bad)
  assert.equal(P.readPref('any', 'fallback'), 'fallback', '读异常必须回退默认值')
  assert.equal(P.writePref('any', 1), false, '写异常必须返回 false 而不是抛')
  assert.doesNotThrow(() => P.removePref('any'), '删除异常也不能抛')
})

test('偏好：存了非法 JSON 时回退默认值', () => {
  const s = makeStorage({ seed: { broken: '{not json' } })
  const P = buildPrefLayer(s)
  assert.equal(P.readPref('broken', 'fallback'), 'fallback')
})

test('偏好：hydrate 遇到类型不符的值会忽略（不把字符串灌进布尔筛选）', () => {
  const P0 = buildPrefLayer(makeStorage())
  const key = P0.viewPrefKey('me')
  // 故意把 bugOverdue（布尔）写成字符串、把 storyScope 写成数字
  const s = makeStorage({
    seed: { [key]: JSON.stringify({ mineOverdue: 'yes', storyScope: 123, mineKind: 'bug' }) },
  })
  const P = buildPrefLayer(s)
  P.hydrateViewPrefs('me')
  assert.equal(P.VIEW.mineOverdue, false, '类型不符的布尔值应保留默认 false')
  assert.equal(P.VIEW.storyScope, 'open', '类型不符的字符串应保留默认')
  assert.equal(P.VIEW.mineKind, 'bug', '类型正确的值应被采用')
})

test('偏好：hydrate 遇到非对象（数组/字符串/null）时不改动 VIEW', () => {
  const P0 = buildPrefLayer(makeStorage())
  for (const bad of ['[]', '"str"', '123', 'null']) {
    const s = makeStorage({ seed: { [P0.viewPrefKey('me')]: bad } })
    const P = buildPrefLayer(s)
    assert.doesNotThrow(() => P.hydrateViewPrefs('me'), `值 ${bad} 不应抛`)
    assert.equal(P.VIEW.status, 'unclosed', `值 ${bad} 不应改变默认`)
  }
})

// ---------- ② 账号隔离 ----------

test('偏好：不同账号的筛选互不影响', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)

  // 账号 A：只看某产品
  P.hydrateViewPrefs('alice')
  P.commitView({ product: '14', status: 'all' })

  // 账号 B：默认值，不该看到 A 的选择
  P.hydrateViewPrefs('bob')
  assert.equal(P.VIEW.product, '', 'B 不该继承 A 的产品筛选')
  assert.equal(P.VIEW.status, 'unclosed', 'B 应是默认状态')

  // 回到 A：应恢复 A 的选择
  P.hydrateViewPrefs('alice')
  assert.equal(P.VIEW.product, '14', 'A 的筛选应被恢复')
  assert.equal(P.VIEW.status, 'all')
})

test('偏好：同一账号重复 hydrate 不覆盖用户刚改的筛选', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)
  P.hydrateViewPrefs('alice')
  P.commitView({ product: '14' })
  // 用户又改成 15，但没落盘（模拟刚落盘前的瞬间）
  P.VIEW.product = '15'
  const switched = P.hydrateViewPrefs('alice')
  assert.equal(switched, false, '同账号重复 hydrate 应返回 false（未切换）')
  assert.equal(P.VIEW.product, '15', '不应把用户刚改的值覆盖回落盘值')
})

test('偏好：换账号时先复位再叠加，避免继承上一个账号的残留键', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)
  // A 只存了 product
  P.hydrateViewPrefs('alice')
  P.commitView({ product: '14' })
  // B 只存了 status —— B 的 product 应是默认，而不是 A 的 14
  P.hydrateViewPrefs('bob')
  P.commitView({ status: 'all' })
  P.hydrateViewPrefs('alice')
  P.hydrateViewPrefs('bob')
  assert.equal(P.VIEW.product, '', 'B 未存 product，应回默认而非残留 A 的值')
  assert.equal(P.VIEW.status, 'all')
})

// ---------- ③ 边界：page 不落盘 ----------

test('偏好：page 不在持久化名单里', () => {
  const P = buildPrefLayer(makeStorage())
  assert.ok(!P.PERSISTED_VIEW_KEYS.includes('page'), 'page 不该被持久化')
  assert.ok(!P.PERSISTED_VIEW_KEYS.includes('sessionWorkspace'), 'sessionWorkspace 属环境相关，不该持久化')
})

test('偏好：commitView 写入了 page 也不会落盘', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)
  P.hydrateViewPrefs('alice')
  P.commitView({ product: '14', page: 7 })
  assert.equal(P.VIEW.page, 7, '内存里的 page 应被更新')
  const saved = JSON.parse(s.getItem(P.viewPrefKey('alice')))
  assert.equal(saved.page, undefined, 'page 不该出现在落盘数据里')
  assert.equal(saved.product, '14', 'product 应落盘')
})

test('偏好：账号未知时 persistView 不写（避免先写 anonymous 再读另一份）', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)
  P.setAccountKnown(false)
  P.VIEW.product = '14'
  P.persistView()
  assert.equal(s.getItem(P.viewPrefKey('')), null, '账号未知时不该落盘')
})

// ---------- 与源码的一致性 ----------

test('偏好：PERSISTED_VIEW_KEYS 的每个键都在 INITIAL_VIEW 里登记过', () => {
  const P = buildPrefLayer(makeStorage())
  for (const key of P.PERSISTED_VIEW_KEYS) {
    assert.ok(key in P.INITIAL_VIEW, `持久化键 ${key} 未在 INITIAL_VIEW 登记（拼错会静默失效）`)
  }
})

test('偏好：所有 key 都带插件前缀（避免与其他插件命名冲突）', () => {
  const P = buildPrefLayer(makeStorage())
  for (const key of Object.values(P.PREF_KEYS)) {
    assert.ok(key.startsWith(P.PREF_PREFIX), `${key} 应以 ${P.PREF_PREFIX} 开头`)
  }
  assert.ok(P.viewPrefKey('u').startsWith(P.PREF_PREFIX))
})

// ---------- ④ 浮层 ↔ 主区域切换（batch 3 的回归） ----------

/**
 * 切换"主区域 ↔ 浮层"会让 `ZentaoPanel` **卸载再挂载**（两个挂载点）。
 * 卸载时 `resetView()` 会清空内存筛选，而 `hydrateViewPrefs` 对同一账号是早退的，
 * 所以如果 resetView 只清不读，用户的筛选会在切浮层时被无声清空。
 */
test('偏好：resetView 后能读回当前账号的偏好（切浮层不丢筛选）', () => {
  const s = makeStorage()
  const P = buildPrefLayer(s)
  P.hydrateViewPrefs('alice')
  P.commitView({ product: '14', status: 'all' })

  // 模拟面板卸载：复位 → 再挂载时 Tab 的 useState(() => VIEW.x) 读到的值。
  P.resetView()

  assert.equal(P.VIEW.product, '14', '切浮层后不应丢失已落盘的产品筛选')
  assert.equal(P.VIEW.status, 'all', '切浮层后不应丢失状态筛选')
  // 未落盘的临时态仍应回默认（page 不持久化，重开回第 1 页）。
  assert.equal(P.VIEW.page, 1, 'page 仍应回第 1 页')
})

test('偏好：resetView 在账号未知时不猜账号（仍回默认）', () => {
  const P = buildPrefLayer(makeStorage())
  P.setAccountKnown(false)
  P.VIEW.product = '14'
  P.resetView()
  // 账号未知就去读 'anonymous' 是错的：那会把别人的偏好读进来。
  assert.equal(P.VIEW.product, '', '账号未知时应老实回默认值')
})
