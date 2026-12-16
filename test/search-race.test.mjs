/**
 * 搜索竞态守卫测试。
 *
 * 背景（独立审阅报告的中风险项，评估后升级为"立刻做"）：
 *   `SearchBox.run` 在 await 之后没有任何序号校验，后到的旧响应会覆盖新结果。
 *
 * 为什么比其他列表更需要这个守卫 —— 实测耗时：
 *   /search 单次 17–61 秒（慢在禅道服务端的全文检索，不是本插件），
 *   而对照的普通列表接口只要 1.4 秒。耗时极差 40 秒以上，
 *   意味着"先发后到"不是边界情况而是必然：
 *   用户搜「测试」（61s 才回），等不及搜「登录」（17s 就回），
 *   界面先显示「登录」的结果，再被迟到的「测试」结果覆盖。
 *
 * 本测试锁住守卫的存在与写法（`isCurrent` 必须在 await 之前取）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 取 SearchBox 的函数体。边界必须是**确实存在**的下一个函数，否则会切到文件末尾。 */
function searchBox() {
  const start = src.indexOf('function SearchBox(')
  assert.ok(start >= 0, '未找到 SearchBox')
  // 向后找下一个同级函数定义
  const rest = src.slice(start + 10)
  const m = rest.match(/\n    function [A-Z]\w*\(/)
  assert.ok(m, '未找到 SearchBox 的结束边界（下一个函数）')
  return src.slice(start, start + 10 + m.index)
}

const box = searchBox()

test('SearchBox 声明了竞态守卫', () => {
  assert.match(box, /const latest = useLatest\(\)/, 'SearchBox 应有 useLatest 守卫')
})

test('守卫在 await 之前取值（放后面会永远不相等）', () => {
  // `useLatest()` 每次调用自增序号并返回判定函数；若在 await 之后取，
  // 拿到的是自增后的新序号，`seq.current === mine` 恒真 —— 守卫形同虚设。
  const awaitAt = box.indexOf('await api(`/search?')
  assert.ok(awaitAt > 0, '未找到搜索请求的 await')

  // ⚠️ 不能只断言"存在一处且它在 await 之前"。
  // 注入验证发现：在 await 之后**再取一次**（覆盖前面那个绑定）同样会让守卫失效，
  // 而当时测试照样通过 —— 因为前面那行还在。所以要求 await 之后**不得再调用** latest()。
  const afterAwait = box.slice(awaitAt, box.indexOf('}, [keyword])'))
  assert.doesNotMatch(
    afterAwait,
    /latest\(\)/,
    'await 之后不得再调用 latest()：那会把序号推进，使守卫永远判定为"仍是最新"',
  )

  const callAt = box.indexOf('const isCurrent = latest()')
  assert.ok(callAt >= 0, '应有 const isCurrent = latest()')
  assert.ok(callAt < awaitAt, 'isCurrent 必须在 await 之前取')
})

test('成功与失败两条路径都检查守卫', () => {
  // 只守成功路径是不够的：慢请求失败后回来，同样会把新结果覆盖成一个错误提示。
  const okPath = box.slice(box.indexOf('await api(`/search?'), box.indexOf('} catch (error)'))
  assert.match(okPath, /if \(!isCurrent\(\)\) return/, '成功路径应检查守卫')
  const catchPath = box.slice(box.indexOf('} catch (error)'), box.indexOf('}, [keyword])'))
  assert.match(catchPath, /if \(!isCurrent\(\)\) return/, '失败路径也应检查守卫')
})

test('守卫检查在 setState 之前（否则已经写进去了）', () => {
  const seg = box.slice(box.indexOf('const isCurrent = latest()'))
  const ready = seg.indexOf("setState({ kind: 'ready'")
  const guardBeforeReady = seg.lastIndexOf('if (!isCurrent()) return', ready)
  assert.ok(guardBeforeReady >= 0 && guardBeforeReady < ready, 'setState(ready) 之前必须有守卫检查')
})

test('项目内所有列表类组件都用了守卫（搜索不再是漏网的那个）', () => {
  // 评估时的判断依据：其它 7 个列表都已用 useLatest 补齐，搜索是唯一遗漏。
  const uses = (src.match(/const latest = useLatest\(\)/g) ?? []).length
  assert.ok(uses >= 9, `应有 9 处使用（搜索 + 其余列表），实际 ${uses}`)
})

test('useLatest 的实现符合约定（自增序号 + 返回判定函数）', () => {
  const i = src.indexOf('function useLatest()')
  assert.ok(i >= 0, '未找到 useLatest 定义')
  const def = src.slice(i, i + 400)
  assert.match(def, /const seq = useRef\(0\)/, '应基于 useRef 计数')
  assert.match(def, /seq\.current \+= 1/, '每次调用应自增')
  assert.match(def, /return \(\) => seq\.current === mine/, '应返回"是否仍是最新"的判定函数')
})
