/**
 * 空 store 的降级测试。
 *
 * 背景（真实故障，2026-12-16）：profile 里装的是 12-11 的旧副本
 * （`SCHEMA_VERSION = 5`），而本地库已被新版迁移到 v6。旧代码 `open()` 抛
 * 「数据库版本 6 高于插件支持的 5」，`apply()` 只 console.warn 后继续，
 * 于是 `workbenchStore` 恒为 null。
 *
 * 界面表现是列表加载失败，而底层错误是：
 *   Cannot read properties of null (reading 'getRiskConfig')
 *
 * 这条信息量为零：看不出是"存储没打开"还是代码 bug，也不知道怎么办。
 * 排查要翻 DSH 日志才找到那句 console.warn。
 *
 * 本测试锁住两点：
 *   1. 空 store 时返回**可操作的**错误信息（而不是裸 TypeError）
 *   2. 启动日志在版本错位时要给出**指向性指引**
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { buildRoutes } from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const indexSrc = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** 造一个最小可用的假 res，收集写出的 JSON。 */
function fakeRes() {
  const out = { status: 0, body: null }
  return {
    out,
    writeHead: (status) => { out.status = status },
    setHeader: () => {},
    end: (text) => { try { out.body = JSON.parse(text) } catch { out.body = text } },
  }
}

function fakeReq(url) {
  return {
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' },
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' },
  }
}

/** 最小假 client：只要够 buildRoutes 构造，不出网。 */
const fakeClient = {
  store: { read: () => ({ account: 'u', baseUrl: 'http://x' }) },
  session: undefined,
}

const ctxStub = { connection: { requestRejection: () => undefined } }

test('store 为 null 时，返回可操作的错误而不是裸 TypeError', async () => {
  const routes = buildRoutes(fakeClient, ctxStub, null)
  const target = routes.find((r) => String(r.path).endsWith('/workitems'))
  assert.ok(target, '未找到 /workitems 路由')

  const res = fakeRes()
  await target.handler(fakeReq('/zentao-panel/api/workitems'), res)

  assert.equal(res.out.status, 503, '应是 503（服务不可用）而不是 502')
  const msg = String(res.out.body?.error ?? '')
  assert.ok(msg.length > 0, '应有错误信息')
  // 关键：必须说清是什么问题、可能原因
  assert.match(msg, /本地存储未能打开/, '应说明是本地存储问题')
  assert.match(msg, /数据库|schema|版本/, '应提到最可能的版本错位原因')
  assert.match(msg, /日志/, '应指引去看日志')
  assert.doesNotMatch(msg, /Cannot read properties of null/, '不得把裸 TypeError 透给用户')
})

test('store 为 null 时，其它依赖 store 的路由也走同一条降级', async () => {
  // 26 处 store.xxx() 调用散在各路由里，逐个加 null 检查既啰嗦又容易漏。
  // 统一在 handler 包装层拦截，所以这里抽查几个不同路由。
  const routes = buildRoutes(fakeClient, ctxStub, null)
  const paths = ['/risk-summary', '/risk-config', '/offline-tasks', '/write-policy']
  for (const p of paths) {
    const target = routes.find((r) => String(r.path).endsWith(p))
    if (!target) continue
    const res = fakeRes()
    await target.handler(fakeReq(`/zentao-panel/api${p}`), res)
    assert.equal(res.out.status, 503, `${p} 应走统一降级`)
    assert.match(String(res.out.body?.error ?? ''), /本地存储未能打开/, `${p} 的错误信息应可操作`)
  }
})

test('启动日志：版本错位时给出指向性指引', () => {
  // 这句日志是排查此类问题的唯一线索，必须说清"是什么 + 怎么办"。
  const seg = indexSrc.slice(indexSrc.indexOf('let workbenchStore = null'), indexSrc.indexOf('const client = new ZentaoClient'))
  assert.match(seg, /versionClash/, '应识别版本错位这种特定原因')
  assert.match(seg, /数据库版本 \\d\+ 高于插件支持的/, '应匹配版本错位的错误文本')
  assert.match(seg, /junction/, '应提示检查 profile 的插件是否为直读源码')
  assert.match(seg, /不要降级数据库/, '应明确劝止降级数据库（会丢数据）')
})

test('启动日志：非版本错位时给出数据目录信息', () => {
  const seg = indexSrc.slice(indexSrc.indexOf('let workbenchStore = null'), indexSrc.indexOf('const client = new ZentaoClient'))
  assert.match(seg, /数据目录：\$\{dataDir\}/, '应打印数据目录便于排查权限问题')
  assert.match(seg, /检查可写性|文件占用/, '应提示检查的方向')
})

test('版本错位的判定不能误伤其它失败原因', () => {
  // 用真实的两类 message 验一遍判定逻辑（与源码同一条正则）
  const isClash = (why) => /数据库版本 \d+ 高于插件支持的/.test(why)
  assert.equal(isClash('数据库版本 6 高于插件支持的 5，请升级插件'), true)
  assert.equal(isClash('unable to open database file'), false)
  assert.equal(isClash('database is locked'), false)
  assert.equal(isClash('file is not a database'), false)
})
