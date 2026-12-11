/**
 * 归一化与截图解析测试（用真实禅道返回的样例数据）。
 *
 * 登录方式现在只有账号密码，全部数据走 v2 API；截图不再依赖浏览器会话 Cookie，
 * 而是从步骤 HTML 里解析出文件 ID，再由 Host 侧用 v2 `/files/{id}/download` 取图。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeBug,
  normalizeTask,
  normalizeStory,
  normalizeAction,
  normalizeActions,
  extractStepImages,
  toFileId,
  looksLikeImage,
} from '../index.js'

const names = new Map([
  ['zhangsan', '张三'],
  ['wangwu', '王五'],
])
const nameOf = (account) => names.get(String(account ?? '')) ?? String(account ?? '')

test('normalizeBug：状态/严重度/优先级/负责人映射', () => {
  const bug = normalizeBug(
    {
      id: 90001,
      title: '上报任务管理：上报异常的回执中缺少.log文件',
      severity: 3,
      pri: 2,
      type: 'codeerror',
      status: 'resolved',
      assignedTo: 'zhangsan',
      openedBy: 'zhangsan',
      openedDate: '2026-11-23 21:27:04',
      deadline: '',
      product: 14,
      productName: '安全管理与态势分析平台',
      resolvedBy: 'wangwu',
      resolvedDate: '2026-11-25 10:11:00',
      resolution: 'fixed',
      steps: '<p><img src="{190001.png}" /></p>',
      files: [],
    },
    names,
    true,
  )
  assert.equal(bug.id, 90001)
  assert.equal(bug.statusText, '已解决')
  // 严重程度 3 = 「较大」、优先级 2 = 「P1」：
  // 取值域与文案都照禅道自己的 severityPicker / priPicker，
  // 不是 1-4 的「致命/严重/一般/提示」，也不是「紧急/高/中/低」。
  assert.equal(bug.severityText, '较大')
  assert.equal(bug.priText, 'P1')
  assert.equal(bug.typeText, '代码错误')
  assert.equal(bug.ownerName, '张三')
  assert.equal(bug.resolvedByName, '王五')
  assert.equal(bug.resolutionText, '已修复')
  assert.equal(bug.productName, '安全管理与态势分析平台')
  // 只有截图没有文字时 steps 会变空，但截图必须单独抽出来。
  assert.equal(bug.steps.includes('<p>'), false)
  assert.equal(bug.stepImages.length, 1)
  assert.equal(bug.stepImages[0].id, '190001')
})

test('normalizeBug：已关闭缺陷的 assignedTo="closed" 显示为占位符', () => {
  const bug = normalizeBug({ id: 1, status: 'closed', assignedTo: 'closed' }, names)
  assert.equal(bug.ownerName, '')
})

test('extractStepImages：从 file-read / fileID / files 三种写法里抽出文件 ID', () => {
  // 禅道真实返回：步骤只有一张截图，没有文字；stripHtml 会把 img 删掉导致步骤为空。
  const images = extractStepImages(
    '<p><img onload="setImageSize(this,0)" src="/biz/file-read-190001.png" alt="file-read-190001.png" /></p>' +
      '<img src="/biz/biz/index.php?m=file&f=read&t=png&fileID=190003" alt="b" />' +
      '<img src="/biz/files/190004" alt="c" />',
  )
  assert.equal(images.length, 3)
  assert.deepEqual(images.map((image) => image.id), ['190001', '190003', '190004'])
  assert.equal(images[0].alt, 'file-read-190001.png')
  // src 指向同源代理且只带文件 ID：不再依赖浏览器携带禅道 Cookie。
  assert.equal(images[0].src, '/zentao-panel/api/image?file=190001')
  assert.equal(images[0].src.startsWith('http'), false)
})

test('extractStepImages：多图去重、无图与非法输入', () => {
  const same = extractStepImages('<img src="/biz/file-read-1.png"><img src="/biz/file-read-1.png">')
  assert.equal(same.length, 1, '同一文件 ID 只保留一次')
  assert.deepEqual(extractStepImages('<p>纯文字</p>'), [])
  assert.deepEqual(extractStepImages(''), [])
  assert.deepEqual(extractStepImages(null), [])
  assert.deepEqual(extractStepImages('<img alt="没有 src">'), [])
})

test('normalizeAction：评论剥离 HTML，并抽出评论里的截图', () => {
  // 真实数据：缺陷 90001 的「激活」动态评论里内嵌了一张截图，stripHtml 会把它删掉。
  const actions = normalizeActions(
    {
      0: {
        id: 2000001,
        action: 'activated',
        actor: 'zhangsan',
        date: '2026-11-24 23:07:21',
        comment:
          '<p><span>失败回执（</span><code>.error</code><span>/</span><code>.log</code><span>）投放后，任务状态卡在「已上报」</span></p><p><img src="/biz/file-read-190003.png" alt="file-read-190003.png" /></p>',
      },
    },
    names,
  )
  assert.equal(actions.length, 1, '字典形式的 actions 也要能归一化')
  const action = actions[0]
  assert.equal(action.code, 'activated')
  assert.equal(action.actorName, '张三')
  assert.equal(action.comment.includes('<p>'), false, '评论要剥掉 HTML')
  assert.equal(action.comment.includes('失败回执'), true)
  // 评论里的截图必须抽出来，否则时间线只剩空白。
  assert.equal(action.commentImages.length, 1)
  assert.equal(action.commentImages[0].src, '/zentao-panel/api/image?file=190003')
})

test('normalizeAction：没有评论截图时 commentImages 为空数组', () => {
  const action = normalizeAction({ id: 1, action: 'opened', actor: 'x', comment: '<p>纯文字</p>' }, names)
  assert.deepEqual(action.commentImages ?? [], [])
})

test('toFileId：只接受纯数字文件 ID', () => {
  assert.equal(toFileId('190001'), '190001')
  assert.equal(toFileId(190001), '190001')
  assert.throws(() => toFileId('http://evil.test/a.png'), /非法的 file/)
  assert.throws(() => toFileId('../etc/passwd'), /非法的 file/)
  assert.throws(() => toFileId(''), /非法的 file/)
  assert.throws(() => toFileId(null), /非法的 file/)
})

test('looksLikeImage：只认位图文件头，登录页 HTML 会被挡掉', () => {
  // 需要至少 12 字节才能判定（避免把极短的噪声当图片）。
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  assert.equal(looksLikeImage(png), true)
  assert.equal(looksLikeImage(Buffer.from('<!DOCTYPE html><html>登录已超时', 'utf8')), false)
  assert.equal(looksLikeImage(Buffer.from('', 'utf8')), false)
  assert.equal(looksLikeImage(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false, '太短不判定')
})

test('normalizeStory：状态/阶段/优先级', () => {
  const story = normalizeStory(
    { id: 11001, title: '示例产品平台', status: 'active', stage: 'developing', pri: 2, assignedTo: 'zhangsan' },
    names,
    true,
  )
  assert.equal(story.statusText, '激活')
  assert.equal(story.stageText, '研发中')
  assert.equal(story.priText, 'P1')
  assert.equal(story.assignedToName, '张三')
})

/**
 * 期望交付时间回归。
 *
 * 真机现象：需求列表里所有「期望交付时间」都是空的。根因是禅道把该字段存成 `qwtime`，
 * 而需求的 `deadline` 恒为空——normalizeStory 只读了 deadline，于是整列都丢了。
 * 实测本账号 16 条指派给我的需求，qwtime 全都有值（如 12006 = 2026-12-31）。
 */
