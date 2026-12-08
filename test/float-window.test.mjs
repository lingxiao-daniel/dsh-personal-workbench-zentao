/**
 * 浮层窗口测试（批次 3 / P1-2）。
 *
 * 本批次的风险不在"能不能画出来"，而在**单实例不变量**与**几何边界**：
 *   - 浮层与 `main` 同时挂载会各自拉一遍数据（重复请求 + 状态不一致）；
 *   - 存下来的窗口位置可能在换屏幕后落到可视区之外（窗口"还在"但看不见）。
 * 这两类错误都不会报错，只会表现成"有点怪"，所以必须由测试守住。
 *
 * 几何部分是**纯函数**，直接切源码执行；结构与不变量部分做源码断言。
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
 * 取出浮层几何层（常量 + readFloatRect / writeFloatRect / clampFloatRect / viewportSize）。
 * 它依赖 `readPref` / `writePref` / `PREF_KEYS`，这里用可控桩替换——
 * 偏好层本身已有独立测试（client-prefs.test.mjs），不必在这里重复。
 */
function buildGeometryLayer({ saved = null, onWrite } = {}) {
  // 切到 WorkbenchFloat 之前：常量 + readFloatRect / writeFloatRect / clampFloatRect / viewportSize。
  // ⚠️ viewportSize 在 clampFloatRect **之后**，所以结束标记必须用 WorkbenchFloat，
  // 不能用 viewportSize（切窄了就会 ReferenceError: viewportSize is not defined）。
  const constants = slice('const FLOAT_MIN_WIDTH =', 'function WorkbenchFloat(')
  const code = `
    const PREF_KEYS = { floatRect: 'dsh-personal-workbench.floatRect.v1' }
    const __saved = ${JSON.stringify(saved)}
    const readPref = () => __saved
    const writePref = (key, value) => { __wrote.push({ key, value }); return true }
    const __wrote = []
    const window = { innerWidth: 1280, innerHeight: 800 }
    ${constants}
    return { FLOAT_MIN_WIDTH, FLOAT_MIN_HEIGHT, FLOAT_STACK_BREAKPOINT,
             readFloatRect, writeFloatRect, clampFloatRect, viewportSize, __wrote }
  `
  const layer = new Function(code)()
  if (onWrite !== undefined) onWrite(layer)
  return layer
}

// ---------- 几何：夹回可视区 ----------

test('几何：拖到视口外会被夹回可见范围（换屏幕后窗口不会"失踪"）', () => {
  const L = buildGeometryLayer()
  const viewport = { width: 1280, height: 800 }
  // 在外接大屏上存了 left=3000，拔屏后用笔记本打开：必须夹回来。
  const clamped = L.clampFloatRect({ width: 600, height: 400, left: 3000, top: 2000 }, viewport)
  assert.ok(clamped.left < viewport.width, 'left 必须落在视口内')
  assert.ok(clamped.top < viewport.height, 'top 必须落在视口内')
  assert.ok(clamped.left >= 0 && clamped.top >= 0, '不能是负坐标')
})

test('几何：负数坐标也被夹回（拖到左上角外）', () => {
  const L = buildGeometryLayer()
  const clamped = L.clampFloatRect({ width: 600, height: 400, left: -500, top: -300 }, { width: 1280, height: 800 })
  assert.equal(clamped.left, 0)
  assert.equal(clamped.top, 0)
})

test('几何：尺寸有下限与上限（不会被缩成看不见的一条）', () => {
  const L = buildGeometryLayer()
  const viewport = { width: 1280, height: 800 }
  // 缩得过小 → 抬到最小值。
  const tiny = L.clampFloatRect({ width: 1, height: 1, left: 10, top: 10 }, viewport)
  assert.equal(tiny.width, L.FLOAT_MIN_WIDTH)
  assert.equal(tiny.height, L.FLOAT_MIN_HEIGHT)
  // 撑得过大 → 收到视口尺寸。
  const huge = L.clampFloatRect({ width: 99999, height: 99999, left: 0, top: 0 }, viewport)
  assert.equal(huge.width, viewport.width)
  assert.equal(huge.height, viewport.height)
})

test('几何：视口比最小尺寸还小时不崩（宽度取最小值，保持可见）', () => {
  const L = buildGeometryLayer()
  // 极端窄屏：Math.max(最小宽度, 视口宽度) 兜住，不能出现 0 或负宽度。
  const clamped = L.clampFloatRect({ width: 600, height: 400, left: 0, top: 0 }, { width: 200, height: 150 })
  assert.ok(clamped.width >= L.FLOAT_MIN_WIDTH, '宽度不应小于最小值')
  assert.ok(clamped.height >= L.FLOAT_MIN_HEIGHT, '高度不应小于最小值')
})

