/**
 * 缺陷列表「循环翻页取满」测试（方案 A）。
 *
 * 背景（真实数据实证）：
 *   本机实测的某个大产品在「全部」页签下作用域内有 **1754** 条缺陷，
 *   而前端只请求 `page=1&limit=1000`，服务端 `pageOf()` 又把结果 `slice` 到 1000。
 *   于是第 1001 条起**没有任何入口**——界面上既不提示"还有 N 条未显示"，
 *   翻页控件也到不了。用户只会看到"数据莫名少一截"。
 *
 *   （刻意不写具体产品名与编号：仓库是公开的，真实业务标识不该进版本库。）
 *
 *   实测服务端本来就是"全量扫 → 本地筛 → 切片"，
 *   所以第 2 页是**缓存命中**（0ms / 0 次禅道往返），循环取满是廉价的。
 *
 * 本测试的重心不是"能不能画出来"，而是三条**可证伪**的契约：
 *   1. 必须真的翻页，直到取满 `recTotal`（不是只取第一页）
 *   2. 重复页必须按 id 去重（越界页会重复吐最后一页）
 *   3. 万一还是被截断，必须**显式可见**，不能静默丢弃
 *
 * 第 1、2 条用**可执行的桩**验证真实逻辑；第 3 条做源码断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/**
 * 从源码切出真实的翻页实现，并在桩环境里执行它。
 *
 * 为什么切源码而不是重写一份：重写的副本会漂移，
 * 测了半天测的是"我以为的实现"。切出来的这段就是浏览器里跑的那段。
 */
function runPaging(pages) {
  const start = source.indexOf('const PAGE_SIZE = 1000')
  assert.ok(start >= 0, '未找到翻页实现起点（PAGE_SIZE 定义）')
  const endMarker = "setState({ kind: 'ready', bugs: collected"
  const end = source.indexOf(endMarker, start)
  assert.ok(end > start, '未找到翻页实现终点')
  // 收尾那行也带上（它算 truncated），直到该行结束。
  const tailEnd = source.indexOf('\n', end) + 1
  const body = source.slice(start, tailEnd)

  const calls = []
  const code = `
    const api = async (url) => {
      const parsed = new URL('http://x' + url)
      const pageID = Number(parsed.searchParams.get('page'))
      const limit = Number(parsed.searchParams.get('limit'))
      __calls.push({ pageID, limit })
      const page = __pages[String(pageID)] ?? { bugs: [], pager: { recTotal: __recTotal } }
      return page
    }
    const isCurrent = () => true
    let __state = null
    const setState = (v) => { __state = v }
    const product = 990001
    const serverView = 'all'
    const __recTotal = ${Number(pages.__recTotal ?? 0)}
    ;(async () => {
      ${body}
      __done(__state)
    })()
  `
  return new Promise((resolve, reject) => {
    try {
      // eslint-disable-next-line no-new-func
      new Function('__pages', '__calls', '__done', code)(pages, calls, (state) => resolve({ state, calls }))
    } catch (failure) {
      reject(failure)
    }
  })
}

test('翻页：取满 recTotal 才停（1754 条的大产品必须翻到第 2 页）', async () => {
  // 复刻实测形状：作用域内 1754 条，单页上限 1000。
  // 编号刻意用 9xxxxx 合成区间，避开真实禅道缺陷编号段，防止夹具被误当成真实数据。
  const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: 900000 - i }))
  const page2 = Array.from({ length: 754 }, (_, i) => ({ id: 890000 - i }))
  const { state, calls } = await runPaging({
    __recTotal: 1754,
    1: { bugs: page1, pager: { recTotal: 1754 } },
    2: { bugs: page2, pager: { recTotal: 1754 } },
  })

  assert.equal(calls.length, 2, `必须请求 2 页，实际 ${calls.length} 页`)
  assert.deepEqual(calls.map((c) => c.pageID), [1, 2], '页码顺序应为 1、2')
  assert.equal(state.bugs.length, 1754, '必须取满 1754 条（这正是此前丢掉的 754 条）')
  assert.equal(state.truncated, false, '取满后不应标记为截断')
  assert.equal(new Set(state.bugs.map((b) => b.id)).size, 1754, '不应有重复 id')
})

