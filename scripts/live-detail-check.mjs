/**
 * 只读实测：确认看板卡片点击后会走的三个详情接口能返回数据。
 *
 * 用真实 ZentaoClient（账号密码模式）依次拉 bug / task / story 详情，
 * 断言后端真的返回了对象，而不是空壳。
 *
 * 用法：node scripts/live-detail-check.mjs 90001 100 11001
 * 不传 id 时用内置的默认值；凭据从 account.json 读。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const ids = {
  bug: Number(process.argv[2] ?? 90001),
  task: Number(process.argv[3] ?? 100),
  story: Number(process.argv[4] ?? 11001),
}

const saved = loadSavedAccount()
const store = {
  read: () => ({
    baseUrl: saved.baseUrl,
    account: saved.account,
    password: saved.password,
    mode: 'password',
    stored: true,
  }),
}
const client = new ZentaoClient({}, store)

const failures = []

if (ids.bug) {
  const bug = await client.bug(ids.bug)
  const ok = bug && String(bug.id) === String(ids.bug)
  console.log(`bug   #${ids.bug} -> ${ok ? 'OK' : 'FAIL'} title=${JSON.stringify(bug?.title ?? '')} steps图=${bug?.stepImages?.length ?? 0}`)
  if (!ok) failures.push(`bug #${ids.bug}`)
}

if (ids.story) {
  const story = await client.story(ids.story)
  const ok = story && String(story.id) === String(ids.story)
  console.log(`story #${ids.story} -> ${ok ? 'OK' : 'FAIL'} title=${JSON.stringify(story?.title ?? '')}`)
  if (!ok) failures.push(`story #${ids.story}`)
}

if (ids.task) {
  const task = await client.task(ids.task)
  const ok = task && String(task.id) === String(ids.task)
  console.log(`task  #${ids.task} -> ${ok ? 'OK' : 'FAIL'} title=${JSON.stringify(task?.title ?? task?.name ?? '')}`)
  if (!ok) failures.push(`task #${ids.task}`)
}

if (failures.length) {
  console.error(`详情接口失败：${failures.join(', ')}`)
  process.exit(1)
}
console.log('全部详情接口返回正常（只读）')
