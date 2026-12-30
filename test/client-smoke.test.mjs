/**
 * Client 半边冒烟测试：用桩模块在一个 Node 环境里真正执行 client.js 的 factory。
 *
 * client.js 是 `window.__ModuleLoader__.load({ id, factory })` 形式，factory 里注册 UI。
 * 这里只做「能不能加载、有没有语法/引用错误、StepImages 是否在组件树里」这类结构性验证，
 * 不渲染 React 树（那需要 react-dom 与 DSH 的宿主环境）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')
const source = readFileSync(clientPath, 'utf8')

/** 记录 factory 注册出来的插件描述。 */
function loadFactory({ require: requireStub }) {
  let loaded
  const window = {
    __ModuleLoader__: {
      load(entry) {
        loaded = entry
      },
    },
  }
  // client.js 末尾调用 load() 后立即结束；用 new Function 注入 window/require 模拟宿主。
  const run = new Function('window', 'require', source)
  run(window, requireStub)
  assert.ok(loaded, 'client.js 没有注册到 __ModuleLoader__')
  assert.equal(loaded.id, '@lingxiao-daniel/dsh-personal-workbench')
  return loaded
}

/** 最小 React 桩：只需要 createElement / hooks / Context 存在，factory 内部不真正渲染。 */
function reactStub() {
  const H = (type, props, ...children) => ({ type, props, children })
  return {
    createElement: H,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
    // Context：真实 React 里 Provider 只是个携带 value 的组件，useContext 读默认值。
    // 桩成同样的形状即可——factory 只在模块顶层 createContext，不在加载期消费。
    createContext: (defaultValue) => ({ Provider: 'Context.Provider', Consumer: 'Context.Consumer', _defaultValue: defaultValue }),
    useContext: (context) => context?._defaultValue,
    Fragment: 'Fragment',
  }
}

/**
 * 造一个足够完整的 require 桩。
 * factory 只做依赖取用 + 立即调用注册函数，不会真的执行组件，
 * 所以这里给出可链式调用的万能代理即可覆盖所有属性访问。
 */
function universalRequire(overrides = {}) {
  const cache = new Map()
  return (name) => {
    if (name in overrides) return overrides[name]
    if (cache.has(name)) return cache.get(name)
    const target = makeUniversal()
    cache.set(name, target)
    return target
  }
}

/** 万能对象：任意属性/调用都返回自身。 */
function makeUniversal() {
  const fn = function () {
    return universal
  }
  const universal = new Proxy(fn, {
    get: (_t, prop) => {
      if (prop === 'then') return undefined // 不要被当成 thenable
      if (prop === Symbol.toPrimitive) return () => ''
      if (prop === 'toString') return () => ''
      return universal
    },
    apply: () => universal,
  })
  return universal
}

test('client.js 能被模块加载器加载并注册插件描述', () => {
  const entry = loadFactory({ require: universalRequire({ react: reactStub() }) })
  assert.equal(typeof entry.factory, 'function')
})

test('client.js factory 执行不抛错（桩掉宿主依赖）', () => {
  const entry = loadFactory({ require: universalRequire({ react: reactStub() }) })
  assert.doesNotThrow(() => entry.factory(universalRequire({ react: reactStub() })))
})

test('步骤截图：组件源码走同源代理而非禅道绝对地址，且带加载失败兜底', () => {
  // 关键回归：浏览器跨站请求禅道图片不会带 zentaosid（SameSite=Lax），必须用 image.src。
  const stepImages = source.slice(source.indexOf('function StepImages'), source.indexOf('function BugDetail'))
  assert.match(stepImages, /src:\s*image\.src \|\| image\.url/, 'StepImages 应以 image.src（同源代理）作 img src')
  assert.match(stepImages, /onError:/, '应有加载失败兜底')
  assert.match(stepImages, /bugs\.stepImageFailed/, '失败时应有可读文案')
})

test('i18n：步骤截图与失败文案中英文都齐', () => {
  assert.match(source, /'bugs\.stepImages':\s*'步骤截图'/)
  assert.match(source, /'bugs\.stepImageFailed':\s*'步骤截图加载失败'/)
  assert.match(source, /'bugs\.stepImages':\s*'Step screenshots'/)
  assert.match(source, /'bugs\.stepImageFailed':\s*'Step screenshot failed to load'/)
})

