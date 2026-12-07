/**
 * pack-check 的「真实业务数据」规则回归测试。
 *
 * 背景（这是一次**实际发生过的泄漏**，不是预防性加固）：
 * 2026-12-07 交付前审计发现 `lib/workbench-store.mjs` 的一句注释里，
 * 写着作者本机某条真实线下任务的具体 id（`off_<base36>_<4位>`）。
 * 而当时的 pack:check **完全没有反应**——它只认凭据与路径形状，
 * 不认识「业务数据」；tgz 已经打好，等于把一条真实任务 id 分发了出去。
 *
 * 这里断言三件事，任何一边退化都会失败：
 *   ① 真实 id 形态必须被抓住；
 *   ② 源码里的**占位/模板写法**（`off_<时间戳>_<随机>`、`off_${base}`）不能被误杀——
 *      误杀会让自检变得不可用，下一轮就会有人把规则删掉；
 *   ③ 规则本身必须真的存在于 pack-check.mjs 里（防止两处漂移）。
 *
 * 注意：下面的样例 id 是**合成的**，只用来验证规则形状，
 * 不包含任何真实任务 id。
 *
 * 规则来源：直接从 scripts/pack-check.mjs 里抽取，不复制一份。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const packCheckSource = readFileSync(join(here, '..', 'scripts', 'pack-check.mjs'), 'utf8')

/** 从 pack-check.mjs 源码里取出「业务数据」规则。 */
function taskIdRules() {
  const rules = []
  const re = /label:\s*'([^']+)',\s*re:\s*\/(.+?)\/([a-z]*)\s*\}/g
  for (const m of packCheckSource.matchAll(re)) {
    const [, label, body, flags] = m
    if (!/任务\s*ID/.test(label)) continue
    rules.push({ label, re: new RegExp(body, flags) })
  }
  return rules
}

const RULES = taskIdRules()

test('pack-check 里存在「真实线下任务 ID」规则', () => {
  assert.ok(
    RULES.length >= 1,
    'pack-check.mjs 里找不到「任务 ID」规则——它是在一次真实泄漏后加的，不能删',
  )
})

/** 合成样例：形状真实，但不对应任何真实任务。 */
const REAL_SHAPED = [
  'off_abc123def_xy99',
  '如 off_zzz000aaa_qq77 这样的任务',
  '`off_mmm111nnn_aa11`',
  '"off_ppp222qqq_bb22"',
]

/** 源码里的合法写法：必须全部放行，否则自检不可用。 */
const PLACEHOLDERS = [
  'off_<时间戳>_<随机>',
  'off_<base36 时间戳>_<4 位随机>',
  'return `off_${base}_${suffix}`',
  '`off_<base36',
  'off_abc',
  'off_abc123_x',
  'off_abc123_xy',
]

test('真实形态的任务 ID 必须被拦住', () => {
  for (const sample of REAL_SHAPED) {
    const hit = RULES.some(({ re }) => re.test(sample))
    assert.ok(hit, `漏报：${sample} 应被判定为业务数据泄漏`)
  }
})

test('占位与模板写法不能被误杀', () => {
  for (const sample of PLACEHOLDERS) {
    for (const { label, re } of RULES) {
      assert.ok(
        !re.test(sample),
        `误报：${sample} 被「${label}」拦下，会导致自检不可用`,
      )
    }
  }
})

test('当前工作副本的真实源码不得命中该规则（防回归）', () => {
  const files = [
    'lib/workbench-store.mjs',
    'index.js',
    'client.js',
    'lib/workitems.mjs',
    'lib/scope-client.mjs',
    'lib/story-scope.mjs',
    'lib/risk.mjs',
  ]
  for (const f of files) {
    let txt
    try {
      txt = readFileSync(join(here, '..', f), 'latin1')
    } catch {
      continue // 文件不存在就跳过，不在本测试的职责内
    }
    for (const { label, re } of RULES) {
      const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
      const found = txt.match(global) || []
      assert.equal(
        found.length,
        0,
        `${f} 命中「${label}」：${found.slice(0, 3).join(', ')}`,
      )
    }
  }
})
