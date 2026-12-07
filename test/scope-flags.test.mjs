/** 校验 unauthenticated / healed 在整条链路上是否透传（离线，用桩）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchVerifiedAssignedTo, ZentaoWebScope } from '../lib/scope-client.mjs'

test('链路：requestScope → fetchScope → fetchScopeAll 保留 unauthenticated', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'wrong',
    cookies: { za: 'stale', zp: 'stale' },
  })
  // 全程 302，且重登也失败 → 最终结果必须仍带 unauthenticated
  client.fetchText = async () => ({ status: 302, location: '/x', text: '' })
  client.login = async () => ({ ok: false, why: 'result=fail' })

  const one = await client.fetchScope('bug', 'assignedBy')
  assert.equal(one.unauthenticated, true, 'fetchScope 应保留')
  const all = await client.fetchScopeAll('bug', 'assignedBy')
  assert.equal(all.unauthenticated, true, 'fetchScopeAll 应保留（第一页就失败）')
})

test('链路：fetchScopeAll 中途失败也保留 unauthenticated', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 'good', zp: 'good' },
  })
  let n = 0
  client.fetchText = async () => {
    n += 1
    // 第一页成功且满页（触发翻页），第二页 302 且重登失败
    if (n === 1) {
      const bag = {}
      for (let i = 1; i <= 1000; i += 1) bag[i] = { id: i }
      return { status: 200, headers: { getSetCookie: () => [] }, text: JSON.stringify({ status: 'success', data: JSON.stringify({ bugs: bag, pager: { recTotal: 2000 } }) }) }
    }
    return { status: 302, location: '/x', text: '' }
  }
  client.login = async () => ({ ok: false, why: 'result=fail' })
  const all = await client.fetchScopeAll('bug', 'assignedBy')
  assert.equal(all.ok, false)
  assert.match(all.why, /第 2 页失败/)
  assert.equal(all.unauthenticated, true, '中途失败也要保留，否则上层给不出可操作提示')
})

test('链路：fetchVerifiedAssignedTo 保留 unauthenticated', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'wrong',
    cookies: { za: 'stale', zp: 'stale' },
  })
  client.fetchText = async () => ({ status: 302, location: '/x', text: '' })
  client.login = async () => ({ ok: false, why: 'result=fail' })
  const r = await fetchVerifiedAssignedTo(client, 'bug', 'a')
  assert.equal(r.ok, false)
  assert.equal(r.unauthenticated, true, '自证包装层必须透传，否则上层的可操作提示永远不触发')
})

test('链路：成功时 healed 一路传到 fetchVerifiedAssignedTo', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 'stale', zp: 'stale' },
  })
  let scopeCalls = 0
  client.fetchText = async (url) => {
    if (String(url).includes('my-work-')) {
      scopeCalls += 1
      // 首次 302，重登后成功
      if (scopeCalls === 1) return { status: 302, location: '/x', text: '' }
      return { status: 200, headers: { getSetCookie: () => [] }, text: JSON.stringify({ status: 'success', data: JSON.stringify({ bugs: { 7: { id: 7, assignedTo: 'a' } }, pager: { recTotal: 1 } }) }) }
    }
    return { status: 200, text: JSON.stringify({ result: 'success' }) }
  }
  client.login = async () => {
    client.jar.absorb({ headers: { getSetCookie: () => ['za=fresh; Path=/', 'zp=fresh2; Path=/'] } })
    return { ok: true }
  }
  const r = await fetchVerifiedAssignedTo(client, 'bug', 'a')
  assert.equal(r.ok, true)
  assert.equal(r.healed, true, 'healed 应透传（上层据此提示"已自动重登"）')
  assert.equal(r.rows.length, 1)
})
