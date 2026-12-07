// 只读：确认 /bootstrap 与 /config 现在能带上人员（转派下拉的数据源）。
import { buildRoutes, ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, {
  getRiskConfig: () => ({ dueSoonDays: 2, stalledDays: 3, dailyHours: 8, progressLagRatio: 0.2, weights: {}, thresholds: { high: 60, medium: 30 } }),
  listTasks: () => [],
})
const call = async (path) => {
  const route = routes.find((item) => item.path === path.split('?')[0])
  const req = { url: path, method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } }
  let body = ''
  await route.handler(req, { writeHead() {}, end(c) { body = String(c ?? '') } })
  return JSON.parse(body)
}

let t = Date.now()
const boot = await call('/zentao-panel/api/bootstrap')
console.log(`/bootstrap: ${Date.now() - t} ms`)
console.log('  user =', JSON.stringify(boot.user))
console.log('  users 数量 =', boot.users?.length)
console.log('  样例 =', JSON.stringify(boot.users?.slice(0, 4)))

t = Date.now()
const users = await call('/zentao-panel/api/users')
console.log(`\n/users: ${Date.now() - t} ms  ${users.users?.length} 人`)
console.log('  zhangsan 能否查到:', users.users?.find((u) => u.account === 'zhangsan')?.realname)

// 单个请求延迟现状
t = Date.now()
await client.request('/products/14/bugs?browseType=unclosed&branch=all&pageID=1&recPerPage=1000')
console.log(`\n单请求延迟现状: ${Date.now() - t} ms`)
