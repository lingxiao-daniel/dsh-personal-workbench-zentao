/**
 * pack-check 的「本机路径」规则回归测试。
 *
 * 背景：早期规则 `[A-Za-z]:\\{1,2}[^\\\s"']*(?:DeepseekHermes|dsh-zentao-panel)[\\/]`
 * 里的 `[^\\\s"']*` 不允许路径中间出现反斜杠，导致多级真实路径全部漏报——
 * 自检通过但泄漏照旧，属于「虚假的安全感」。
 *
 * 注意：下面的样例路径是**合成的**，只用来验证规则本身，
 * 不包含任何作者或贡献者的真实目录。
 *
 * 这里同时断言两件事，任何一边退化都会失败：
 *   ① 真实的环境泄漏必须被抓住；
 *   ② 文档里必须保留的占位写法（`<DSH_HOME>`、`<你>`）不能被误杀。
 *
 * 规则来源：直接从 scripts/pack-check.mjs 里抽取 FORBIDDEN_CONTENT，避免两处漂移。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const packCheckSource = readFileSync(join(here, '..', 'scripts', 'pack-check.mjs'), 'utf8')

/** 从 pack-check.mjs 源码里取出「本机路径」相关的规则，而不是复制一份。 */
function localPathRules() {
  // 抓出每条 { label: '...', re: /.../i } —— 只保留 label 里带「路径」的。
  const rules = []
  const re = /label:\s*'([^']+)',\s*re:\s*\/(.+?)\/([a-z]*)\s*\}/g
  for (const m of packCheckSource.matchAll(re)) {
    const [, label, body, flags] = m
    if (!label.includes('路径')) continue
    rules.push({ label, re: new RegExp(body, flags) })
  }
  return rules
}

const RULES = localPathRules()

test('pack-check 里至少存在一条「路径」规则（防止被误删）', () => {
  assert.ok(RULES.length >= 1, `应从 pack-check.mjs 抽到路径规则，实际 ${RULES.length} 条`)
})

/** 命中任意一条路径规则即视为命中。 */
const hit = (sample) => RULES.find((r) => r.re.test(sample))

test('真实的环境泄漏必须被抓住（含多级路径）', () => {
  const leaks = [
    ['README 旧的本机示例', '本机示例：`D:\\some-install-dir\\DeepseekHermes\\data\\dsh-zentao-panel\\`'],
    ['index.js 旧注释', ' *   3. DSH_HOME（本机 = D:\\some-install-dir\\DeepseekHermes\\data）→ <DSH_HOME>/dsh-zentao-panel'],
    ['正斜杠写法', 'const p = "D:/some-install-dir/DeepseekHermes/data"'],
    ['短路径', 'D:\\DeepseekHermes\\data\\'],
    ['仅 dsh-zentao-panel', 'C:\\dsh-zentao-panel\\'],
    ['Windows 用户目录（真实用户名）', 'C:\\Users\\someuser\\.dsh\\profiles'],
    ['POSIX 家目录', '/home/alice/projects/x'],
    ['macOS 家目录', '/Users/alice/projects/x'],
  ]
  for (const [label, sample] of leaks) {
    assert.ok(hit(sample), `【漏报】应命中而未命中：${label} → ${sample}`)
  }
})

test('文档里必须保留的占位写法不能被误杀', () => {
  const legit = [
    ['占位符 DSH_HOME', '数据落在 `<DSH_HOME>/dsh-zentao-panel/`'],
    ['占位符用户目录', 'Windows 下形如 `C:\\Users\\<你>\\.dsh\\...`'],
    ['相对路径', 'lib/workbench-store.mjs'],
    ['URL', 'https://github.com/owner/repo'],
    ['无盘符的 profile 说明', '写入 <profile>/data/dsh-zentao-panel/account.json'],
    ['本机回环地址', 'http://127.0.0.1:3080'],
  ]
  for (const [label, sample] of legit) {
    const matched = hit(sample)
    assert.equal(matched, undefined, `【误报】不该命中却命中（${matched?.label}）：${label} → ${sample}`)
  }
})

/**
 * 凭据内容规则（`za`/`zp`）回归测试。
 *
 * 背景：批次 5 起插件用网页端长期 cookie 访问作用域端点，其有效期约 30 天，
 * **与密码同级**（拿到即可冒充登录态）。而当时 `FORBIDDEN_CONTENT` 只有
 * `zentaosid=<hex>` 一条会话规则——`za`/`zp` 是另外两个键，**完全拦不住**。
 *
 * 实测漏网样本（修复前）：`za=a1b2c3…` 与 `"zp": "x9y8z7…"` 都静默通过。
 * 这条测试就是防止它再退化回"漏报"。
 *
 * 规则同样从 pack-check.mjs 抽取，不复制一份。
 */
function contentRules() {
  const rules = []
  const re = /label:\s*'([^']+)',\s*re:\s*\/(.+?)\/([a-z]*)\s*\}/g
  for (const m of packCheckSource.matchAll(re)) {
    const [, label, body, flags] = m
    if (!label.includes('Cookie') && !label.includes('密码')) continue
    rules.push({ label, re: new RegExp(body, flags) })
  }
  return rules
}

const CRED_RULES = contentRules()
const credHit = (sample) => CRED_RULES.find((r) => r.re.test(sample))

test('pack-check 里存在凭据类内容规则（za/zp 与密码）', () => {
  const labels = CRED_RULES.map((r) => r.label).join(' | ')
  assert.ok(/za\/zp/.test(labels), `应有一条针对 za/zp 的规则，实际：${labels}`)
})

test('【关键】网页端长期 cookie 必须被抓住（曾是漏报）', () => {
  const leaks = [
    ['裸 za 键值对', 'za=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'],
    ['裸 zp 键值对', 'zp=x9y8z7w6v5u4t3s2r1q0p9o8n7m6l5k4'],
    ['JSON 字段 zp', '"zp": "x9y8z7w6v5u4t3s2r1q0p9o8n7m6l5k4"'],
    ['单引号写法', "za: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'"],
    ['真实的 zentaosid', 'zentaosid=9f8a7b6c5d4e3f2a1b0c'],
    ['account.json 片段', '{"account":"someone","cookie":{"za":"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"}}'],
    ['密码字面量', '"password": "hunter2secret"'],
  ]
  for (const [label, sample] of leaks) {
    assert.ok(credHit(sample), `【漏报】应命中而未命中：${label} → ${sample}`)
  }
})

test('凭据规则的占位说明不能被误杀', () => {
  const legit = [
    // 文档里必须能这样写（说明用了哪些键），但不带长随机值
    ['说明 cookie 键名', '拿到 `za`/`zp` 两个长期 cookie（约 30 天）'],
    ['说明存储字段', 'cookie 与密码同存 `account.json`，权限 0600'],
    ['短值占位', 'za=xxx'],
    ['代码里的读取', "const { baseUrl, account, password, cookie } = this.settings"],
    // 密码占位符（脚本里已排除 ***）
    ['密码占位', '"password": "***"'],
  ]
  for (const [label, sample] of legit) {
    const matched = credHit(sample)
    assert.equal(matched, undefined, `【误报】不该命中却命中（${matched?.label}）：${label} → ${sample}`)
  }
})