// ---------- 读回：脏数据一律回退 ----------

test('读回：没有存过 → null（调用方用默认位置）', () => {
  const L = buildGeometryLayer({ saved: null })
  assert.equal(L.readFloatRect(), null)
})

test('读回：非对象 / 缺字段 / 非数字都回退 null（脏数据不把窗口丢到屏幕外）', () => {
  for (const saved of ['nonsense', 42, [], {}, { width: 'abc', height: 1, left: 1, top: 1 }, { width: 1, height: 1, left: 1 }]) {
    const L = buildGeometryLayer({ saved })
    assert.equal(L.readFloatRect(), null, `非法存值应回退 null：${JSON.stringify(saved)}`)
  }
})

test('读回：合法值被接受，且过小的尺寸会被抬到下限', () => {
  const L = buildGeometryLayer({ saved: { width: 700, height: 500, left: 120, top: 80 } })
  assert.deepEqual(L.readFloatRect(), { width: 700, height: 500, left: 120, top: 80 })

  const small = buildGeometryLayer({ saved: { width: 10, height: 10, left: 5, top: 5 } })
  assert.equal(small.readFloatRect().width, small.FLOAT_MIN_WIDTH, '过小尺寸抬到下限')
})

// ---------- 写盘 ----------

test('写盘：尺寸取整后落盘（小数会让 localStorage 里很难读）', () => {
  const L = buildGeometryLayer()
  L.writeFloatRect({ width: 700.6, height: 500.4, left: 120.2, top: 80.9 })
  const wrote = L.__wrote[0]
  assert.equal(wrote.key, 'dsh-personal-workbench.floatRect.v1', '必须带插件前缀')
  assert.deepEqual(wrote.value, { width: 701, height: 500, left: 120, top: 81 })
})

test('写盘：传 null 不写（避免把"没有位置"写成一个空对象）', () => {
  const L = buildGeometryLayer()
  L.writeFloatRect(null)
  assert.equal(L.__wrote.length, 0)
})

// ---------- 单实例不变量 ----------