test('normalizeStory：期望交付时间取 qwtime（需求的 deadline 恒为空）', () => {
  const story = normalizeStory(
    { id: 12006, title: '示例新增采集模式', status: 'active', qwtime: '2026-12-31', deadline: '', zhengshine: '2026-12-20' },
    names,
  )
  assert.equal(story.deadline, '2026-12-31', '必须从 qwtime 取到期望交付时间')
  assert.equal(story.planOnline, '2026-12-20', '计划上线日期一并带出')

  // 真机里 deadline 为空串：不能被它覆盖成空。
  const withEmptyDeadline = normalizeStory({ id: 1, title: 'x', qwtime: '2026-11-30', deadline: '' }, names)
  assert.equal(withEmptyDeadline.deadline, '2026-11-30')

  // 没填时要稳定落到空串（界面按 falsy 判断是否渲染徽章）。
  const none = normalizeStory({ id: 2, title: 'y', qwtime: '' }, names)
  assert.equal(none.deadline, '')
  assert.equal(none.planOnline, '')
})

/**
 * 待评审人 `reviewer` 必须原样带出（它是**数组**）。
 *
 * 真机根因：normalizeStory 只带出 `reviewedBy`（已评审人），把 `reviewer` 整个丢了，
 * 于是"待我评审"维度在归一化之后就永远判定不出来 —— needsMyAction 看不到该字段，
 * 界面上"待我处理"会漏掉所有等我评审的需求。这条锁住它不被再次删掉。
 */
