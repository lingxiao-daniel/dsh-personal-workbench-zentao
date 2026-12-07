// 只读验证：账号密码单模式下，全部能力是否正常（含步骤截图走 v2 文件口）。
import { buildRoutes, ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
// 只给账号密码，不带 token/cookie。
const store = {
  read: () => ({ baseUrl: acc.baseUrl, account: acc.account, password: acc.password, mode: 'password', stored: true }),
}
const client = new ZentaoClient({}, store)

console.log('settings.mode =', client.settings.mode)
console.log('settings.token =', client.settings.token)
console.log('settings.cookie =', client.settings.cookie)

const session = await client.ensureSession()
console.log('登录:', session.user?.account, session.user?.realname)

const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, {
  getRiskConfig: () => ({ dueSoonDays: 2, stalledDays: 3, dailyHours: 8, progressLagRatio: 0.2, weights: {}, thresholds: { high: 60, medium: 30 } }),
  listTasks: () => [],
})

const call = async (path) => {
  const route = routes.find((item) => item.path === path.split('?')[0])
  if (!route) throw new Error(`未找到路由 ${path}`)
  const req = { url: path, method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } }
  let body = ''
  let status = 200
  await route.handler(req, { writeHead(s) { status = s }, end(c) { body = c ?? '' } })
  return { status, body }
}

let r = await call('/zentao-panel/api/bootstrap')
const boot = JSON.parse(r.body)
console.log('\n/bootstrap:', `user=${boot.user?.realname}`, `产品=${boot.products?.length}`, `迭代=${boot.executions?.length}`, `err=${boot.error}`)

r = await call('/zentao-panel/api/bug?id=90001')
const bug = JSON.parse(r.body).bug
console.log('\n/bug?id=90001:', bug?.title)
console.log('  statusText =', bug?.statusText, ' stepImages =', JSON.stringify(bug?.stepImages))
console.log('  actions =', bug?.actions?.length, ' commentImages =', JSON.stringify(bug?.actions?.map((a) => a.commentImages?.length ?? 0)))

// 用 stepImages 里的 file ID 走图片口，确认真的能取到 PNG
const fileId = bug?.stepImages?.[0]?.id
if (fileId) {
  r = await call(`/zentao-panel/api/image?file=${fileId}`)
  const buf = Buffer.from(r.body)
  console.log(`\n/image?file=${fileId}: HTTP ${r.status} 字节=${buf.length} magic=${buf.subarray(0, 8).toString('hex')}`)
}

r = await call('/zentao-panel/api/story?id=11001')
console.log('\n/story?id=11001:', JSON.parse(r.body).story?.title)

r = await call('/zentao-panel/api/task?id=100')
console.log('/task?id=100:', JSON.parse(r.body).task?.name)

r = await call('/zentao-panel/api/config')
console.log('\n/config:', JSON.stringify(JSON.parse(r.body)))
