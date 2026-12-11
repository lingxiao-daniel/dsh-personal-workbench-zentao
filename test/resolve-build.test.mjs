/**
 * 「解决」动作的解决版本字段测试。
 *
 * 真实问题（用户截图 + 录屏）：点「解决」时，解决版本是一个**空白文本框**，
 * 没有候选。而禅道网页上它是一个 picker：
 *   录制 `2026_12_11 13_52_57` 里点开 `pick-_pick150`，
 *   从 `V1.0.3（Flow）/Flow-1.0.3-beta5` 这类里选。
 *
 * 空白文本框的问题不只是"不好用"：
 * 用户不知道要填 ID 还是版本名，填错了禅道不会拦（字段是自由文本），
 * 结果版本归属就是错的——与 openedBuild 那个坑同类。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'client.js'), 'utf8')

function slice(start, end) {
  const a = src.indexOf(start)
  assert.ok(a >= 0, `未找到：${start}`)
  const b = src.indexOf(end, a + start.length)
  assert.ok(b > a, `未找到：${end}`)
  return src.slice(a, b)
}

const actionsFor = slice('function actionsFor(', 'function ActionBar(')
const actionBar = slice('function ActionBar(', 'function sessionPrompt(')

test('解决版本是可输入筛选的下拉，不是纯文本框', () => {
  // 曾经是 `kind: 'text'` —— 一个空白框，用户不知道填什么。
  assert.match(actionsFor, /key: 'resolvedBuild', kind: 'combo'/, 'resolvedBuild 应为 combo')
  assert.doesNotMatch(
    actionsFor,
    /resolvedBuild', kind: 'text'/,
    '不得退回纯文本框',
  )
})

test('解决版本候选按该缺陷的产品拉取（branch 0 = 全量合集）', () => {
  // 实测：branch 0 返回该产品的全部 build（产品 63 有 41 个，含各分支），
  // 而具体分支只回自己那几条。缺陷本身没有 branch 字段，所以用合集更稳。
  assert.match(actionBar, /open\.id !== 'resolve'/, '只在该动作下拉取')
  assert.match(actionBar, /item\?\.product/, '应按缺陷的产品拉')
  assert.match(actionBar, /branchID=0/, '用 branch 0 取全量合集')
  assert.match(actionBar, /setBuildOptions/, '应保存候选')
})

test('候选注入到 resolve 字段上，且不改动 actionsFor 的纯函数性', () => {
  assert.match(actionBar, /const fieldsOf = /, '应有注入函数')
  assert.match(actionBar, /f\.key === 'resolvedBuild'.*options: buildOptions/s, '应只覆盖 resolvedBuild 的 options')
  // 渲染与校验都必须走 fieldsOf，否则注入只对其中一个生效
  assert.match(actionBar, /fieldsOf\(open\)\.map/, '渲染应走 fieldsOf')
  assert.match(actionBar, /fieldsOf\(open\)\.find/, '必填校验应走 fieldsOf')
})

test('拉取有竞态保护（快速切换缺陷不会写错候选）', () => {
  assert.match(actionBar, /let alive = true/, '应有 alive 标记')
  assert.match(actionBar, /if \(!alive\) return/, '应收敛过期响应')
  assert.match(actionBar, /return \(\) => \{ alive = false \}/, '应清理')
})

test('resolve 字段顺序：解决方案 → 解决版本 → 指派 → 备注', () => {
  // owner / comment 是共享常量（`{ key: 'assignedTo' ...}` / `{ key: 'comment' ...}`），
  // 在 resolve 里以变量名出现，所以要断言变量名而不是 field.xxx 字面量。
  const order = ['field.resolution', 'field.resolvedBuild', 'owner,', 'comment,']
  let last = -1
  for (const k of order) {
    // 只在 resolve 那一段里找，避免匹配到别的动作里的同名字段
    const at = actionsFor.indexOf(`id: 'resolve'`)
    const seg = actionsFor.slice(at, actionsFor.indexOf('id: \'close\'', at))
    const pos = seg.indexOf(k)
    assert.ok(pos >= 0, `resolve 应含 ${k}（实得 ${pos}）`)
    assert.ok(pos > last, `${k} 顺序不对`)
    last = pos
  }
})