test('normalizeStory：保留待评审人 reviewer（数组形态，不能丢）', () => {
  const story = normalizeStory(
    { id: 10001, title: '评审中', status: 'reviewing', reviewer: ['zhouba', 'wujiu', 'me'], reviewedBy: ',zhouba' },
    names,
  )
  assert.deepEqual(story.reviewer, ['zhouba', 'wujiu', 'me'], 'reviewer 数组要原样保留')
  assert.equal(story.reviewedBy, ',zhouba', 'reviewedBy 仍按逗号串保留')

  // 缺字段时给空数组（而非 undefined），避免调用方 .map/.includes 抛错。
  assert.deepEqual(normalizeStory({ id: 1, title: 'x' }, names).reviewer, [])
  // 非数组（个别禅道版本可能给逗号串）也要收敛成数组，保证形态稳定。
  assert.deepEqual(normalizeStory({ id: 2, title: 'y', reviewer: 'a,b' }, names).reviewer, [],
    '非数组输入安全降级为空数组，而不是把字符串塞进数组字段')
})

/**
 * 动态时间线的动作码必须全部译成中文。
 *
 * 真机现象：需求详情「动态」里露出 reviewpassed / linked2build 英文码。
 * 根因是 ACTION_TEXT 只覆盖了少数码，而禅道 v2 的 actions **只回机器码、不回中文标签**，
 * 也没有可用的 label 字段——所以漏一个码就等于漏一条中文。
 * 这里的码取自禅道 `module/action/lang/zh-cn.php` 的 `$lang->action->label->*`。
 */
test('normalizeAction：动作码全部译成中文，不留英文码', () => {
  // 本实例（需求 #12002 等）真实出现过的码。
  const realCodes = [
    'opened', 'edited', 'reviewed', 'reviewpassed', 'assigned',
    'linked2build', 'linked2project', 'submitreview', 'createchildrenstory',
    'resolved', 'closed', 'commented', 'activated',
  ]
  for (const code of realCodes) {
    const action = normalizeAction({ action: code, actor: 'x', date: '2026-11-02 11:21:55' }, names)
    assert.equal(action.known, true, `${code} 必须有中文译名（否则时间线会露出英文码）`)
    assert.notEqual(action.text, code, `${code} 不能原样显示成英文码`)
    assert.match(action.text, /[\u4e00-\u9fa5]/, `${code} 的译名应含中文`)
  }
})

test('normalizeAction：未收录的码标记 known=false（便于发现遗漏）', () => {
  const action = normalizeAction({ action: 'someUnknownCode', actor: 'x' }, names)
  assert.equal(action.known, false)
  assert.equal(action.text, 'someUnknownCode', '认不出时保留原码，便于排查')
})