test('BugDetail 同时渲染重现步骤文本与截图区块', () => {
  const detail = source.slice(source.indexOf('function BugDetail'), source.indexOf('function TaskRow'))
  assert.match(detail, /h\(TextBlock, \{ label: t\('bugs\.steps'\), text: bug\.steps \}\)/)
  assert.match(detail, /h\(StepImages, \{ images: bug\.stepImages, t \}\)/)
})

test('详情打开用的是 open.type（不是 open.kind）', () => {
  // 关键回归：所有写入方都设 open.type，早期读 open.kind 会导致缺陷被当成任务请求。
  assert.match(source, /const path = open\.type === 'bug' \? `\/bug\?id=\$\{open\.id\}` : `\/task\?id=\$\{open\.id\}`/)
  assert.match(source, /type: open\.type, item: body\.bug \?\? body\.task/)
  assert.doesNotMatch(source, /open\.kind/)
})

test('总览：需求/缺陷/任务/线下分列并列显示，每列竖排自己的卡片', () => {
  // 关键回归：早期是单一合并列表，用户要求「竖排的并列几个区域分别显示对应的任务」。
  assert.match(source, /group\.label\.story': '禅道需求'/)
  assert.match(source, /group\.label\.bug': '禅道缺陷'/)
  assert.match(source, /group\.label\.task': '禅道任务'/)
  assert.match(source, /group\.label\.offline': '线下任务'/)
  assert.match(source, /'group\.label\.story': 'Zentao stories'/)
  assert.match(source, /'group\.label\.offline': 'Offline tasks'/)
  // 分区顺序固定 需求 → 缺陷 → 任务 → 线下，且只渲染出现过的类型。
  const meta = source.slice(source.indexOf('const KIND_META'), source.indexOf('const kindMeta ='))
  const order = [...meta.matchAll(/(\w+):\s*\{ label: t\('kind\.\w+'\), section: t\('group\.label\.\w+'\), color: PALETTE\.\w+, order: (\d) \}/g)].map((m) => `${m[1]}:${m[2]}`)
  assert.deepEqual(order, ['story:0', 'bug:1', 'task:2', 'offline:3'])
  assert.match(source, /const sections = sectionKinds\.map\(/)
  assert.match(source, /const sectionKinds = Object\.keys\(KIND_META\)\.filter\(\(kind\) => \(groupCounts\[kind\] \?\? 0\) > 0\)/, '只渲出现过的类型')
  // 每列自己有分页状态，切换筛选时清空。
  assert.match(source, /const \[sectionPages, setSectionPages\] = useState\(\{\}\)/)
  assert.match(source, /setSectionPages\(\{\}\)/)
  assert.match(source, /const renderSection = \(section\) =>/)
})

test('看板：列竖排、等分整行宽度（不再固定 300px 留白）', () => {
  const start = source.indexOf('const renderSection = (section) =>')
  const end = source.indexOf('\n      return h(', start)
  assert.ok(start > 0 && end > start, '定位 renderSection 失败')
  const section = source.slice(start, end)
  assert.match(section, /flexDirection: 'column'/, '列内竖排')
  // 关键回归：早期固定列宽 300px，宽屏右侧留一大片空白；改为 flex 等分。
  assert.match(section, /flex: '1 1 0'/, '列等分可用宽度')
  assert.match(section, /minWidth: COLUMN_MIN_WIDTH/, '只在低于最小宽度时才横向滚动')
  assert.doesNotMatch(section, /width: COLUMN_WIDTH/, '不应再固定列宽')
  assert.match(section, /overflowY: 'auto'/, '列体独立竖向滚动')
  assert.match(source, /const COLUMN_MIN_WIDTH = \d+/)
  // 看板容器横向排布并允许横向滚动。
  assert.match(source, /flexDirection: 'row'/)
  assert.match(source, /overflowX: 'auto'/)
  assert.match(source, /alignItems: 'stretch'/, '列统一拉满高度')
})

test('看板：列内卡片紧凑竖排（BoardCard），不复用宽行 Row', () => {
  // 卡片实现已从 OverviewTab 的内联闭包提取为独立的 BoardCard 组件
  //（原先捕获了宿组件整套局部变量，无法单独阅读/复用）。断言随之改为针对该组件。
  // P1-3 起多收一个 `live`（该条目的会话实时状态），供徽标渲染；仍无会话时为 null。
  assert.match(source, /function BoardCard\(\{ item, meta, t, onOpen, live \}\)/)
  const card = source.slice(source.indexOf('function BoardCard('), source.indexOf('/** 线下任务列表行 */'))
  assert.match(card, /flexDirection: 'column'/, '卡片自身竖排')
  assert.match(card, /wordBreak: 'break-word'/, '窄列里标题换行')
  // 看板列体渲染的是 renderColumnCard（内部转给 BoardCard），不是宽行 renderRow。
  const body = source.slice(source.indexOf('const renderSection = (section) =>'))
  assert.match(body, /section\.items\.map\(\(item\) => renderColumnCard\(item\)\)/)
  assert.match(source, /h\(BoardCard, \{/, 'renderColumnCard 应委托给 BoardCard')
})

test('总览：禅道条目点击打开对应详情，线下条目打开线下详情', () => {
  // 关键回归：看板卡片早期只有线下可点，禅道需求/缺陷/任务点了没反应。
  const renderCard = source.slice(source.indexOf('const renderColumnCard = (item) =>'), source.indexOf('const renderSection = (section) =>'))
  assert.match(renderCard, /item\.source === 'offline' \? setOpenOffline\(item\.id\) : setOpenZentao\(\{ kind: item\.kind, id: item\.id \}\)/, '按来源分流')
  // 可点性/键盘可达性在 BoardCard 组件内实现。
  const card = source.slice(source.indexOf('function BoardCard('), source.indexOf('/** 线下任务列表行 */'))
  assert.match(card, /role: 'button'/, '卡片可点')
  assert.match(card, /cursor: 'pointer'/, '卡片给出可点提示')
  assert.match(card, /onKeyDown:/, '键盘也能打开')
  // 平铺行的行同样可点。
  const row = source.slice(source.indexOf('const renderRow = (item) =>'), source.indexOf('const renderColumnCard = (item) =>'))
  assert.match(row, /onClick: openItem/, '平铺行也可点开详情')
})

test('详情用大悬浮框（DetailShell），不再占列表宽度', () => {
  // 关键回归：早期详情是列表右侧一条 400/420px 的窄栏，用户要求改成大悬浮框。
  const shell = source.slice(source.indexOf('function DetailShell'), source.indexOf('function DetailPlaceholder'))
  assert.match(shell, /position: 'fixed'/, '详情是悬浮层')
  assert.match(shell, /inset: 0/, '覆盖整屏做遮罩')
  assert.match(shell, /width: 'min\(1080px, 94vw\)'/, '大尺寸悬浮框')
  assert.match(shell, /maxHeight: '88vh'/, '超高时框内滚动')
  assert.match(shell, /event\.key === 'Escape'/, 'Esc 可关闭')
  assert.match(shell, /onClick: \(event\) => event\.stopPropagation\(\)/, '点框内不关闭')
  // 不能再有窄栏式详情容器。
  assert.doesNotMatch(source, /width: 380, flex: 'none'/, '不应再有 380px 窄栏详情')
  assert.doesNotMatch(source, /width: 420,/, '不应再有 420px 窄栏详情')
})

test('详情加载占位也走悬浮框，加载中不挤列表', () => {
  assert.match(source, /function DetailPlaceholder/)
  const ph = source.slice(source.indexOf('function DetailPlaceholder'), source.indexOf('function Section'))
  assert.match(ph, /position: 'fixed'/, '占位同样悬浮')
  // 四个页签与总览都应使用它。
  const uses = [...source.matchAll(/h\(DetailPlaceholder, \{/g)].length
  assert.ok(uses >= 5, `DetailPlaceholder 应在各详情入口复用（实际 ${uses} 处）`)
})

test('详情的层级低于写操作弹窗，避免遮住编辑框', () => {
  const shell = source.slice(source.indexOf('function DetailShell'), source.indexOf('function DetailPlaceholder'))
  assert.match(shell, /zIndex: 38/, '详情层')
  assert.match(source, /zIndex: 40/, 'Modal 层应更高')
})

test('总览：需求/缺陷/任务分别请求 /story /bug /task 详情接口', () => {
  assert.match(source, /openZentao\.kind === 'bug'\s*\n\s*\?\s*`\/bug\?id=\$\{openZentao\.id\}`\s*\n\s*:\s*openZentao\.kind === 'story'\s*\n\s*\?\s*`\/story\?id=\$\{openZentao\.id\}`\s*\n\s*:\s*`\/task\?id=\$\{openZentao\.id\}`/, '三类各自路由')
  // 详情渲染复用既有三个组件，不是新写一套。
  assert.match(source, /h\(BugDetail, \{ key: 'zb', bug: zentaoDetail\.item/)
  assert.match(source, /h\(StoryDetail, \{ key: 'zs', story: zentaoDetail\.item/)
  assert.match(source, /h\(TaskDetail, \{\s*\n\s*key: 'zt',/)
})

test('总览：平铺模式仍是全局风险排序与单一分页', () => {
  assert.match(source, /const pageCount = Math\.max\(1, Math\.ceil\(filteredItems\.length \/ PAGE_SIZE\)\)/)
  // 三视图后：平铺是 'list' 分支，仍按风险序直接渲染。
  assert.match(source, /:\s*pageItems\.map\(\(item\) => renderRow\(item\)\)/, '平铺模式直接按风险序渲染')
  assert.match(source, /viewMode === 'board'\s*\n\s*\?\s*sections\.map/, '看板分支')
  assert.match(source, /viewMode === 'grouped'\s*\n\s*\?\s*groups\.map/, '分组分支')
})

test('总览：底部 pager 只在平铺模式出现（看板每列/分组每组自带滚动）', () => {
  assert.match(source, /看板：几列横向并列/)
  assert.match(source, /viewMode === 'list'\s*\n\s*\?\s*\[/, '只有 list 用底部这套分页')
})

test('缺陷与需求页签都默认“未关闭”', () => {
  // 缺陷的口径已收敛为「我创建的 ∪ 指派给我的」，所以默认“未关闭”就是
  // “我还需要管的缺陷”，不再需要单独的 assignedtome 视图。
  assert.match(source, /const \[status, setStatus\] = useState\(\(\) => VIEW\.status \|\| 'unclosed'\)/,
    '缺陷默认 unclosed')
  // 需求的口径已收敛为「我参与的需求」（含已关闭，供全生命周期跟踪），
  // 所以默认 scope='open' 只是**展示**选择：数据都在手里，先看未关闭的。
  assert.match(source, /const \[scope, setScope\] = useState\(\(\) => VIEW\.storyScope \|\| 'open'\)/,
    '需求默认 open')
  // VIEW 初值同步
  assert.match(source, /status: 'unclosed'/, 'VIEW.status 默认 unclosed')
  assert.match(source, /storyScope: 'open'/, 'VIEW.storyScope 默认 open')
})

test('缺陷页签不再提供“看未关闭全量”的出口（那正是要消除的无关缺陷视图）', () => {
  // 收敛后空态只有两种含义：拿不到账号，或确实与我无关的一条都没有。
  assert.match(source, /bugs\.scope\.unavailable/, '拿不到账号要能明确提示')
  assert.match(source, /t\('bugs\.empty\.unclosed'\)/, '与我相关的未关闭缺陷为空时的文案')
  // “指派给我”这个会在缺陷页展示他人缺陷的旧出口必须消失。
  assert.doesNotMatch(source, /bugs\.empty\.mine\.action/, '不应再有切到全量未关闭的按钮')
  assert.doesNotMatch(source, /setStatus\('assignedtome'\)/, '缺陷页不应再出现 assignedtome 视图切换')
})

test('需求页签：归属由后端统一决定，前端只切“待我处理/全部”', () => {
  // 归属维度（我创建/指派/评审/转派）已全部并集进同一份数据，不再让用户在这里选，
  // 也不再把 scope 当 browseType 透传给禅道。
  assert.match(source, /await api\(options\.force === true \? '\/stories\?refresh=1' : '\/stories'\)/,
    '需求请求不再带 product/status 参数')
  assert.match(source, /const \[scope, setScope\]/, '有独立的 scope 状态')
  assert.match(source, /\{ value: 'open', label: t\('stories\.scope\.open'\) \}/, '范围下拉含待我处理')
  assert.match(source, /\{ value: 'all', label: t\('stories\.scope\.all'\) \}/, '范围下拉含全部')
  // 旧的、名不副实的视图选项必须消失：assignedbyme 实测语义是“我最后编辑的”，
  // 与“我创建的”不符，会误导用户。
  assert.doesNotMatch(source, /value: 'assignedbyme'/, '不应再有名为“我创建的”的 assignedbyme 选项')
  // 口径提示与降级提示要能显示。
  assert.match(source, /stories\.scope\.hint/, '要有口径提示')
  assert.match(source, /stories\.scope\.degraded/, '数据不全时要有降级提示')
  // 参与方式要能在列表里看出来（否则"我转派过"的条目处理人是别人，无法解释它为何在此）。
  assert.match(source, /stories\.dim\.assigned/, '要能标出“我转派过”')
})

/**
 * 「待我处理」必须按 needsAction 过滤，而不是仅按 status≠closed。
 *
 * 用户明确要求：转派出去的收进「全部」里。
 * 这是最容易写错的一处——若只判 status，我转派出去（处理人已是别人）的未关闭需求
 * 会继续留在"待我处理"里，看起来像还要我做。
 */
test('需求页签「待我处理」按 needsAction 过滤（转派出去的不留在待办里）', () => {
  assert.match(source, /if \(scope === 'open' && story\.needsAction !== true\) return false/,
    '「待我处理」必须用 needsAction，不能只判 status !== closed')
  // 仅追踪的条目要能标出"已转出"，否则用户不知道球已不在自己手上。
  assert.match(source, /stories\.delegated/, '不需我处理的要标「已转出」')
  assert.match(source, /story\.needsAction !== true \? h\(Badge/, '徽章按 needsAction 渲染')
  // 待我处理为空但有参与记录时，给切到「全部」的出口。
  assert.match(source, /stories\.empty\.nothingToDo/, '空态要说明“都不需我处理”')
  assert.match(source, /stories\.empty\.seeAll/, '空态要给“查看全部参与的”出口')
})

test('空列表给出具体解释，而不是笼统的“暂无数据”', () => {
  assert.match(source, /t\('bugs\.empty\.unclosed'\)/, '缺陷空态文案')
  assert.match(source, /t\('bugs\.scope\.unavailable'\)/, '拿不到账号的缺陷空态文案')
  assert.match(source, /t\('stories\.scope\.unavailable'\)/, '拿不到账号的需求空态文案')
  assert.match(source, /t\('mine\.empty'\)/, '我的待空空态文案')
  // State 空态要能用调用方给的 message
  const state = source.slice(source.indexOf('function State({'), source.indexOf('function SkeletonRows'))
  assert.match(state, /String\(message \?\? ''\) !== ''/, '空态优先用 message')
})

test('禅道任务列表：没有迭代时不带 execution 参数', () => {
  assert.match(source, /const query = execution === '' \? '' : `\?execution=\$\{encodeURIComponent\(execution\)\}`/,
    'execution 为空时不拼查询串')
  assert.match(source, /await api\(`\/tasks\$\{query\}`\)/, '按需拼 execution')
})

/**
 * 真正执行 client.js 里的 actionsFor，而不是用正则猜。
 *
 * 「按状态给按钮」是逻辑判定，正则匹配很容易"改坏了还通过"。
 * 这里把 actionsFor 及其依赖的选项构造函数整段切出来，在 Node 里跑真身。
 */
function loadActionsFor() {
  const start = source.indexOf('const toOptions =')
  // 一直取到 today() 定义之后：actionsFor 内部会调用 today() 给日期字段填默认值，
  // 截断在它之前会 ReferenceError（这是测试自身的边界问题，不是产品 bug）。
  const end = source.indexOf('/** 通用模态框')
  assert.ok(start >= 0 && end > start, '没能定位 actionsFor 代码块（结构变了要同步更新测试）')
  const block = source.slice(start, end)
  // t 用"回显 key"的桩，方便断言用了哪个文案键。
  const t = (key) => key
  const factory = new Function('t', `
    ${block}
    return actionsFor
  `)
  return factory(t)
}

test('需求按钮集：总是有独立「指派」，已关闭时不给「关闭/变更」', () => {
  const actionsFor = loadActionsFor()
  const t = (key) => key
  const ids = (item) => actionsFor('story', item, t).map((action) => action.id)

  // 未关闭：指派 / 编辑 / 变更 / 关闭
  assert.deepEqual(ids({ status: 'active', title: 'x' }), ['assign', 'edit', 'change', 'close'],
    '未关闭的需求才该有变更与关闭；「指派」应是独立按钮')
  // 已关闭：指派 + 激活 + 编辑。再给「关闭」是无效按钮（禅道会拒绝）。
  assert.deepEqual(ids({ status: 'closed', title: 'x' }), ['assign', 'activate', 'edit'],
    '已关闭的需求不能出现「关闭」按钮，也不该出现「变更」；但仍可重新指派')
})

test('需求「指派」带备注输入框（备注要能同步到禅道）', () => {
  const actionsFor = loadActionsFor()
  const t = (key) => key
  const assign = actionsFor('story', { status: 'active', title: 'x' }, t).find((a) => a.id === 'assign')
  assert.ok(assign, '需求必须有独立的指派动作')
  const keys = assign.fields.map((field) => field.key)
  assert.deepEqual(keys, ['assignedTo', 'comment'], '指派表单要同时收集处理人与备注')
  // 处理人必填（否则会走到 Host 才报错）；备注可选。
  assert.equal(assign.fields.find((f) => f.key === 'assignedTo').required, true,
    '指派时处理人必填')
  assert.equal(assign.fields.find((f) => f.key === 'comment').kind, 'textarea', '备注用多行输入')
})

test('缺陷「指派」是独立动作且带备注输入框', () => {
  const actionsFor = loadActionsFor()
  const t = (key) => key
  for (const status of ['active', 'resolved', 'closed']) {
    const assign = actionsFor('bug', { status, title: 'b' }, t).find((a) => a.id === 'assign')
    assert.ok(assign, `缺陷(${status}) 必须有独立指派动作`)
    assert.deepEqual(
      assign.fields.map((field) => field.key),
      ['assignedTo', 'comment'],
      '缺陷指派要能同时填处理人与备注（备注会写进禅道指派历史）',
    )
  }
})

test('任务「指派」不给备注输入框（禅道任务表单实测无 comment 字段）', () => {
  const actionsFor = loadActionsFor()
  const t = (key) => key
  const assign = actionsFor('task', { status: 'wait', name: 't' }, t).find((a) => a.id === 'assign')
  // 目前任务不给独立指派（任务在编辑里带处理人）；若将来加，也**不得**带 comment，
  // 否则会出现"界面能填备注、禅道里没有"的假象。
  if (assign) {
    const keys = assign.fields.map((field) => field.key)
    assert.ok(!keys.includes('comment'), '任务指派不能带备注字段')
  }
})

test('三种对象都不提供删除按钮（高危操作去禅道做）', () => {
  const actionsFor = loadActionsFor()
  const t = (key) => key
  for (const [kind, item] of [
    ['bug', { status: 'active', title: 'b' }],
    ['bug', { status: 'closed', title: 'b' }],
    ['task', { status: 'wait', name: 't' }],
    ['task', { status: 'done', name: 't' }],
    ['story', { status: 'active', title: 's' }],
    ['story', { status: 'closed', title: 's' }],
  ]) {
    const list = actionsFor(kind, item, t)
    assert.ok(
      !list.some((action) => action.id === 'delete'),
      `${kind}(${item.status}) 不应有删除按钮`,
    )
  }
})

test('删除已从 UI 与 i18n 中彻底移除（含批量删除）', () => {
  // 详情操作栏不再有删除确认弹窗的状态与请求。
  assert.doesNotMatch(source, /setConfirming/, '不应再有删除确认状态')
  assert.doesNotMatch(source, /api\('\/delete'/, '前端不应再调 /delete')
  // 批量操作栏不再有批量删除按钮。
  assert.doesNotMatch(source, /batch\.delete/, '不应再有批量删除按钮')
  assert.doesNotMatch(source, /onAction\('delete'\)/, '批量栏不应再触发 delete')
  // 删除相关文案键应清干净（offline.* 是本地任务的删除，属于另一概念，必须保留）。
  assert.doesNotMatch(source, /'act\.delete'/, 'act.delete 文案应删除')
  assert.doesNotMatch(source, /act\.deleteConfirm/, 'act.deleteConfirm 文案应删除')
  assert.match(source, /'offline\.delete'/, '本地任务的删除文案必须保留（与禅道删除无关）')
})

test('登录方式只剩账号密码：设置页没有 token / cookie 字段与模式切换', () => {
  // 设置表单只保留三个字段
  assert.match(source, /useState\(\{ baseUrl: '', account: '', password: '' \}\)/, '设置表单只有地址/账号/密码')
  assert.doesNotMatch(source, /form\.token/, '不应再有 token 输入框')
  assert.doesNotMatch(source, /form\.cookie/, '不应再有 cookie 输入框')
  assert.doesNotMatch(source, /modeSwitch/, '不应再有登录模式切换')
  assert.doesNotMatch(source, /setMode\(/, '不应再有模式状态')
  // 提交只带三个字段
  assert.match(
    source,
    /const payload = \{ baseUrl: form\.baseUrl, account: form\.account, password: form\.password \}/,
    '提交体只含地址/账号/密码',
  )
})

test('登录方式只剩账号密码：i18n 里删掉了 token/cookie 相关文案', () => {
  assert.doesNotMatch(source, /settings\.token/, 'settings.token 文案应删除')
  assert.doesNotMatch(source, /settings\.cookie/, 'settings.cookie 文案应删除')
  assert.doesNotMatch(source, /settings\.mode\./, '模式切换文案应删除')
  assert.doesNotMatch(source, /act\.writeDisabled/, '写保护文案应删除')
  assert.doesNotMatch(source, /act\.toZentaoWeb/, '跳转网页编辑文案应删除')
  // 保留账号密码文案
  assert.match(source, /'settings\.account'/)
  assert.match(source, /'settings\.password'/)
})

test('写操作不再按登录模式锁定（只读保护已随 cookie 模式一起移除）', () => {
  assert.doesNotMatch(source, /useWriteLock/, 'useWriteLock 应删除')
  assert.doesNotMatch(source, /lock\.locked/, '不应再按模式锁定写操作')
  // 批量条与操作栏直接给出按钮
  assert.match(source, /h\(Button, \{ disabled: busy, onClick: \(\) => onAction\('assign'\) \}, t\('batch\.assign'\)\)/)
  assert.match(source, /const actions = actionsFor\(kind, item, t\)/)
})

test('附件与截图链接都指向同源图片代理', () => {
  // 详情里的附件（仅图片）与步骤截图共用同一个代理口。
  assert.match(source, /const commentImages = Array\.isArray\(item\.commentImages\)/, '动态截图仍渲染')
  assert.match(source, /h\(StepImages, \{ images: bug\.stepImages, t \}\)/, '缺陷步骤截图仍渲染')
})

test('截图可放大查看：点击打开全屏大图浮层，Esc 走捕获阶段避免连带关闭详情', () => {
  // 关键回归：webview 里 <a target="_blank"> 没有去处，点击截图毫无反应（0.1.4 用户实测）。
  const stepImages = source.slice(source.indexOf('function StepImages'), source.indexOf('function BugDetail'))
  assert.match(stepImages, /onClick: \(\) => setPreview\(image\)/, '点截图应打开大图浮层')
  assert.doesNotMatch(stepImages, /target: '_blank',\s*\n\s*rel: 'noreferrer',\s*\n\s*title: image\.alt/, '截图外层不应再包 target=_blank 的链接')
  assert.doesNotMatch(stepImages, /href: image\.src \|\| image\.url/, '缩略图不应再是 <a href> 包裹')

  const lightbox = source.slice(source.indexOf('function ImageLightbox'), source.indexOf('/** 附件区块'))
  assert.match(lightbox, /zIndex: 50/, '浮层层级须高于 Modal(40) 与 DetailShell(38)')
  assert.match(lightbox, /addEventListener\('keydown', onKeyDown, true\)/, 'Esc 必须捕获阶段监听，否则一次按键连详情一起关掉')
  assert.match(lightbox, /event\.stopPropagation\(\)/, '捕获到 Esc 后要截断，不能传给 DetailShell/Modal')
  assert.match(lightbox, /onClick: onClose/, '点遮罩可关闭')
  assert.match(lightbox, /detail\.closeImage/, '关闭按钮要有无障碍文案')
  assert.match(lightbox, /top: 52/, '✕ 不能贴窗口右上角（top 16 会与 DSH 窗口关闭钮挤在一起误关窗口）')
  // 中英文文案都齐
  assert.match(source, /'detail\.closeImage': '关闭大图预览'/)
  assert.match(source, /'detail\.closeImage': 'Close image preview'/)
})

test('图片附件点击放大而非开新窗口，非图片附件保持下载链接', () => {
  const filesBlock = source.slice(source.indexOf('function FilesBlock'), source.indexOf('function StepImages'))
  assert.match(filesBlock, /setPreview\(\{ src: file\.url/, '图片附件点击应打开大图浮层')
  assert.match(filesBlock, /event\.preventDefault\(\)/, '要拦住 <a> 默认的 target=_blank 行为')
  assert.match(filesBlock, /h\(ImageLightbox, \{ key: 'preview', src: preview\.src/, '浮层要在 FilesBlock 内渲染')
})
