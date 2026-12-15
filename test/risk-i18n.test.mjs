/**
 * 风险规则 i18n 键名测试。
 *
 * 真实缺陷（独立审阅报告 i18n 项，已复核成立）：
 *   引擎产出的 `reason.code` 是 snake_case（`due_soon`/`progress_lag`/…），
 *   而 i18n 字典键是 camelCase（`risk.rule.dueSoon`/`risk.rule.progressLag`）。
 *   渲染处直接拼 `t(`risk.rule.${reason.code}`)`，中间没有任何转换。
 *
 * 宿主 locale 服务在缺键时的行为是**显示键名本身**
 * （Client Inspect 的 locale 服务文档原话："before showing the key itself"），
 * 所以用户会看到字面量 `risk.rule.due_soon`。
 *
 * 本测试锁住：转换函数正确、渲染处走转换、字典覆盖全部规则。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { assessRisk, DEFAULT_RISK_CONFIG, ruleKey, computeSummary } from '../lib/risk.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')

test('ruleKey：snake_case 规则码转成字典的 camelCase 键', () => {
  assert.equal(ruleKey('overdue'), 'overdue')
  assert.equal(ruleKey('due_soon'), 'dueSoon')
  assert.equal(ruleKey('progress_lag'), 'progressLag')
  assert.equal(ruleKey('pace_lag'), 'paceLag')
  assert.equal(ruleKey('long_running'), 'longRunning')
  assert.equal(ruleKey('stalled'), 'stalled')
  assert.equal(ruleKey('blocked'), 'blocked')
  assert.equal(ruleKey('aging'), 'aging')
})

test('ruleKey：未知码原样返回，不抛错（规则增删时界面不该崩）', () => {
  assert.equal(ruleKey('brand_new_rule'), 'brand_new_rule')
  assert.equal(ruleKey(''), '')
  assert.equal(ruleKey(undefined), '')
  assert.equal(ruleKey(null), '')
})

test('引擎实际产出的每个 code，都能被 ruleKey 映射到存在的字典键', () => {
  // 真跑一遍引擎，取实际 code —— 不靠"我以为会产出哪些"
  const base = { id: 1, title: 't', source: 'zentao', kind: 'bug', status: 'active', priority: 3 }
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
  const cases = [
    { ...base, due: '2020-01-01' },
    { ...base, due: soon },
    { ...base, openedAt: '2020-01-01' },
    { ...base, kind: 'task', blocked: true },
    { ...base, kind: 'task', status: 'doing', due: soon, estimate: 40, left: 40, consumed: 1 },
  ]
  const codes = new Set()
  for (const c of cases) {
    for (const r of assessRisk(c, new Date(), DEFAULT_RISK_CONFIG).reasons ?? []) codes.add(r.code)
  }
  assert.ok(codes.size >= 3, `应至少触发 3 条规则，实际 ${codes.size}`)

  const zh = clientSrc.slice(clientSrc.indexOf('const zh = {'), clientSrc.indexOf('const en = {'))
  for (const code of codes) {
    const key = ruleKey(code)
    assert.ok(
      new RegExp(`'risk\\.rule\\.${key}':`).test(zh),
      `code="${code}" 映射成 "${key}" 后在字典里查不到 → 界面会显示字面量`,
    )
  }
})

test('字典：8 条规则中英键集完整且一一对应', () => {
  const zhStart = clientSrc.indexOf('const zh = {')
  const enStart = clientSrc.indexOf('const en = {')
  // ⚠️ 结束边界不能用 'function t(' —— 该函数不存在（t 来自宿主 locale），
  // indexOf 返回 -1 会让切片一路跑到文件末尾，把后面的代码也算进字典。
  // 用紧随字典之后、确实存在的常量作边界。
  const enEnd = clientSrc.indexOf('PALETTE', enStart)
  const zh = clientSrc.slice(zhStart, enStart)
  const en = clientSrc.slice(enStart, enEnd)
  const zhKeys = [...zh.matchAll(/'risk\.rule\.([A-Za-z_]+)'/g)].map((m) => m[1]).sort()
  const enKeys = [...en.matchAll(/'risk\.rule\.([A-Za-z_]+)'/g)].map((m) => m[1]).sort()
  assert.ok(zhKeys.length > 0, '未从 zh 字典解析出规则键，检查切片边界')
  assert.deepEqual(zhKeys, enKeys, '中英键集必须一致')
  assert.equal(zhKeys.length, 8, `应有 8 条规则，实际 ${zhKeys.length}`)
})

test('引擎在构造点带上 labelKey（一处修复，所有消费方受益）', () => {
  // 关键：映射放在 `assessRisk` 内部的 reason 构造点，
  // 而不是逐个出站口（/workitems、/risk-summary、Agent 工具…）各补一次。
  // 修复前只在 /risk-summary 补了，/workitems 仍然透传出去 —— 实测发现的。
  const base = { id: 1, title: 't', source: 'zentao', kind: 'bug', status: 'active', priority: 3 }
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
  const r = assessRisk({ ...base, due: soon }, new Date(), DEFAULT_RISK_CONFIG)
  assert.ok((r.reasons ?? []).length > 0, '应至少命中一条规则')
  for (const reason of r.reasons) {
    assert.equal(reason.labelKey, ruleKey(reason.code), `reason ${reason.code} 的 labelKey 不正确`)
  }
})

test('computeSummary 与 ruleKey 的口径一致（两处都在做 snake→camel）', () => {
  // risk.mjs 里 computeSummary 早已手写了一套 if-else 映射，
  // 现在又有了 ruleKey —— 两者必须指向同一套键名，否则计数与显示会错位。
  const base = { id: 1, title: 't', source: 'zentao', kind: 'bug', status: 'active', priority: 3 }
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
  const item = { risk: assessRisk({ ...base, due: soon }, new Date(), DEFAULT_RISK_CONFIG) }
  const counts = computeSummary([item])
  // due_soon 应计入 counts.dueSoon
  assert.ok(counts.dueSoon > 0, 'due_soon 应计入 counts.dueSoon')
  assert.ok(ruleKey('due_soon') === 'dueSoon', 'ruleKey 的口径应与 counts 的键名一致')
})

test('渲染处不得再裸拼 reason.code', () => {
  // 这是修复前的写法，缺键会显示字面量。
  assert.doesNotMatch(
    clientSrc,
    /risk\.rule\.\$\{reason\.code\}/,
    '不得再直接用 reason.code 拼字典键',
  )
  // 两处渲染都应走 ruleLabelKey
  const uses = (clientSrc.match(/ruleLabelKey\(reason\)/g) ?? []).length
  assert.ok(uses >= 2, `两处渲染都应走 ruleLabelKey，实际 ${uses} 处`)
})

test('ruleLabelKey：缺 labelKey 时回落 code（兼容旧缓存）', () => {
  const fn = clientSrc.slice(clientSrc.indexOf('function ruleLabelKey('), clientSrc.indexOf('function ruleLabelKey(') + 700)
  assert.match(fn, /reason\?\.labelKey/, '应优先读 labelKey')
  assert.match(fn, /reason\?\.code/, '应回落 code')
})
