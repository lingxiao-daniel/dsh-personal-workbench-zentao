/**
 * 分组视图测试（批次 4 / P2-2）。
 *
 * 本批次的风险不在"能不能画出来"，而在**分桶口径**与**折叠语义**：
 *   - 分组用的状态轴必须与状态分布图**同一套**（两套映射迟早漂移，
 *     表现是"分布图说 3 条阻塞，分组里只有 2 条"——用户会以为丢了数据）；
 *   - 折叠存"折叠了哪些"而不是"展开了哪些"（否则将来新增一个桶会默认折叠）；
 *   - 空组不渲染（否则一屏空壳把真正有事的组挤下去）。
 *
 * 分桶是**纯函数**，直接切源码执行；结构部分做源码断言。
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

/** 取出真实的状态轴：statusBucket + StatusBar 用的桶定义。 */
function buildStatusAxis() {
  const bucketFn = slice('/** 工作项 → 状态桶：待办 / 进行中 / 阻塞 / 已完成。 */', '/** 到期负载热力图')
  const code = `
    const PALETTE = { cyan: 'cyan', violet: 'violet', rose: 'rose', green: 'green' }
    ${bucketFn}
    return { statusBucket }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)()
}

/**
 * 复刻 `board` memo 里的分桶+分组那一段（切真实源码）。
 *
 * 这段在组件闭包里依赖 filteredItems / collapsedGroups / PALETTE / t，
 * 用桩喂进去即可——保证测的是**线上那份代码**，不是另抄的。
 */
function buildGrouping() {
  const block = slice('const bucketMeta = {', 'return { ordered, groupCounts, sections, pageCount, safePage, pageItems, groups }')
  const code = `
    const PALETTE = { cyan: 'cyan', violet: 'violet', rose: 'rose', green: 'green' }
    ${slice('/** 工作项 → 状态桶：待办 / 进行中 / 阻塞 / 已完成。 */', '/** 到期负载热力图')}
    return (filteredItems, collapsedGroups) => {
      ${block}
      return groups
    }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)()
}

// ---------- 分桶口径 ----------

test('分桶：禅道与线下的状态都归到四个桶，且与状态分布图同一套', () => {
  const { statusBucket } = buildStatusAxis()
  // 线下四态
  assert.equal(statusBucket({ status: 'todo' }), 'todo')
  assert.equal(statusBucket({ status: 'doing' }), 'doing')
  assert.equal(statusBucket({ status: 'blocked' }), 'blocked')
  assert.equal(statusBucket({ status: 'done' }), 'done')
  // 禅道状态
  assert.equal(statusBucket({ status: 'active' }), 'doing', '禅道 active = 进行中')
  assert.equal(statusBucket({ status: 'closed' }), 'done')
  assert.equal(statusBucket({ status: 'resolved' }), 'done', 'resolved 也算已了结')
  assert.equal(statusBucket({ status: 'cancelled' }), 'done')
  assert.equal(statusBucket({ status: 'pause' }), 'blocked')
  // 未知状态不能凭空消失：落 todo（"没开始"是最安全的默认）
  assert.equal(statusBucket({ status: 'weird' }), 'todo')
  assert.equal(statusBucket({}), 'todo')
  assert.equal(statusBucket({ status: null }), 'todo')
})

test('分桶：分组视图与状态分布图用的是同一个函数（不能各写一套）', () => {
  // StatusBar 与 board memo 都必须调用 statusBucket。
  const statusBar = slice('function StatusBar(', '/** 总览 Tab')
  assert.match(statusBar, /statusBucket\(item\)/, '状态分布图用 statusBucket')
  const board = slice('const board = useMemo(', 'const { sections, pageCount')
  assert.match(board, /statusBucket\(item\)/, '分组视图也用 statusBucket（同一状态轴）')
})

// ---------- 分组结果 ----------

test('分组：按 todo → doing → blocked → done 固定顺序，空组不出现', () => {
  const group = buildGrouping()
  const groups = group(
    [
      { key: 'a', status: 'done' },
      { key: 'b', status: 'todo' },
      { key: 'c', status: 'blocked' },
    ],
    {},
  )
  // 没有 doing 项 → 不出现在结果里（否则一屏空壳）。
  assert.deepEqual(groups.map((g) => g.key), ['todo', 'blocked', 'done'])
  assert.deepEqual(groups.map((g) => g.count), [1, 1, 1])
})

test('分组：每组带自己的条目，且条目不跨组重复', () => {
  const group = buildGrouping()
  const groups = group(
    [
      { key: 'a', status: 'doing' },
      { key: 'b', status: 'active' },
      { key: 'c', status: 'todo' },
    ],
    {},
  )
  const doing = groups.find((g) => g.key === 'doing')
  assert.deepEqual(doing.items.map((i) => i.key), ['a', 'b'], 'doing 与 active 应同组')
  const total = groups.reduce((sum, g) => sum + g.items.length, 0)
  assert.equal(total, 3, '每条工作项只能落进一个组')
})

test('分组：组内保持传入顺序（即风险序），不重新排序', () => {
  const group = buildGrouping()
  // 后端给的是全局风险序；分组只做"切开"，绝不能把组内顺序打乱。
  const groups = group(
    [
      { key: 'first', status: 'todo' },
      { key: 'second', status: 'todo' },
      { key: 'third', status: 'todo' },
    ],
    {},
  )
  assert.deepEqual(groups[0].items.map((i) => i.key), ['first', 'second', 'third'])
})