test('翻页：越界页重复吐最后一页时必须按 id 去重', async () => {
  // 禅道少数接口在越界时会重复返回最后一页（见 index.js paged() 的同款处理）。
  const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: 1000 - i }))
  // 与 page1 的 id 区间**不重叠**（1000..1 vs 1200..1001），
  // 否则"去重"会把正常的两页也合并，测的就不是越界重复了。
  const page2 = Array.from({ length: 200 }, (_, i) => ({ id: 1200 - i }))
  const { state, calls } = await runPaging({
    __recTotal: 1200,
    1: { bugs: page1, pager: { recTotal: 1200 } },
    2: { bugs: page2, pager: { recTotal: 1200 } },
    // 第 3 页是第 2 页的**重复**（越界行为）
    3: { bugs: page2, pager: { recTotal: 1200 } },
  })

  assert.equal(state.bugs.length, 1200, `去重后应为 1200，实际 ${state.bugs.length}`)
  assert.equal(new Set(state.bugs.map((b) => b.id)).size, 1200, '不应有重复 id')
  assert.equal(calls.length, 2, '取满 1200 后应停止，不再请求第 3 页')
})

test('翻页：空页立即停止（不靠 MAX_PAGES 兜底）', async () => {
  const { calls, state } = await runPaging({
    __recTotal: 0,
    1: { bugs: [], pager: { recTotal: 0 } },
  })
  assert.equal(calls.length, 1, '空页应立即停止')
  assert.equal(state.bugs.length, 0)
})

test('翻页：不满一页时立即停止', async () => {
  const { calls } = await runPaging({
    __recTotal: 0,
    1: { bugs: Array.from({ length: 37 }, (_, i) => ({ id: 100 - i })), pager: { recTotal: 0 } },
  })
  assert.equal(calls.length, 1, '不满一页说明已到底，不该再请求第 2 页')
})

test('翻页：recTotal 异常大时有 MAX_PAGES 兜底，不会无限循环', () => {
  // 防御性：即使服务端 pager 撒谎，也必须能停下来。
  assert.match(source, /const MAX_PAGES = 50/, '必须有翻页上限')
  const loop = source.slice(source.indexOf('for (; pageID <= MAX_PAGES'), source.indexOf('setState({ kind: \'ready\', bugs: collected'))
  assert.match(loop, /pageID <= MAX_PAGES/, '循环必须受 MAX_PAGES 约束')
})

test('翻页：截断必须显式可见，不能静默丢弃', () => {
  // 这是本 bug 的**本质**——不是"少了几条"，而是"少了却不说"。
  assert.match(source, /truncated: recTotal > collected\.length/, 'state 必须带 truncated 标记')
  assert.match(source, /'bugs\.truncated'/, '必须有截断文案键')
  assert.match(source, /state\.truncated === true/, '截断标记必须真的渲染出来')
  // 中英双语都要有，避免英文界面下静默。
  assert.match(source, /'bugs\.truncated': '已达单次上限，仅显示 \{shown\} \/ \{total\} 条'/, '中文截断文案')
  assert.match(source, /'bugs\.truncated': 'Single-request limit reached; showing \{shown\} of \{total\}'/, '英文截断文案')
})

test('翻页：不得再回到「只取一页」的老写法', () => {
  // 反向锁：老写法是固定 page=1&limit=1000，只请求一次。
  assert.doesNotMatch(
    source,
    /page=1&limit=1000/,
    '不应再固定只请求第 1 页（这正是丢掉 754 条的根因）',
  )
  assert.match(source, /page=\$\{pageID\}&limit=\$\{PAGE_SIZE\}/, '必须按 pageID 循环请求')
})
