// 只读验证：人员映射 + 三类并行后的耗时。
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const mk = () => new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})

const c = mk()
await c.ensureSession()

let t = Date.now()
const names = await c.names()
console.log(`names(): ${Date.now() - t} ms, ${names.size} 人`)
console.log('  zhangsan ->', names.get('zhangsan'))
console.log('  wangwu     ->', names.get('wangwu'))
console.log('  guanxuhui     ->', names.get('guanxuhui'))

t = Date.now()
const users = await c.users()
console.log(`\nusers()（指派下拉）: ${Date.now() - t} ms, ${users.length} 人`)
console.log('  前 5:', users.slice(0, 5).map((u) => `${u.account}=${u.realname}`).join(', '))

console.log('\n=== mine() 冷启动（三类并行）===')
for (let r = 1; r <= 3; r++) {
  const c2 = mk()
  await c2.ensureSession()
  const t0 = Date.now()
  const m = await c2.mine()
  console.log(`  第${r}轮 ${String(Date.now() - t0).padStart(6)} ms  bugs=${m.bugs.length} stories=${m.stories.length} tasks=${m.tasks.length}`)
}

// 需求详情里的人员名（转派要用）
const story = await c.story(11001)
console.log('\n=== 需求详情人员渲染 ===')
console.log('  assignedToName =', story.assignedToName)
console.log('  openedByName   =', story.openedByName)
