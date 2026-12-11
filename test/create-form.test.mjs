/**
 * 新建禅道对象表单测试（本次改动）。
 *
 * 需求来源：用户对照禅道「提 Bug」页要求对齐字段，并把产品下拉改成可输入筛选。
 *
 * 实测约束（决定了「哪些字段能做」）：
 *   该账号对 `/products/63/builds|modules|plans|executions` 一律 `Not allowed`，
 *   只有全局 `/projects` 能取到数据。所以「影响版本 / 所属模块 / 所属计划 / 所属执行」
 *   没有候选数据，**刻意不画**——空下拉比没有这个字段更糟。
 *
 * 本测试锁住四条可证伪的契约：
 *   1. 产品下拉走 `combo`（可输入筛选），不是原生 select
 *   2. 新增字段必须在 CREATE_SPEC 白名单里，否则会被 pickFields 静默丢弃
 *   3. `openedBuild` 不得再被硬编码成 `trunk`（那是假版本值）
 *   4. `steps` 不得设为 required（v2 API 不强制，实测已有空 steps 的缺陷）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')
const indexSrc = readFileSync(join(here, '..', 'index.js'), 'utf8')

function slice(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = src.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return src.slice(start, end)
}

// CreateButton 之后紧跟的具名函数是 TextInput，用它作结束边界。
const createFn = slice(clientSrc, 'function CreateButton(', '    function TextInput(')

/** 缺陷分支的字段列表（从 `const fields =` 起，到 `const moreFields` 止）。 */
function bugBranch() {
  const start = createFn.indexOf('const fields =')
  assert.ok(start >= 0, '未找到 const fields')
  const end = createFn.indexOf('const moreFields =', start)
  assert.ok(end > start, '未找到 const moreFields')
  const seg = createFn.slice(start, end)
  const bugStart = seg.indexOf("kind === 'bug'")
  const taskStart = seg.indexOf("kind === 'task'", bugStart)
  assert.ok(bugStart >= 0 && taskStart > bugStart, '应能切出缺陷分支')
  return seg.slice(bugStart, taskStart)
}

test('产品下拉改成 combo（可输入筛选），不再是原生 select', () => {
  // 产品字段被抽成 productField 常量（多行），不能按单行找。
  const pf = slice(createFn, 'const productField = {', 'const projectField = {')
  assert.match(pf, /key: 'productID'/, '应能定位产品字段')
  assert.match(pf, /kind: 'combo'/, '产品字段必须是 combo（可输入筛选）')
  assert.doesNotMatch(pf, /kind: 'select'/, '产品字段不得退回原生 select')
})

test('需求页的产品下拉同样是 combo（两处新建都要能搜）', () => {
  // productField 被 bug 与 story 两个分支共用，复用即保证一致。
  const uses = createFn.split('productField').length - 1
  assert.ok(uses >= 3, `productField 应被定义并复用于 bug/story，实际出现 ${uses} 次`)
})