test('分组：空输入得到空数组（不渲染任何组）', () => {
  const group = buildGrouping()
  assert.deepEqual(group([], {}), [])
})

// ---------- 折叠语义 ----------

test('折叠：collapsedGroups 存"折叠了哪些"，未列出的桶默认展开', () => {
  const group = buildGrouping()
  const groups = group(
    [
      { key: 'a', status: 'todo' },
      { key: 'b', status: 'done' },
    ],
    {},
  )
  // 全部默认展开——这是"新桶默认展开"的保证。
  assert.deepEqual(groups.map((g) => g.collapsed), [false, false])
})

test('折叠：只折叠指定的那个桶，其他不受影响', () => {
  const group = buildGrouping()
  const groups = group(
    [
      { key: 'a', status: 'todo' },
      { key: 'b', status: 'doing' },
    ],
    { todo: true },
  )
  assert.equal(groups.find((g) => g.key === 'todo').collapsed, true)
  assert.equal(groups.find((g) => g.key === 'doing').collapsed, false, '别的桶不该被连带折叠')
})

test('折叠：严格等于 true 才算折叠（脏值不折叠）', () => {
  const group = buildGrouping()
  const groups = group([{ key: 'a', status: 'todo' }], { todo: 'yes' })
  // `=== true` 而非真值判断：localStorage/旧版本可能塞进字符串。
  assert.equal(groups[0].collapsed, false, '非 true 的值不应折叠')
})

// ---------- 视图模式（枚举而非布尔） ----------

test('视图模式：是单一枚举，不再用两个布尔叠出非法组合', () => {
  const panel = slice('const [viewMode, setViewMode] = useState(', 'const [collapsedGroups')
  assert.match(panel, /saved === 'board' \|\| saved === 'list' \|\| saved === 'grouped'/, '只认三个合法值')
  assert.match(panel, /\? saved : 'board'/, '脏值回退看板')
  // 不应再有第二个布尔参与视图判定。
  assert.doesNotMatch(source, /setGroupByKind/, '旧的两态切换必须彻底移除')
})

test('视图模式：落盘用全局偏好键（外观偏好，与账号无关）', () => {
  const panel = slice('const [viewMode, setViewMode] = useState(', 'const [collapsedGroups')
  assert.match(panel, /readPref\(PREF_KEYS\.grouped, null\)/, '初值从落盘读')
  const persist = slice('视图模式落盘。', 'const currentOwner')
  assert.match(persist, /writePref\(PREF_KEYS\.grouped, viewMode\)/, '变化时落盘')
  // 只检查**代码**，不检查注释：那段注释里恰好提到了 viewPrefKey（说明"不该用它"），
  // 直接对整段做否定断言会被自己的说明文字误伤。
  const codeOnly = persist
    .split('\n')
    .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('/*'))
    .join('\n')
  assert.doesNotMatch(codeOnly, /viewPrefKey/, '外观偏好不该按账号隔离')
})

test('视图模式：切换器把三个选项都摆出来（可发现）', () => {
  const sw = slice('function ViewModeSwitch(', '/** 下拉选择。 */')
  for (const id of ['board', 'list', 'grouped']) {
    assert.match(sw, new RegExp(`id: '${id}'`), `${id} 选项应存在`)
  }
  assert.match(sw, /role: 'radiogroup'/, '分段控件用 radiogroup 语义')
  assert.match(sw, /'aria-checked': value === mode\.id/, '选中态可被读屏感知')
  assert.match(sw, /aria-label': t\('group\.switch'\)/, '整组有可访问名')
})

test('视图模式切换时回到第一页（否则会停在新视图不存在的页码上）', () => {
  const reset = slice('// 筛选条件变化时回到第一页。', '视图模式落盘。')
  assert.match(reset, /setPage\(1\)/, '回第一页')
  assert.match(reset, /viewMode/, 'viewMode 变化要触发重置')
})

// ---------- 渲染细节 ----------

test('分组：组体折叠时**不渲染**（不是 display:none，避免隐藏行参与布局）', () => {
  const renderGroup = slice('const renderGroup = (group) =>', '/** 一个类型列：竖排该类型的卡片')
  assert.match(renderGroup, /group\.collapsed === true\s*\n\s*\? null/, '折叠时返回 null')
  assert.doesNotMatch(renderGroup, /display: 'none'/, '不应靠 display:none 隐藏')
})

test('分组：组头是真按钮且带 aria-expanded（键盘/读屏可用）', () => {
  const renderGroup = slice('const renderGroup = (group) =>', '/** 一个类型列：竖排该类型的卡片')
  assert.match(renderGroup, /'aria-expanded': group\.collapsed !== true/, '展开态可被读屏感知')
  assert.match(renderGroup, /type: 'button'/, '用真按钮而不是 div')
  assert.match(renderGroup, /onClick: \(\) => setCollapsedGroups/, '点击切换折叠')
})

test('分组：组内复用 renderRow（不引入第二套行渲染）', () => {
  const renderGroup = slice('const renderGroup = (group) =>', '/** 一个类型列：竖排该类型的卡片')
  assert.match(renderGroup, /group\.items\.map\(\(item\) => renderRow\(item\)\)/, '组内用 renderRow')
})

test('i18n：分组视图文案中英文都齐', () => {
  for (const key of ['group.byStatus', 'group.switch', 'group.collapsed']) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
})
