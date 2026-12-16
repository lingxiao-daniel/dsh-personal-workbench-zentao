/**
 * 同源断言测试。
 *
 * 背景（独立审阅报告的高风险项之一，复核后定为 P1）：
 *   `fetchText` 会**无条件附带登录 Cookie**（za/zp/zentaosid），而它接受任意 URL 字符串。
 *   早先 `fetchJson` 还显式支持 `pathname.startsWith('http') ? pathname : ...`，
 *   等于允许把 Cookie 发到站外 —— 而且请求会"成功"，没有任何信号。
 *
 * 复核时的判断是"当前不可利用"（只有一个调用点，传内部模板串，id/branch 均经 Number 归一化），
 * 所以这是**防御性缺失**而非现存漏洞。但防护成本极低、面很大，值得做。
 *
 * 本测试锁住防护本身，以及——同样重要——**不误伤合法调用**。
 * 真实登录流程全部走 `${webRoot}/...`，如果断言过严会直接打不通禅道。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertSameOrigin, isSiteRelativePath, ZentaoWebScope } from '../lib/scope-client.mjs'

const ROOT = 'http://zentao.example/biz'

test('isSiteRelativePath：只认站内相对路径', () => {
  assert.equal(isSiteRelativePath('/bug-create-63-0.json'), true)
  assert.equal(isSiteRelativePath('/user-login.html'), true)
  assert.equal(isSiteRelativePath('/foo/bar/baz.json'), true)
})

test('isSiteRelativePath：拒绝绝对 URL 与协议相对 URL', () => {
  // 绝对 URL
  assert.equal(isSiteRelativePath('http://evil.example/x'), false)
  assert.equal(isSiteRelativePath('https://evil.example/x'), false)
  // 协议相对 URL —— 没有 scheme，看着像路径，实际会解析到外站。
  // 这是最容易被漏掉的一种，必须单独覆盖。
  assert.equal(isSiteRelativePath('//evil.example/x'), false)
  // 换行/反斜杠等会被部分解析器归一化的写法
  assert.equal(isSiteRelativePath('/foo\\bar'), false)
  assert.equal(isSiteRelativePath('/foo\nbar'), false)
})

test('isSiteRelativePath：非字符串与空值一律拒绝', () => {
  for (const v of ['', 'foo', undefined, null, 42, {}, []]) {
    assert.equal(isSiteRelativePath(v), false, `${JSON.stringify(v)} 应被拒绝`)
  }
})

test('assertSameOrigin：同源放行（这是真实调用链走的形式）', () => {
  // 真实登录流程传的都是 `${this.webRoot}/...`
  assert.doesNotThrow(() => assertSameOrigin(`${ROOT}/user-login.html`, ROOT))
  assert.doesNotThrow(() => assertSameOrigin(`${ROOT}/bug-create-63-0.json`, ROOT))
  assert.doesNotThrow(() => assertSameOrigin(`${ROOT}/user-refreshRandom.html`, ROOT))
  // 相对路径也放行
  assert.doesNotThrow(() => assertSameOrigin('/x.json', ROOT))
})

test('assertSameOrigin：跨域一律拦截', () => {
  assert.throws(() => assertSameOrigin('http://evil.example/x', ROOT), /不同源/)
  assert.throws(() => assertSameOrigin('https://evil.example/x', ROOT), /不同源/)
  // 同主机不同端口也是不同源
  assert.throws(() => assertSameOrigin('http://zentao.example:8080/x', ROOT), /不同源/)
  // 子域不同源
  assert.throws(() => assertSameOrigin('http://a.zentao.example/x', ROOT), /不同源/)
})

test('assertSameOrigin：协议相对 URL 必须拦截', () => {
  // 关键回归点：`new URL('//host/x')` 无 base 时会抛错，
  // 若兜底是"解析失败就放行"，这一条就会被漏过去。
  assert.throws(() => assertSameOrigin('//evil.example/x', ROOT), /协议相对|外站/)
})

test('assertSameOrigin：无法确认同源时保守拒绝', () => {
  // 非 http(s) 协议解析得出 origin，但会与站点不同源
  assert.throws(() => assertSameOrigin('ftp://evil.example/x', ROOT))
  // webRoot 配错/为空时不能放行 —— 否则"配置异常"就成了绕过路径
  assert.throws(() => assertSameOrigin('http://evil.example/x', 'not-a-url'))
  assert.throws(() => assertSameOrigin('http://evil.example/x', ''))
})

test('fetchText 在发出请求前就断言同源（Cookie 不会先出去）', async () => {
  // 用一个不会真正联网的 scope：断言必须先于 fetch 抛出
  const scope = new ZentaoWebScope({ baseUrl: `${ROOT}/api.php/v2`, account: 'u', password: 'p' })
  assert.equal(scope.webRoot, ROOT, 'webRoot 应从 v2 地址正确推导')
  await assert.rejects(
    () => scope.fetchText('http://evil.example/x'),
    /不同源/,
    '跨域请求必须在 fetch 之前被拒绝',
  )
})

test('fetchJson 只接受站内相对路径，跨域直接降级为空对象', async () => {
  const scope = new ZentaoWebScope({ baseUrl: `${ROOT}/api.php/v2`, account: 'u', password: 'p' })
  // 不联网也应该立即返回 {}（路径校验在请求之前）
  assert.deepEqual(await scope.fetchJson('http://evil.example/x'), {})
  assert.deepEqual(await scope.fetchJson('//evil.example/x'), {})
  assert.deepEqual(await scope.fetchJson(''), {})
})