test('单实例：浮层开着时 main 渲染 null（避免两处同时拉数）', () => {
  const slot = slice('function MainPanelSlot(', 'return {\n      inject:')
  assert.match(slot, /return floating \? null : h\(ZentaoPanel/, '浮层在时必须让位')
})

test('单实例：main 的注册点不得"挂载即关浮层"', () => {
  const slot = slice('function MainPanelSlot(', 'return {\n      inject:')
  // 这是本批次踩到的真实坑：main 不会因渲染 null 而卸载，
  // 一次无条件 effect 会让浮层刚打开就被自己关掉。
  assert.doesNotMatch(slot, /useEffect\(\(\) => \{\s*FLOAT\.set\(false\)/, '不能挂载即关浮层')
})

test('单实例：模式切换只由用户按键驱动（左键主区域 / 右键浮层）', () => {
  const icon = slice('function ZentaoIcon(', 'function MainPanelSlot(')
  assert.match(icon, /onClick: \(\) => FLOAT\.set\(false\)/, '左键应关掉浮层（让主区域显示出来）')
  assert.match(icon, /onContextMenu: \(event\) => \{/, '右键打开浮层')
  assert.match(icon, /openFloat\(\)/, '右键走 openFloat')
})

test('浮层打开时会尽力把主区域还给对话', () => {
  const open = slice('function openFloat()', '/** 浮层开合状态')
  assert.match(open, /lookupService\('layout'\)/, '要取 layout 服务')
  assert.match(open, /layout\?\.selectPanel\?\.\(null\)/, '应把主区域切回对话')
  // 取不到 layout 不能影响浮层打开。
  assert.match(open, /try \{[\s\S]*catch \{[\s\S]*\}\s*FLOAT\.set\(true\)/, '失败也要打开浮层')
  assert.match(open, /FLOAT\.set\(true\)/, '最终必须打开浮层')
})

// ---------- 注册契约 ----------

test('浮层注册进 shell.overlay（list 槽位），不是 root（single，会顶掉整个应用）', () => {
  // 官方文档明确：root 是 single，"a second entry does not sit beside the frame — it shadows it"，
  // 要加自己的全应用浮层必须用 shell.overlay。
  assert.match(source, /ctx\.slots\.inject\('shell\.overlay'/, '必须注册到 shell.overlay')
  assert.doesNotMatch(source, /ctx\.slots\.inject\('root'/, '绝不能注册到 root')
  assert.doesNotMatch(source, /name: 'root'/, '不能占用 root 槽位')
})

test('浮层条目用 list 槽位的 id 字段（不是 main 的 key）', () => {
  const placement = slice("ctx.slots.inject('shell.overlay'", "'personal-workbench: placement'")
  assert.match(placement, /name: 'shell\.overlay', id: FLOAT_ID/, 'list 槽位用 id')
  assert.doesNotMatch(placement, /name: 'shell\.overlay', key:/, 'list 槽位不用 key')
})

test('浮层开合状态必须由条目**自己订阅**（否则点了没反应）', () => {
  // 关键回归：如果注册时写成 `() => (FLOAT.open ? ... : null)`，
  // 那个渲染函数只在宿主自己重渲染时才跑，而宿主不知道我们改了状态——
  // 表现是"右键点了毫无反应"（状态确实改了，但没人重渲染）。
  const placement = slice("ctx.slots.inject('shell.overlay'", "'personal-workbench: placement'")
  assert.doesNotMatch(placement, /\(\) => \(FLOAT\.open/, '不能直接在宿主渲染函数里读 FLOAT.open')
  assert.match(placement, /FloatOverlaySlot/, '应注册订阅型组件')

  const slot = slice('function FloatOverlaySlot(', 'const REFRESH = {')
  assert.match(slot, /useFloatOpen\(\)/, '条目内部要订阅')
  assert.match(slot, /return open \? h\(WorkbenchFloat/, '开着才渲染浮层')
})

test('标题栏不重复面板自己的标题（只留拖动区与关闭按钮）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  const bar = floatFn.slice(floatFn.indexOf("padding: '6px 8px 6px 12px'"), floatFn.indexOf("h(\n          'div',\n          {\n            className: 'zt-scroll'"))
  // ZentaoPanel 自己已经渲染了标题，浮层标题栏再写一遍就是重复。
  assert.doesNotMatch(bar, /t\('panel\.title'\)/, '标题栏不应重复渲染面板标题')
  assert.match(bar, /t\('float\.close'\)/, '仍要有关闭按钮（可点 + 可访问名）')
})

test('浮层条目自己接管指针事件（宿主 overlayLayer 是穿透的）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /pointerEvents: 'auto'/, '条目本体必须 opt-in 指针事件')
})

test('浮层复用同一个 ZentaoPanel（不是第二套界面）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /h\(ZentaoPanel, \{ t, floating: true \}\)/, '应复用同一面板组件，并告知它在浮层里')
  // 主区域那份也用同一组件（只是 floating=false），否则两边功能会漂移。
  const mainSlot = slice('function MainPanelSlot(', 'return {\n      inject:')
  assert.match(mainSlot, /h\(ZentaoPanel, \{ t, floating: false \}\)/, '主区域也复用同一组件')
})

// ---------- 内容下限：窗口拉小后必须出现滚动条，而不是把内容裁掉 ----------

test('内容下限：面板外包一层中间层（下限不能写在面板自己身上）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  // 面板根是"应用外壳"（height:100% + overflow:hidden + 列表内部滚动），被恰好缩到
  // 外层滚动容器大小，于是外层永远没有溢出、内容被静默裁掉且没有滚动条（用户实测）。
  // 修法是在面板外夹一层带**显式下限**的中间层。
  const panelCall = floatFn.indexOf('h(ZentaoPanel, { t, floating: true })')
  assert.ok(panelCall > 0, '浮层里应渲染 ZentaoPanel')
  // 面板之前必须出现一个带两个下限的中间层，且该层与面板之间没有别的兄弟节点。
  const before = floatFn.slice(0, panelCall)
  assert.match(before, /minWidth: FLOAT_CONTENT_MIN_WIDTH/, '面板外要有显式宽度下限')
  assert.match(before, /minHeight: FLOAT_CONTENT_MIN_HEIGHT/, '面板外要有显式高度下限')
  assert.match(
    floatFn.slice(Math.max(0, panelCall - 60), panelCall + 60),
    /\},\s*h\(ZentaoPanel, \{ t, floating: true \}\)/,
    '面板必须是那一层的子节点（紧跟其后），不能是兄弟关系',
  )
})

test('内容下限：用显式数值，不能用 min-content（实测 min-content 被面板的 height:100% 压掉）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.doesNotMatch(floatFn, /minHeight: 'min-content'/, "min-content 在面板 height:100% 下不生效（实测上下仍无滚动条）")
  assert.match(floatFn, /minWidth: FLOAT_CONTENT_MIN_WIDTH/, '宽度下限要用显式数值')
})

test('内容下限：下限必须真的大于窗口最小尺寸（否则等于没夹）', () => {
  const constants = slice('const FLOAT_MIN_WIDTH =', 'function WorkbenchFloat(')
  // 极限值取自源码，避免硬编码漂移。
  const nums = Object.fromEntries(
    [...constants.matchAll(/const (FLOAT_[A-Z_]+) = (\d+)/g)].map((m) => [m[1], Number(m[2])]),
  )
  assert.ok(nums.FLOAT_CONTENT_MIN_HEIGHT > nums.FLOAT_MIN_HEIGHT, '内容高度下限要大于窗口高度下限')
  assert.ok(nums.FLOAT_CONTENT_MIN_WIDTH > nums.FLOAT_MIN_WIDTH, '内容宽度下限要大于窗口宽度下限')
})

test('内容下限：宽度必须够 KPI 行排成一行（否则横向滚动条出现得太晚）', () => {
  const constants = slice('const FLOAT_MIN_WIDTH =', 'function WorkbenchFloat(')
  const nums = Object.fromEntries(
    [...constants.matchAll(/const (FLOAT_[A-Z_]+) = (\d+)/g)].map((m) => [m[1], Number(m[2])]),
  )
  // 用户实测反馈：420 时"横向滚动条出现得太晚"——因为 flexWrap 会无限折行、
  // 永不产生横向溢出，窗口缩到 420 前界面早已变形（KPI 两行、图示堆叠）。
  // headless Chrome 扫描的临界点在 840~850，这里按布局算下限：
  // 6 张 KPI 卡（flex-basis 108、最小 100）+ 按钮块（minWidth 104）+ gap 10×6
  // + 面板左右留白 28 + 一点余量。
  const fromSource = 6 * 108 + 104 + 10 * 6 + 28
  assert.ok(
    nums.FLOAT_CONTENT_MIN_WIDTH >= fromSource,
    `宽度下限 ${nums.FLOAT_CONTENT_MIN_WIDTH} 不够 KPI 排成一行（按布局至少 ${fromSource}）`,
  )
  // 但也不能大到离谱：默认打开宽度上限是 1180，下限不该超过它。
  assert.ok(nums.FLOAT_CONTENT_MIN_WIDTH <= 1180, '宽度下限不应超过默认最大宽度 1180')
})

test('内容下限：默认打开尺寸不得小于内容下限（否则一打开就顶着滚动条）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  // 曾出现的自相矛盾：下限高度 920，但默认高度上限写 860 —— 默认值反而比下限小。
  const m = floatFn.match(/height: Math\.min\(Math\.max\((\d+), (FLOAT_\w+)\), Math\.max\((FLOAT_\w+), viewport\.height - 96\)\)/)
  assert.ok(m, '默认高度应参与下限计算')
  assert.equal(m[2], 'FLOAT_CONTENT_MIN_HEIGHT', '默认高度要以内容下限为下界')
  assert.equal(m[3], 'FLOAT_CONTENT_MIN_HEIGHT', '视口较小时的兜底也要以内容下限为下界')
  const cap = Number(m[1])
  const constants = slice('const FLOAT_MIN_WIDTH =', 'function WorkbenchFloat(')
  const nums = Object.fromEntries(
    [...constants.matchAll(/const (FLOAT_[A-Z_]+) = (\d+)/g)].map((x) => [x[1], Number(x[2])]),
  )
  assert.ok(cap >= nums.FLOAT_CONTENT_MIN_HEIGHT, `默认高度上限 ${cap} 不得小于内容下限 ${nums.FLOAT_CONTENT_MIN_HEIGHT}`)
})

test('内容下限：高度必须真的够列表显示（实测固定区 679px）', () => {
  const constants = slice('const FLOAT_MIN_WIDTH =', 'function WorkbenchFloat(')
  const nums = Object.fromEntries(
    [...constants.matchAll(/const (FLOAT_[A-Z_]+) = (\d+)/g)].map((x) => [x[1], Number(x[2])]),
  )
  // 实测（headless Chrome 量真实 DOM）：固定区（头部/页签/新鲜度/风险条/图示/gap）≈ 679px。
  // 列表还要留出「工具条 38 + 至少 2~3 张卡（每张 56+8）」≈ 200。
  const FIXED_MEASURED = 679
  const LIST_MIN = 200
  assert.ok(
    nums.FLOAT_CONTENT_MIN_HEIGHT >= FIXED_MEASURED + LIST_MIN,
    `内容高度下限 ${nums.FLOAT_CONTENT_MIN_HEIGHT} 不足以让列表可见（至少要 ${FIXED_MEASURED + LIST_MIN}）`,
  )
})

test('内容下限：窄屏（stacked）不加下限（否则手机上凭空多出横向滚动条）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /stacked \? null : \{ minWidth: FLOAT_CONTENT_MIN_WIDTH, minHeight: FLOAT_CONTENT_MIN_HEIGHT \}/, '窄屏要跳过下限')
})

test('内容下限：外层滚动容器仍在（下限生效时由它出滚动条）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /overflow: 'auto'/, '外层必须可滚动')
  assert.match(floatFn, /minHeight: 0/, '外层要允许被压缩（否则 flex 子项不肯让位）')
})

