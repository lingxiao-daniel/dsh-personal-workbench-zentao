// 只读验证：用真实 buildRoutes + 真实 ZentaoClient 调用路由层，确认改动在「路由+业务」整条链上生效。
// （GUI 的 HTTP 口有 DSH 自己的浏览器鉴权，curl 拿不到，所以直接在 Node 里驱动路由。）
import { buildRoutes, ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const store = {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
}
const client = new ZentaoClient({}, store)

// 只保留工作台路由所需的假 store（不写库）。
const fakeStore = {
  getRiskConfig: () => ({ dueSoonDays: 2, stalledDays: 3, dailyHours: 8, progressLagRatio: 0.2, weights: {}, thresholds: { high: 60, medium: 30 } }),
  listTasks: () => [],
}

const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, fakeStore)

const call = async (path) => {
  const route = routes.find((item) => item.path === path.split('?')[0])
  if (!route) throw new Error(`未找到路由 ${path}`)
  const req = {
    url: path,
    method: 'GET',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
  }
  let body = ''
  const res = {
    writeHead() {},
    end(chunk) { body = String(chunk ?? '') },
  }
  await route.handler(req, res)
  try { return JSON.parse(body) } catch { return { _raw: body.slice(0, 200) } }
}

console.log('=== /bootstrap ===')
const boot = await call('/zentao-panel/api/bootstrap')
console.log('user =', JSON.stringify(boot.user), '产品 =', boot.products?.length, '迭代 =', boot.executions?.length, 'err =', boot.error)

console.log('\n=== /bugs?product=all&status=assignedtome ===')
const b = await call('/zentao-panel/api/bugs?product=all&status=assignedtome&page=1&limit=1000')
console.log('条数 =', b.bugs?.length, '(禅道仪表盘 1)')
console.log('  ', (b.bugs ?? []).map((x) => `#${x.id}/${x.status}`).join(' '))

console.log('\n=== /stories?product=all&status=assignedtome ===')
const s = await call('/zentao-panel/api/stories?product=all&status=assignedtome')
console.log('条数 =', s.stories?.length, '(禅道仪表盘 21)')

console.log('\n=== /stories 默认（不传 status）===')
const s2 = await call('/zentao-panel/api/stories?product=all')
console.log('条数 =', s2.stories?.length, '(应同样 21，默认指派给我)')

console.log('\n=== /mine ===')
const m = await call('/zentao-panel/api/mine')
console.log('bugs =', m.bugs?.length, 'stories =', m.stories?.length, 'tasks =', m.tasks?.length)

console.log('\n=== /tasks（不带 execution）===')
const t = await call('/zentao-panel/api/tasks')
console.log('error =', t.error, 'tasks =', t.tasks?.length)
