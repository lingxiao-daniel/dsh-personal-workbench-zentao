/**
 * 产品下拉「可输入筛选」测试。
 *
 * 需求：禅道缺陷页与需求页的产品下拉框原来只能下拉选择，要能输入筛选。
 *
 * 背景：`ComboInput` 早已存在（用于 600+ 人员的「指派给」），本次把产品下拉
 * 也换成它。但"换个控件"有几个容易漏掉的点，本测试锁住它们：
 *
 *   1. **必须是 ComboInput，不能再是原生 Select**（原生 `<select>` 不能输入）
 *   2. 产品必须有值：`all` 是聚合值，不能因为筛选交互而提交空值
 *   3. 重名产品必须能被区分——可输入筛选是按标签匹配的，同名会让用户无法判断
 *   4. 重名消歧只在**确实重名**时才加编号，否则下拉会变吵
 *   5. 筛选栏里的控件要 compact（工具条高度属于浮层固定区，920 按实测校准）
 *
 * 第 3、4 条用**真实实现**（切源码执行 productOptions），其余做源码断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return source.slice(start, end)
}

/** 取出真实的 productOptions，在桩环境里执行。 */
function buildProductOptions() {
  const code = `
    const t = (key) => (key === 'bugs.product.all' ? '全部产品' : key)
    ${slice('function productOptions(', '/** 状态分布：')}
    return { productOptions }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)().productOptions
}
const productOptions = buildProductOptions()

test('选项：首项固定是「全部产品」，其值为 all', () => {
  const options = productOptions([{ id: 7, name: '甲' }], (k) => (k === 'bugs.product.all' ? '全部产品' : k))
  assert.equal(options[0].value, 'all', '首项值必须是业务层约定的 all')
  assert.equal(options[0].label, '全部产品')
  assert.equal(options.length, 2, '一个产品 → 全部 + 1 条')
})

test('选项：无重名时不加编号（否则下拉变吵）', () => {
  const list = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }, { id: 3, name: '丙' }]
  const options = productOptions(list, (k) => k)
  const labels = options.map((o) => o.label)
  assert.deepEqual(labels, ['bugs.product.all', '甲', '乙', '丙'], '不重名就该是纯名称')
  assert.ok(!labels.some((l) => l.includes('(#')), '不重名不该出现编号')
})

test('选项：重名时补编号，且**所有同名项**都补（否则仍分不清）', () => {
  const list = [{ id: 11, name: '同名' }, { id: 22, name: '同名' }, { id: 33, name: '独名' }]
  const options = productOptions(list, (k) => k)
  const byValue = Object.fromEntries(options.map((o) => [o.value, o.label]))
  // 两条同名都要带编号：只给其中一条加编号，两条看起来仍不同但用户
  // 依然不知道另一条是哪个——而且"一个带编号一个不带"更让人困惑。
  assert.equal(byValue['11'], '同名 (#11)')
  assert.equal(byValue['22'], '同名 (#22)')
  assert.equal(byValue['33'], '独名', '不重名的项不加编号')
  // 消歧后标签必须互不相同，否则等于没消歧。
  assert.equal(new Set(options.map((o) => o.label)).size, options.length, '所有标签必须唯一')
})

test('选项：三条以上同名也全部补编号', () => {
  const list = [{ id: 1, name: 'X' }, { id: 2, name: 'X' }, { id: 3, name: 'X' }]
  const options = productOptions(list, (k) => k)
  assert.deepEqual(options.map((o) => o.label), ['bugs.product.all', 'X (#1)', 'X (#2)', 'X (#3)'])
})

test('选项：带上编号后，输入编号也能筛到（ComboInput 按 label 匹配）', () => {
  // ComboInput 的过滤是 label.toLowerCase().includes(needle)，
  // 所以把 #id 放进 label 后，输入 "22" 就能筛出 "同名 (#22)"。
  const list = [{ id: 11, name: '同名' }, { id: 22, name: '同名' }]
  const options = productOptions(list, (k) => k)
  const needle = '22'
  const hits = options.filter((o) => String(o.label).toLowerCase().includes(needle))
  assert.equal(hits.length, 1, '输入编号应只命中对应那条')
  assert.equal(hits[0].value, '22')
})

test('选项：空/脏输入不崩（产品接口异常时下拉仍要能画出来）', () => {
  assert.deepEqual(productOptions([], (k) => k), [{ value: 'all', label: 'bugs.product.all' }])
  assert.deepEqual(productOptions(null, (k) => k), [{ value: 'all', label: 'bugs.product.all' }])
  assert.deepEqual(productOptions(undefined, (k) => k), [{ value: 'all', label: 'bugs.product.all' }])
  // 缺 name 的项不应把 label 变成 "undefined"
  const options = productOptions([{ id: 5 }], (k) => k)
  assert.equal(options[1].label, '', '缺 name 时 label 应为空串而不是 "undefined"')
})

test('两个页签都用 ComboInput（不是原生 Select），并共用 productOptions', () => {
  // 缺陷页签与需求页签各一处。
  const hits = source.split('options: productOptions(products, t)').length - 1
  assert.equal(hits, 2, `两个页签都应使用 productOptions，实际 ${hits} 处`)
  // 不能再有内联拼产品选项的写法（会绕过重名消歧）。
  assert.doesNotMatch(
    source,
    /products\.map\(\(item\) => \(\{ value: String\(item\.id\), label: item\.name \}\)\)/,
    '不应再有绕过 productOptions 的内联产品选项',
  )
})

test('产品下拉必须可输入筛选（挂到 ComboInput 而非 Select）', () => {
  // ⚠️ 不能用一个固定长度的窗口去断言"后面没有 Select"——
  //    那个窗口会越界到**下一个**下拉（状态/优先级等仍是 Select），造成假失败。
  //    正确做法是精确切到该 ComboInput 的调用结束。
  for (const labelKey of ['bugs.product', 'stories.product']) {
    const at = source.indexOf(`t('${labelKey}')`)
    assert.ok(at > 0, `未找到 ${labelKey}`)
    const comboAt = source.indexOf('h(ComboInput, {', at)
    assert.ok(comboAt > at, `${labelKey} 之后应使用 ComboInput（可输入筛选）`)
    // 在 ComboInput 之前的这段里不能有 Select（否则产品用的仍是原生下拉）。
    const between = source.slice(at, comboAt)
    assert.doesNotMatch(between, /h\(Select, \{/, `${labelKey} 不应再用原生 Select（不能输入）`)
    // 取到该调用结束（以 options: productOptions(...) 收尾）再确认它属于产品下拉。
    const end = source.indexOf('options: productOptions(products, t)', comboAt)
    assert.ok(end > comboAt, `${labelKey} 的 ComboInput 应使用 productOptions`)
  }
})

test('产品下拉必须保证有值：不得提交空值（all 是聚合值）', () => {
  // ComboInput 只在选中时回调，但空值保护是**调用方**的责任：
  // 一旦 product 被置空，列表会因为 product === '' 直接不加载，界面像"卡住"。
  const guards = source.split("if (value === '') return").length - 1
  assert.ok(guards >= 2, `两个产品下拉都应有空值保护，实际 ${guards} 处`)
})

test('筛选栏里的产品下拉用 compact：不撑高工具条（固定区按实测校准）', () => {
  for (const labelKey of ['bugs.product', 'stories.product']) {
    const at = source.indexOf(`t('${labelKey}')`)
    const after = source.slice(at, at + 700)
    assert.match(after, /compact: true/, `${labelKey} 的下拉应 compact，避免撑高筛选栏`)
  }
})

test('过滤：无匹配文案走 i18n（不得再硬编码中文）', () => {
  // "无匹配"作为**字典值**和**兜底**出现是正常的；要禁止的是把它当唯一来源硬编码。
  // 所以断言的是"渲染处必须走 i18n"，而不是"这两个字不许出现"——
  // 后者会被字典里那一行绊倒（第一版就是这样误报的）。
  assert.match(source, /t\?\.\('combo\.noMatch'\)/, '应通过 i18n 取无匹配文案')
  // 渲染处（ComboInput 内）不得直接用字符串字面量渲染无匹配提示。
  const combo = slice('function ComboInput(', 'function FormField(')
  assert.match(combo, /t\?\.\('combo\.noMatch'\)/, 'ComboInput 内应走 i18n')
  assert.doesNotMatch(combo, /h\(\s*'div',\s*\{[^)]*\},\s*'无匹配'\s*\)/, 'ComboInput 内不得硬编码无匹配')
  // 中英两个字典都要有。
  const zhBlock = source.slice(source.indexOf('const zh = {'), source.indexOf('const en = {'))
  const enBlock = source.slice(source.indexOf('const en = {'), source.indexOf('function t('))
  assert.match(zhBlock, /'combo\.noMatch':/, '中文字典缺 combo.noMatch')
  assert.match(enBlock, /'combo\.noMatch':/, '英文字典缺 combo.noMatch')
  assert.match(zhBlock, /'combo\.filterPlaceholder':/, '中文字典缺 combo.filterPlaceholder')
  assert.match(enBlock, /'combo\.filterPlaceholder':/, '英文字典缺 combo.filterPlaceholder')
})
