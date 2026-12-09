/**
 * 到期热力图「翻页」测试。
 *
 * 背景：热力图原来固定显示未来 4 周，**不能翻页**——
 * 于是"上周有哪些排期""下个月有哪些排期"都无从查看。
 * 而热力图的用途恰恰是横向比较时间分布，只能看 4 周等于大部分排期都看不见。
 *
 * 本测试的重心不是"按钮画没画出来"，而是四条**可证伪**的契约：
 *   1. 窗口锚在**本周一**：offset=0 时窗口必须正好是本周一到周日
 *   2. 往前/往后翻是**整周平移**：窗口首日仍是周一，且与今天是周几无关
 *   3. 偏移必须被**夹住**（±maxWeeks），否则能翻到几十年后
 *   4. 往前翻必须能看到**历史排期**（逾期未完成的条目落在过去）
 *
 * 前三条用**真实实现**（切源码执行 heatmapWindow / clampWeekOffset），
 * 第 4 条做源码断言。刻意不重写一份逻辑，否则测的只是抄写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 从源码切一段（保证测的是真实实现）。 */
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return source.slice(start, end)
}

/** 取出真实的 heatmapWindow + clampWeekOffset + dayMs，在桩环境里执行。 */
function buildHelpers() {
  const code = `
    /** 与 client.js 一致的日期解析（只读，无副作用）。 */
    function dayMs(value) {
      const text = String(value ?? '').slice(0, 10)
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(text)) return 0
      const time = Date.parse(text + 'T00:00:00')
      return Number.isFinite(time) ? time : 0
    }
    ${slice('function clampWeekOffset(', 'function heatmapWindow(')}
    ${slice('function heatmapWindow(', '/** 状态分布：')}
    return { heatmapWindow, clampWeekOffset, dayMs }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)()
}

const { heatmapWindow, clampWeekOffset } = buildHelpers()

/** 星期几（0=周日，1=周一…）。 */
const weekdayOf = (iso) => new Date(`${iso}T00:00:00`).getDay()

test('窗口：offset=0 必须正好是「本周一 ~ 周日」', () => {
  // 2026-12-09 是周三 → 本周一是 12-07。
  const days = heatmapWindow('2026-12-09', 0)
  assert.equal(days.length, 28, '默认 4 周 = 28 天')
  assert.equal(days[0], '2026-12-07', '窗口首日应是本周一')
  assert.equal(days[6], '2026-12-13', '第一周结束应是周日')
  assert.equal(days[27], '2027-01-03', '第 4 周结束应是周日')
  assert.equal(weekdayOf(days[0]), 1, '首日必须是周一')
  assert.equal(weekdayOf(days[27]), 0, '末日必须是周日')
})

test('窗口：锚点与"今天是周几"无关（周一/周三/周日都锚到同一个周一）', () => {
  const fromMonday = heatmapWindow('2026-12-07', 0)
  const fromWednesday = heatmapWindow('2026-12-09', 0)
  const fromSunday = heatmapWindow('2026-12-13', 0)
  assert.equal(fromMonday[0], '2026-12-07')
  assert.equal(fromWednesday[0], '2026-12-07', '周三看，窗口仍从本周一开始')
  assert.equal(fromSunday[0], '2026-12-07', '周日看，窗口仍从本周一开始（不是下周一）')
  assert.deepEqual(fromMonday, fromWednesday)
  assert.deepEqual(fromMonday, fromSunday)
})

test('窗口：按整周平移，首日仍是周一', () => {
  const base = heatmapWindow('2026-12-09', 0)
  const prev = heatmapWindow('2026-12-09', -1)
  const next = heatmapWindow('2026-12-09', 1)
  assert.equal(prev[0], '2026-11-30', '往前 1 周 → 上一个周一（比本周一早 7 天）')
  assert.equal(next[0], '2026-12-14', '往后 1 周 → 下一个周一（比本周一晚 7 天）')
  assert.equal(weekdayOf(prev[0]), 1, '往前翻后首日仍是周一')
  assert.equal(weekdayOf(next[0]), 1, '往后翻后首日仍是周一')
  // 平移量恰好 7 天。
  const shiftDays = (a, b) => (Date.parse(`${b}T00:00:00`) - Date.parse(`${a}T00:00:00`)) / 86400000
  assert.equal(shiftDays(base[0], prev[0]), -7, '往前 1 周 = 首日早 7 天')
  assert.equal(shiftDays(base[0], next[0]), 7, '往后 1 周 = 首日晚 7 天')
  // ⚠️ 4 周窗口按 1 周平移**必然重叠** 3 周，这是滑动窗口的正常语义，
  //    不要误以为"该不重叠"——按钮实际按 ±4 整页翻（见下一条）。
  assert.ok(prev.includes(base[0]), '按 1 周平移时与本周窗口重叠是正常的')
})

test('窗口：按钮按 ±4 整页翻，前后页与本页不重叠', () => {
  // 按钮用的是 shift(±4)：移动整个 4 周窗口，因此页与页之间**不重叠**。
  const base = heatmapWindow('2026-12-09', 0)
  const prevPage = heatmapWindow('2026-12-09', -4)
  const nextPage = heatmapWindow('2026-12-09', 4)
  assert.equal(prevPage[0], '2026-11-09', '往前一整页 → 首日早 28 天')
  assert.equal(prevPage[27], '2026-12-06', '往前一整页的末日 = 本周一的前一天')
  assert.equal(nextPage[0], '2027-01-04', '往后一整页 → 首日晚 28 天')
  assert.equal(weekdayOf(prevPage[0]), 1, '整页翻后首日仍是周一')
  assert.equal(weekdayOf(nextPage[0]), 1, '整页翻后首日仍是周一')
  // 整页翻必须**不重叠**，否则"翻页"就是原地打转。
  assert.ok(!prevPage.includes(base[0]), '往前一整页不该与本周窗口重叠')
  assert.ok(!nextPage.includes(base[27]), '往后一整页不该与本周窗口重叠')
  assert.ok(!base.includes(prevPage[27]), '本周窗口不该含上一页的末日')
})

test('窗口：往前翻必须能看到历史日期（逾期排期所在的过去）', () => {
  // 2026-12-09 往前翻 8 周 → 应覆盖 10 月中旬，足以看到历史排期。
  const past = heatmapWindow('2026-12-09', -8)
  assert.ok(past[0] < '2026-12-09', '往前翻后窗口首日应早于今天')
  assert.ok(past.includes('2026-10-14'), `应覆盖 10-14，实际首日 ${past[0]}`)
  // 而且窗口整体都在过去：这样"逾期未完成"的条目才有地方显示。
  assert.ok(past[27] < '2026-12-09', '往前翻 8 周后整个窗口都在过去')
})

test('窗口：往后翻能看到更远的计划日期', () => {
  const future = heatmapWindow('2026-12-09', 8)
  assert.ok(future[0] > '2026-12-09', '往后翻后窗口首日应晚于今天')
  assert.ok(future.includes('2027-02-03'), `应覆盖 2027-02-03，实际首日 ${future[0]}`)
})

test('窗口：非法日期返回空数组（不抛错、不画错格子）', () => {
  assert.deepEqual(heatmapWindow('', 0), [])
  assert.deepEqual(heatmapWindow('not-a-date', 0), [])
  assert.deepEqual(heatmapWindow('2026-13-45', 0), [])
})

test('翻页上限：偏移被夹在 ±maxWeeks 之内', () => {
  const MAX = 104
  assert.equal(clampWeekOffset(0, 4, MAX), 4)
  assert.equal(clampWeekOffset(0, -4, MAX), -4)
  assert.equal(clampWeekOffset(MAX, 4, MAX), MAX, '到上限后再往后仍停在上限')
  assert.equal(clampWeekOffset(-MAX, -4, MAX), -MAX, '到下限后再往前仍停在下限')
  // 连续猛翻也不会越过上限（这是"按住按钮翻到几十年后"的防线）。
  let cur = 0
  for (let i = 0; i < 500; i += 1) cur = clampWeekOffset(cur, 4, MAX)
  assert.equal(cur, MAX, '连续 500 次往后必须停在上限')
  let back = 0
  for (let i = 0; i < 500; i += 1) back = clampWeekOffset(back, -4, MAX)
  assert.equal(back, -MAX, '连续 500 次往前必须停在下限')
})

test('翻页上限：脏输入不让偏移变成 NaN（否则窗口直接塌掉）', () => {
  const MAX = 104
  assert.equal(clampWeekOffset(undefined, 4, MAX), 4, 'undefined 当 0 处理')
  assert.equal(clampWeekOffset(null, 4, MAX), 4, 'null 当 0 处理')
  assert.equal(clampWeekOffset('abc', 4, MAX), 4, '非数字当 0 处理')
  assert.equal(clampWeekOffset(0, 'abc', MAX), 0, '非法增量当 0 处理')
  assert.ok(Number.isFinite(clampWeekOffset(NaN, 4, MAX)), '结果必须有限')
})

test('组件：翻页控件真的接上了 shift / 回本周 / 上下限禁用', () => {
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  assert.match(comp, /shift\(-4\)/, '必须有"往前 4 周"')
  assert.match(comp, /shift\(4\)/, '必须有"往后 4 周"')
  assert.match(comp, /setOffset\(0\)/, '必须有"回到本周"')
  assert.match(comp, /clampWeekOffset\(cur, delta, MAX_WEEKS\)/, 'shift 必须走夹取函数')
  // 到上限要禁用：否则"按了没反应"且用户不知道为什么。
  assert.match(comp, /disabled: offset <= -MAX_WEEKS/, '到往前上限必须禁用')
  assert.match(comp, /disabled: offset >= MAX_WEEKS/, '到往后上限必须禁用')
  assert.match(comp, /disabled: offset === 0/, '已在原点时"本周"应禁用')
})

test('组件：位置感——必须显示当前窗口的范围与距本周多远', () => {
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  assert.match(comp, /rangeLabel/, '必须显示窗口日期范围（否则翻页后不知道看的是哪段）')
  assert.match(comp, /chart\.weeksAway/, '必须标注距本周多少周')
  assert.match(comp, /chart\.rangeLimit/, '到上限要有明确提示')
})

test('逾期提示：必须跟着窗口走，不能再说"未显示"', () => {
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  // 往前翻后逾期条目**可能就在窗口里**，固定口径会把"看得见"说成"没显示"。
  assert.match(comp, /windowIsos/, '必须算出当前窗口的日期集合')
  assert.match(comp, /hiddenOverdueCount/, '必须只统计窗口外的逾期条目')
  assert.doesNotMatch(comp, /\boverdueCount\b/, '不得再使用固定口径的 overdueCount')
})

test('i18n：翻页相关文案中英双语齐全', () => {
  // 每个键会出现多次（中文字典 + 英文字典 + 使用处），所以不能只数出现次数——
  // 要确认**两个字典里各有一个定义**，这才是"双语齐全"的真正含义。
  const zhBlock = source.slice(source.indexOf('const zh = {'), source.indexOf('const en = {'))
  const enBlock = source.slice(source.indexOf('const en = {'), source.indexOf('function t('))
  assert.ok(zhBlock.length > 0 && enBlock.length > 0, '应能切出中英两个字典')
  for (const key of ['chart.prevWeeks', 'chart.nextWeeks', 'chart.thisWeek', 'chart.weeksAway', 'chart.rangeLimit']) {
    assert.match(zhBlock, new RegExp(`'${key.replace('.', '\\.')}':`), `中文字典缺 ${key}`)
    assert.match(enBlock, new RegExp(`'${key.replace('.', '\\.')}':`), `英文字典缺 ${key}`)
  }
  // 逾期文案改成"不在此范围"，因为窗口可以移动了。
  assert.match(source, /'chart\.overdueHidden': '逾期 \{n\} 项不在此范围'/, '中文应为"不在此范围"')
  assert.match(source, /'chart\.overdueHidden': '\{n\} overdue outside this range'/, '英文对应')
})

test('组件：窗口必须真的接到当前 offset 上（防"翻页按钮空转"）', () => {
  // 🔴 这条是**注入实验逼出来的**：一开始只测 heatmapWindow 的纯逻辑，
  //    结果把组件里 `heatmapWindow(todayStr, offset)` 改成固定传 0
  //    （即按钮点了但窗口不动），14 条测试**全绿**。
  //    纯函数测对了、接线错了——测了个寂寞。所以必须显式锁住接线。
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  assert.match(
    comp,
    /heatmapWindow\(todayStr, offset\)/,
    '窗口必须用当前 offset 计算；写成固定值会让翻页按钮变成空转',
  )
  assert.doesNotMatch(
    comp,
    /heatmapWindow\(todayStr, 0\)/,
    '不得把 offset 写死为 0（那等于没有翻页）',
  )
  // shift 必须真的改 offset（而不是只改了个没人读的东西）。
  assert.match(comp, /setOffset\(\(cur\) => clampWeekOffset\(cur, delta, MAX_WEEKS\)\)/, 'shift 必须写入 offset 状态')
})

test('布局安全：翻页行必须"单行且不溢出"（不得靠换行，否则加高固定区）', () => {
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  // 精确切出**翻页行容器本身**：从容器开始到星期标题行之前。
  // 不能切到 legend（那里有 flexWrap，会造成假报警——第一版就是这样误报的）。
  const rowStart = comp.indexOf("color: C.dim, minWidth: 0 } }")
  assert.ok(rowStart >= 0, '未找到翻页行容器')
  const rowEnd = comp.indexOf('// 星期标题行')
  assert.ok(rowEnd > rowStart, '未找到星期标题行边界')
  const rowBlock = comp.slice(rowStart, rowEnd)
  // 匹配的是**属性写法** `flexWrap:`，而不是裸词——
  // 注释里恰好解释了"不能用 flexWrap"，裸词匹配会被自己那句话绊倒（已踩过）。
  assert.doesNotMatch(rowBlock, /flexWrap\s*:/, '翻页行不得换行（会加高固定区）')
  // 卡片 minWidth 只有 320，翻页态内容约需 356 → 必须有可收缩项 + 省略号。
  assert.match(rowBlock, /textOverflow: 'ellipsis'/, '标题必须可省略，否则窄卡片会溢出')
  assert.match(rowBlock, /minWidth: 0/, '收缩容器必须有 minWidth:0，否则 flex 不肯收缩')
  // 按钮与范围标签不参与收缩：否则"本周"被压成"本"就不可读了。
  assert.match(comp, /flexShrink: 0/, '按钮/标签不得被压扁')
})

test('高度中性：翻页控件不得新增一行（浮层下限 920 是按实测固定区校准的）', () => {
  // 浮层内容高度下限 920 是拿"固定区实测 679px"校准的，历史上因为把固定区
  // 估小而连续踩坑三次。翻页控件若另起一行会让固定区变高，920 就不再够用。
  // 所以它必须并入原有标题行，且父级不再单独渲染标题。
  const comp = slice('/** 到期负载热力图', '/** 状态分布：')
  assert.match(comp, /t\('chart\.heatmap'\)/, '标题应由 HeatmapChart 自己渲染（与控件同一行）')
  // 父级那块不再单独画标题，否则出现两个标题 + 多一行。
  const tile = source.slice(source.indexOf('h(HeatmapChart, { items, t, selectedDay'))
  const before = source.slice(Math.max(0, source.indexOf('h(HeatmapChart, { items, t, selectedDay') - 400), source.indexOf('h(HeatmapChart, { items, t, selectedDay'))
  assert.doesNotMatch(before, /t\('chart\.heatmap'\)/, '父级不应再单独渲染热力图标题')
  assert.ok(tile.length > 0)
})