test('模式切换按钮：两个方向都可点（右键不是唯一入口，否则没人发现）', () => {
  const toggle = slice('function ModeToggle(', 'const REFRESH = {')
  assert.match(toggle, /floating \? FLOAT\.set\(false\) : openFloat\(\)/, '浮层里点它回主区域，主区域点它转浮层')
  assert.match(toggle, /t\('float\.toMain'\)/, '有回主区域文案')
  assert.match(toggle, /t\('float\.toFloat'\)/, '有转浮层文案')
  // 必须真的挂在面板头部（否则按钮写了也没人看得到）。
  const panel = slice('function ZentaoPanel({ t, floating })', 'function ZentaoIcon(')
  assert.match(panel, /h\(ModeToggle, \{ t, floating: floating === true \}\)/, '切换按钮要挂在面板头部')
})

test('面板按所处模式自适应留白（浮层窗口小，不该用主区域的大留白）', () => {
  const panel = slice('function ZentaoPanel({ t, floating })', 'function ZentaoIcon(')
  assert.match(panel, /padding: floating \? '12px 14px' : '18px 20px'/, '浮层用更紧凑的留白')
})

// ---------- 交互细节 ----------

test('Esc：焦点在对话输入框时不抢（浮层的意义就是对话同时可用）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /insideFloat/, '要判断焦点是否在浮层内')
  assert.match(floatFn, /editable/, '要判断焦点是否在可编辑控件里')
  assert.match(floatFn, /if \(!insideFloat && editable\) return/, '焦点在别的输入框时应让给宿主')
})