test('normalizeAction：extra 里带出目标对象名（关联构建要说清是哪个构建）', () => {
  // 禅道把目标放在 extra 里，形式是 HTML 链接。
  const linked = normalizeAction(
    {
      action: 'linked2build',
      actor: 'zhangsan',
      extra: "<a href='/biz/index.php?m=build&f=view&buildID=1805' data-app='project'>示例版本-1.0.3</a>\n",
    },
    names,
  )
  assert.equal(linked.text, '关联构建')
  assert.equal(linked.detail, '示例版本-1.0.3', '必须带出具体构建名，否则这条动态没有信息量')

  // 指派的 extra 是账号，应转成姓名（截图里曾显示 zhangsan）。
  const assigned = normalizeAction({ action: 'assigned', actor: 'zhaoliu', extra: 'zhangsan' }, names)
  assert.equal(assigned.text, '指派')
  assert.equal(assigned.detail, '张三', '指派目标要显示姓名而不是账号')

  // 评审结果的多值 + 大小写：`pass|draft` 与 `Pass` 都要译成中文。
  const passed = normalizeAction({ action: 'reviewpassed', actor: 'system', extra: 'pass|draft' }, names)
  assert.equal(passed.detail, '通过、草稿')
  const reviewed = normalizeAction({ action: 'reviewed', actor: 'liupeng', extra: 'Pass' }, names)
  assert.equal(reviewed.detail, '通过', '评审结果大小写不敏感')

  // 没有 extra 时不要渲染出 "undefined" 之类的噪声。
  const plain = normalizeAction({ action: 'opened', actor: 'x', extra: '' }, names)
  assert.equal(plain.detail, '')
})

test('normalizeAction：extra 随动作语义变化（关闭原因 / 解决方案也要中文）', () => {
  // 实测 closed 的 extra 是 'Postponed'、resolved 的是 'fixed'：
  // 不按动作区分语义的话，时间线上就会露出这两个英文。
  const closed = normalizeAction({ action: 'closed', actor: 'x', extra: 'Postponed' }, names)
  assert.equal(closed.text, '关闭')
  assert.equal(closed.detail, '延期', '关闭原因要译成中文（大小写不敏感）')

  const resolved = normalizeAction({ action: 'resolved', actor: 'x', extra: 'fixed' }, names)
  assert.equal(resolved.text, '解决')
  assert.equal(resolved.detail, '已修复')

  // 认不出的原因码原样保留，便于排查而不是显示空白。
  const other = normalizeAction({ action: 'closed', actor: 'x', extra: 'SomeOtherReason' }, names)
  assert.equal(other.detail, 'SomeOtherReason')
})

test('normalizeAction：图片附件带同源代理直链，非图片附件不给链接', () => {
  const actions = normalizeActions(
    {
      0: {
        id: 1,
        action: 'commented',
        actor: 'x',
        comment: '',
        files: [
          { id: 190001, title: 'image.png', size: 1024 },
          { id: 190002, title: 'report.docx', size: 2048 },
        ],
      },
    },
    names,
  )
  const files = actions[0].files
  // 代理只放行位图，非图片给了链接也是 415，所以只给图片链接。
  assert.equal(files[0].url, '/zentao-panel/api/image?file=190001')
  assert.equal(files[1].url, '')
})

test('normalizeTask：进度与剩余工时', () => {
  const task = normalizeTask(
    { id: 100, name: '示例专项测试', status: 'doing', estimate: 8, consumed: 3, left: 5, assignedTo: 'zhangsan' },
    names,
  )
  assert.equal(task.statusText, '进行中')
  assert.equal(task.estimate, 8)
  assert.equal(task.consumed, 3)
  assert.equal(task.left, 5)
  assert.equal(task.assignedToName, '张三')
})
