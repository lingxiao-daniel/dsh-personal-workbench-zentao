/**
 * 缺陷严重程度 / 优先级的取值域与文案测试。
 *
 * 背景（真实事故）：这两组枚举原来是**猜的**，全错：
 *   代码写的 severity = 1致命/2严重/3一般/4提示
 *   禅道实际     severity = 2严重/3较大/4一般/5较小
 *   代码写的 pri     = 1紧急/2高/3中/4低
 *   禅道实际     pri     = 1 P0/2 P1/3 P2
 *
 * 后果不是"显示得不好看"，而是**语义错位**：
 * 用户看到的「一般」在禅道里其实是「较大」，而「较小」根本没有对应项。
 *
 * 权威来源：禅道「提 Bug」页里自带的 picker 定义
 *   severityPicker items = {"0":"","2":"严重","3":"较大","4":"一般","5":"较小"}
 *   priPicker      items = {"1":"P0","2":"P1","3":"P2"}
 * 并用 300 条真实缺陷交叉验证：severity 只落在 2/3/4/5，pri 只落在 1/2/3。
 *
 * 本测试锁住：取值域、文案、以及"不得出现越界键"。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')
const indexSrc = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** 从 index.js 取一张映射表并解析成对象。 */
function parseMap(src, name) {
  const m = src.match(new RegExp(`const ${name}\\s*=\\s*\\{([^}]*)\\}`))
  assert.ok(m, `未找到 ${name}`)
  const out = {}
  for (const pair of m[1].split(',')) {
    const kv = pair.match(/(\d+)\s*:\s*'([^']*)'/)
    if (kv) out[Number(kv[1])] = kv[2]
  }
  return out
}

const severity = parseMap(indexSrc, 'SEVERITY_TEXT')
const pri = parseMap(indexSrc, 'PRI_TEXT')

test('严重程度：取值域是 2-5，与禅道 severityPicker 一致', () => {
  assert.deepEqual(Object.keys(severity).map(Number).sort((a, b) => a - b), [2, 3, 4, 5],
    '严重程度必须是 2/3/4/5 —— 1 和 6 都不存在')
})

test('严重程度：文案逐项等于禅道原文', () => {
  assert.equal(severity[2], '严重')
  assert.equal(severity[3], '较大')
  assert.equal(severity[4], '一般')
  assert.equal(severity[5], '较小')
})

test('严重程度：不得残留旧的错误文案（致命/建议/提示）', () => {
  for (const wrong of ['致命', '建议', '提示']) {
    assert.ok(!Object.values(severity).includes(wrong), `不该再出现「${wrong}」`)
  }
  // 1 号位不该有定义（禅道没有这个值）
  assert.equal(severity[1], undefined, '不该定义 severity=1')
})

test('优先级：取值域是 1-3，与禅道 priPicker 一致', () => {
  assert.deepEqual(Object.keys(pri).map(Number).sort((a, b) => a - b), [1, 2, 3],
    '优先级必须是 1/2/3 —— 4 不存在')
  assert.equal(pri[4], undefined, '不该定义 pri=4')
})

test('优先级：文案是 P0/P1/P2，不是形容词', () => {
  assert.equal(pri[1], 'P0')
  assert.equal(pri[2], 'P1')
  assert.equal(pri[3], 'P2')
  for (const wrong of ['紧急', '高', '中', '低']) {
    assert.ok(!Object.values(pri).includes(wrong), `不该再把 pri 译成「${wrong}」`)
  }
})

test('client.js 的 i18n 与 index.js 的映射表必须一致', () => {
  // 这两处曾经自相矛盾：index 里 4 号叫「建议」，client 里叫「提示」。
  const zhStart = clientSrc.indexOf('const zh = {')
  const enStart = clientSrc.indexOf('const en = {')
  const zh = clientSrc.slice(zhStart, enStart)

  for (const [code, label] of Object.entries(severity)) {
    assert.match(zh, new RegExp(`'severity\\.${code}': '${label}'`), `中文 severity.${code} 应为「${label}」`)
  }
  for (const [code, label] of Object.entries(pri)) {
    assert.match(zh, new RegExp(`'pri\\.${code}': '${label}'`), `中文 pri.${code} 应为「${label}」`)
  }
})

test('选项生成器只产出现存的值（不含越界的 1 或 4）', () => {
  const sevFn = clientSrc.match(/const severityOptions = \(t\) =>([\s\S]*?)\n\n/)
  assert.ok(sevFn, '未找到 severityOptions')
  assert.doesNotMatch(sevFn[1], /'1'/, 'severityOptions 不该产出 1')
  assert.match(sevFn[1], /'5'/, 'severityOptions 应包含 5（较小）')

  const priFn = clientSrc.match(/const priOptions = \(t\) =>([^\n]*)/)
  assert.ok(priFn, '未找到 priOptions')
  assert.doesNotMatch(priFn[1], /'4'/, 'priOptions 不该产出 4')
  assert.match(priFn[1], /'3'/, 'priOptions 应包含 3（P2）')
})

test('新建表单的默认值仍是 3，与禅道 defaultValue 一致', () => {
  // 禅道提 Bug 页 severityPicker.defaultValue='3'、priPicker.defaultValue='3'
  const cb = clientSrc.slice(clientSrc.indexOf('function CreateButton('), clientSrc.indexOf('function TextInput('))
  assert.match(cb, /key: 'severity'[\s\S]{0,160}value: '3'/, '严重程度默认应为 3（较大）')
  assert.match(cb, /key: 'pri'[\s\S]{0,120}value: '3'/, '优先级默认应为 3（P2）')
})