test('Esc：用 capture 阶段处理，避免宿主先改掉焦点', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /addEventListener\('keydown', onKeyDown, true\)/, 'capture 阶段')
})

test('窄屏：退化为全屏浮层（不拖动不缩放）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /const boxStyle = stacked\s*\n\s*\? \{ position: 'absolute', inset: 12/, '窄屏走 inset 铺满')
  assert.match(floatFn, /onPointerDown: stacked \? undefined :/, '窄屏不绑定拖动')
  assert.match(source, /width < FLOAT_STACK_BREAKPOINT/, '有断点判断')
  // 窄屏不显示缩放把手。
  assert.match(floatFn, /stacked\s*\n\s*\? null/, '窄屏不渲染缩放把手')
})

test('拖拽：只在结束时落盘一次（不是每一帧都写）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  const upBlock = floatFn.slice(floatFn.indexOf('const onUp'))
  assert.match(upBlock, /writeFloatRect\(latest\)/, '结束时写盘')
  // 移动处理里不应出现写盘。
  const moveBlock = floatFn.slice(floatFn.indexOf('const onMove'), floatFn.indexOf('const onUp'))
  assert.doesNotMatch(moveBlock, /writeFloatRect/, '拖动过程中不落盘')
})

test('拖拽：指针捕获失败也能用（不 try 会让 setPointerCapture 抛错中断拖拽）', () => {
  const floatFn = slice('function WorkbenchFloat(', 'const REFRESH = {')
  assert.match(floatFn, /setPointerCapture\(event\.pointerId\)/, '要尝试指针捕获')
  assert.match(floatFn, /catch \{\s*\/\/ 指针捕获不支持/, '捕获失败要吞掉')
})

test('i18n：浮层文案中英文都齐', () => {
  for (const key of ['float.close', 'float.resize']) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
})

test('偏好键带插件前缀（浮层位置不会与其他插件冲突）', () => {
  const keys = slice("const PREF_PREFIX = 'dsh-personal-workbench.'", 'function viewPrefKey')
  assert.match(keys, /floatRect: `\$\{PREF_PREFIX\}floatRect\.v1`/, '位置键要带前缀且带版本号')
})