test('FormField 支持 combo 类型，且不插入"不限"空项', () => {
  const ff = slice(clientSrc, 'function FormField(', 'function ActionBar(')
  assert.match(ff, /field\.kind === 'combo'/, 'FormField 应识别 combo')
  assert.match(ff, /h\(ComboInput, \{/, 'combo 应渲染 ComboInput')
  // 关键：combo 不能混入空值选项，否则用户能提交空产品
  assert.match(ff, /field\.kind === 'combo'[\s\S]{0,120}\? options \?\? \[\]/, 'combo 分支不得插入空项')
})

test('openedBuild 不再被硬编码成 trunk（假版本值）', () => {
  // 只看**可执行代码**：注释里说明"曾硬编码 trunk"是正常的，
  // 用裸字符串匹配会被自己写的注释绊倒（这条断言踩过一次）。
  const code = createFn
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
  assert.doesNotMatch(code, /openedBuild\s*=\s*\[/, '不得再对 openedBuild 赋值')
  const allCode = clientSrc
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
  assert.doesNotMatch(allCode, /payload\.openedBuild\s*=\s*\[/, '全局代码都不得硬编码 openedBuild')
})

test('新增字段都在 CREATE_SPEC 白名单里（否则被静默丢弃）', () => {
  const cs = indexSrc.indexOf('const CREATE_SPEC')
  const bugStart = indexSrc.indexOf('bug: {', cs)
  const taskStart = indexSrc.indexOf('task: {', bugStart)
  const bugSpec = indexSrc.slice(bugStart, taskStart)
  for (const key of ['assignedTo', 'deadline', 'estimate', 'consumed', 'qwtime', 'project']) {
    assert.match(bugSpec, new RegExp(`'${key}'`), `bug 白名单缺 ${key}，会被 pickFields 静默丢弃`)
  }
})

test('steps 不得设为必填（v2 API 不强制，实测已有空 steps 的缺陷）', () => {
  // 必须从 CREATE_SPEC 起精确切：裸切 "bug: {" 可能命中别处的同名片段。
  const cs = indexSrc.indexOf('const CREATE_SPEC')
  const bugStart = indexSrc.indexOf('bug: {', cs)
  const taskStart = indexSrc.indexOf('task: {', bugStart)
  assert.ok(bugStart > cs && taskStart > bugStart, '应能精确定位 CREATE_SPEC.bug')
  const spec = indexSrc.slice(bugStart, taskStart)
  const req = spec.match(/required:\s*\[([^\]]*)\]/)
  assert.ok(req, '应能读到 bug 的 required 列表')
  assert.doesNotMatch(req[1], /'steps'/, 'steps 不应是 required')
  assert.match(req[1], /'productID'/, 'productID 仍应必填')
  assert.match(req[1], /'title'/, 'title 仍应必填')
})

test('所有下拉都有候选来源（没有空列表框）', () => {
  // 曾把「模块」判成做不了——错的：候选就在提单页 JSON 的 moduleOptionMenu 里。
  // 现在四个级联下拉（项目/执行/版本/模块）都有真实来源，不该再有"故意不画"的字段。
  for (const key of ['module', 'project', 'execution', 'openedBuild']) {
    assert.match(createFn, new RegExp(`key: '${key}'`), `${key} 应有表单控件`)
  }
  assert.match(indexSrc, /moduleOptionMenu/, '模块候选应来自 moduleOptionMenu')
})

test('所属模块必填（禅道九项必填之一，实测撞出来）', () => {
  // 不传 module 禅道直接报「所属模块不能为空」，用户点确认才看到失败。
  const mf = slice(createFn, 'const moduleField = {', 'const fields =')
  assert.match(mf, /required: true/, '模块应必填')
  assert.match(indexSrc, /required: \[[^\]]*'module'/, 'CREATE_SPEC 里 module 应必填')
})

test('分支是显式字段：模块与版本按「产品+分支」级联', () => {
  // 实测同产品各分支模块数差异巨大（主干 181 / V1.0.0 19 / V1.0.3 72），
  // 且模块路径带分支前缀，所以分支必须可选可传。
  assert.match(createFn, /const branchField = \{/, '应有分支字段')
  assert.match(createFn, /cascade\.branches\.map/, '分支候选来自级联')
  assert.match(createFn, /branchID=\$\{encodeURIComponent\(branchID\)\}/, '请求应带 branchID')
  assert.match(indexSrc, /createOptions\(productID, branchID/, '后端应接受 branchID')
  assert.match(indexSrc, /bug-create-\$\{id\}-\$\{branch\}\.json/, '应按分支取候选')
})

test('换分支要清掉模块与版本（它们按分支取）', () => {
  assert.match(createFn, /lastBranch/, '应有分支变更追踪')
  assert.match(createFn, /delete next\.module/, '换分支应清模块')
})

test('Bug 类型在主表单，不在折叠区（它是必填项）', () => {
  // 藏进折叠区会让用户填完主表单点确认才发现漏了。
  const main = bugBranch()
  assert.match(main, /key: 'type'/, 'Bug 类型应在主字段')
  const more = slice(createFn, 'const moreFields =', 'const allFields =')
  assert.doesNotMatch(more, /key: 'type'/, 'Bug 类型不该在折叠区')
})

test('影响版本：候选来自禅道提单页的产品级联接口', () => {
  // 这条被真实提单录屏纠正过两次，最终方案是用禅道自己的数据源：
  // `/bug-create-{productID}-{branchID}.json`
  assert.match(indexSrc, /async createOptions\(/, 'ZentaoClient 应有 createOptions()')
  assert.match(indexSrc, /bug-create-\$\{id\}-\$\{branch\}\.json/, '应走禅道提单页自己的数据接口')
  assert.match(bugBranch(), /versionField,/, '缺陷表单必须挂上 versionField')
  assert.match(createFn, /api\(`\/create-options\?productID=/, '前端应按产品拉级联候选')
})

test('影响版本：未选产品时给明确提示，不画空列表框', () => {
  const vf = slice(createFn, 'const versionField = {', 'const fields =')
  assert.match(vf, /pickProductFirst/, '未选产品时应提示先选产品')
  assert.match(vf, /emptyHint/, '应把提示传给 combo')
})

test('次要字段收进「更多」折叠区，默认收起', () => {
  const more = slice(createFn, 'const moreFields =', 'const allFields =')
  for (const key of ['deadline', 'estimate', 'consumed', 'qwtime']) {
    assert.match(more, new RegExp(`key: '${key}'`), `${key} 应在折叠区`)
  }
  // 主字段里不该再有它们（只切缺陷分支）
  const main = bugBranch()
  for (const key of ['consumed', 'qwtime', 'estimate']) {
    assert.doesNotMatch(main, new RegExp(`key: '${key}'`), `${key} 不该留在缺陷主字段区`)
  }
  assert.match(createFn, /setShowMore\(false\)/, '打开表单时应重置折叠状态')
  // 折叠必须真的生效：渲染时受 showMore 控制
  assert.match(createFn, /showMore\s*\n?\s*\? moreFields\.map/, '折叠区渲染必须受 showMore 控制')
})

test('必填校验与提交覆盖主字段 + 折叠字段', () => {
  assert.match(createFn, /const allFields = \[\.\.\.fields, \.\.\.moreFields\]/, '应合并两组字段')
  assert.match(createFn, /allFields\.find\(/, '校验应遍历 allFields')
})

test('所属执行 & 所属项目都按产品级联，且项目→执行靠 projectName 归属', () => {
  // 项目记录没有 product 字段、执行记录 product 恒为 0（多产品执行），
  // 所以「产品 → 项目」只能靠禅道自己的提单页接口，不能本地推导。
  assert.match(createFn, /cascade\.projects\.map/, '项目候选来自产品级联')
  assert.match(createFn, /cascade\.executions/, '执行候选来自产品级联')
  assert.match(createFn, /projectName === picked\.name/, '项目→执行按 projectName 归属过滤')
  assert.match(indexSrc, /projectName/, '后端应从执行显示名切出 projectName')
})

test('换产品要清掉旧的产品从属选择（项目/执行/版本）', () => {
  // 不清就会把缺陷挂到上一个产品的项目下——禅道不报错，但归属是错的。
  assert.match(createFn, /delete next\.project/, '应清 project')
  assert.match(createFn, /delete next\.execution/, '应清 execution')
  assert.match(createFn, /delete next\.openedBuild/, '应清 openedBuild')
})

test('项目 / 执行是可选（禅道页面上它们 required=false）', () => {
  // 与模块相反：禅道给 project / execution 的 form-group **没有** required 类。
  const pf = slice(createFn, 'const projectField = {', 'const executionField =')
  assert.doesNotMatch(pf, /required: true/, '所属项目不应必填')
  const ef = slice(createFn, 'const executionField = {', 'const versionField =')
  assert.doesNotMatch(ef, /required: true/, '所属执行不应必填')
})

test('字段顺序对齐禅道实际填写习惯（产品→项目→执行→版本→严重→优先→指派→标题）', () => {
  const branch = bugBranch()
  const order = ['productField', 'projectField', 'executionField', 'versionField', 'field.severity', 'field.pri', 'field.assignedTo', 'field.bugTitle']
  let last = -1
  for (const token of order) {
    const at = branch.indexOf(token)
    assert.ok(at >= 0, `缺陷表单应包含 ${token}`)
    assert.ok(at > last, `${token} 的位置应在上一项之后（顺序对齐禅道）`)
    last = at
  }
})

test('切换项目后，失效的执行要在提交前剔除', () => {
  // 否则会把缺陷挂到别的项目的执行下——禅道不报错，但归属是错的。
  assert.match(createFn, /stillValid/, '应有级联校验')
  assert.match(createFn, /delete payload\.execution/, '失效的 execution 应被剔除而非照发')
})

test('projects 已接入 bootstrap 与 Context', () => {
  assert.match(indexSrc, /client\.projects\(\)/, 'bootstrap 应取 projects')
  assert.match(indexSrc, /async projects\(\)/, 'ZentaoClient 应有 projects() 方法')
  assert.match(clientSrc, /projects:\s*\[\]/, 'Context 默认值应含 projects')
  assert.match(clientSrc, /\{ users, products, executions, projects \}/, 'Context value 应含 projects')
})

test('新建表单的项目下拉来自级联，且候选为空时不崩', () => {
  assert.match(createFn, /key: 'project'/, '应有 project 字段')
  // 候选为空时 .map 不能炸——用 cascade.projects（后端保证是数组）
  assert.match(createFn, /cascade\.projects\.map/, '应对 cascade.projects 调 map（后端保证数组）')
  assert.match(indexSrc, /projects: \[\]/, '没有产品时应回空数组')
})

test('i18n：新增字段文案中英双语齐全', () => {
  const zhStart = clientSrc.indexOf('const zh = {')
  const enStart = clientSrc.indexOf('const en = {')
  const zh = clientSrc.slice(zhStart, enStart)
  const en = clientSrc.slice(enStart, clientSrc.indexOf('function t('))
  for (const key of ['field.bugTitle', 'field.estimateHours', 'field.consumedHours', 'field.project']) {
    assert.match(zh, new RegExp(`'${key}':`), `中文字典缺 ${key}`)
    assert.match(en, new RegExp(`'${key}':`), `英文字典缺 ${key}`)
  }
})
