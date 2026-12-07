// 只读验证：需求转派所需的两块数据是否齐了（人员下拉 + edit 动作字段）。
import { readFileSync } from 'node:fs'
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

console.log('=== 1) 人员下拉数据源（转派用）===')
const users = await c.users()
console.log(`  可指派人员: ${users.length} 人`)
console.log(`  含 wangwu: ${users.find((u) => u.account === 'wangwu')?.realname ?? '(无)'}`)
console.log(`  含 guanxuhui: ${users.find((u) => u.account === 'guanxuhui')?.realname ?? '(无)'}`)

console.log('\n=== 2) 需求详情（转派表单要预填 title/pri/estimate）===')
const story = await c.story(11001)
console.log(`  #${story.id} ${story.title}`)
console.log(`  当前处理人: ${story.assignedToName} (${story.assignedTo})`)
console.log(`  pri=${story.pri} estimate=${story.estimate}`)
console.log(`  人员名渲染正常: ${story.assignedToName !== story.assignedTo ? '是' : '否（会显示账号）'}`)

console.log('\n=== 3) ACTION_SPEC 里 story/edit 是否放行 assignedTo ===')
const src = readFileSync('E:\\works\\DSH\\demo\\personal-workbench\\index.js', 'utf8')
const i = src.indexOf('story: {')
const seg = src.slice(i, i + 700)
console.log(seg.includes('assignedTo') ? '  ✅ story 动作白名单含 assignedTo' : '  ❌ 不含 assignedTo')

console.log('\n=== 4) 写前的 assign() 对需求的处理 ===')
const j = src.indexOf('async assign(kind, id, account)')
console.log(src.slice(j, j + 420))
