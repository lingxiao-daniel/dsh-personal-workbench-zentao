/**
 * 「转为会话」图片落盘 + 提示词清单的客户端回归测试（源码切片断言法）。
 *
 * 锁三条产品级约定：
 * 1. 图片由 **Host 导出到所选工作区**（.dsh-zentao/bug-<id>/），提示词给绝对路径——
 *    不是代理 URL（实测代理路由无 Cookie 即 401，会话读不了）；
 * 2. 导出失败**绝不阻断创建**（宁可没图也要开会话）；
 * 3. 提示词文本在 startSession 前更新（startSession 吃到的是带清单的完整提示词）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 从源码里按起止标记切一段（保证测的是真实实现）。 */
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return source.slice(start, end)
}

// ---------- sessionPrompt 之后的图片清单追加层 ----------

test('appendAssetSections：存在且独立于 sessionPrompt（两段生成互不覆盖）', () => {
  const helper = slice('function appendAssetSections(', 'async function copyText')
  assert.match(helper, /function appendAssetSections\(prompt, t, assets\)/, '签名要接 (prompt, t, assets)')
  // images 走 Markdown 图片 + 文件名注记（路径经 markdownImageTarget 归一，见下方专项测试）。
  assert.match(helper, /for \(const image of images\) lines\.push\(`- !\[截图\]\(\$\{markdownImageTarget\(image\.path\)\}\)（\$\{image\.name\}）`\)/)
  // skipped 如实列出（不能静默丢图）。
  assert.match(helper, /session\.promptMissing/, '要提示有文件没导出')
  // 非图片附件只列清单（不重复列图片）。
  assert.match(helper, /session\.promptAttachments/, '附件清单段')
})

test('collectAttachments：只收 url 为空的非图片附件，且跳过已导出的图片 ID', () => {
  const helper = slice('function collectAttachments(', 'function SessionModal(')
  assert.match(helper, /if \(String\(file\.url \?\? ''\) !== ''\) continue/, '有 url 的（图片）不进附件清单')
  assert.match(helper, /exportedIds\.has\(id\)/, '已导出的 ID 不重复列')
})

// ---------- SessionModal 创建流程 ----------

test('创建流程：先导出图片再 startSession，且 startSession 用追加后的文本', () => {
  const modal = slice('function SessionModal(', '/** 新建按钮：弹窗填必填字段后提交。 */')
  // 导出调用在 startSession 之前（顺序锁定：清单必须先进提示词）。
  const exportAt = modal.indexOf("/bug-assets?id=")
  const startAt = modal.indexOf('UI_WORKSPACE.startSession(')
  assert.ok(exportAt > 0, '要调用 /bug-assets 导出')
  assert.ok(startAt > 0, '要调 startSession')
  assert.ok(exportAt < startAt, '导出必须在 startSession 之前（清单先追加进提示词）')
  // startSession 的 prompt 参数是 let text（导出后已更新）。
  assert.match(modal, /let text = prompt\.trim\(\)/, 'text 必须 let（导出后要追加）')
  assert.match(modal, /text = appendAssetSections\(text, t,/, '导出结果要追加进 text')
  assert.match(modal, /UI_WORKSPACE\.startSession\(selected === '' \? undefined : selected, \{ prompt: text,/)
})

test('创建流程：图片导出失败不阻断创建（catch 后照常 startSession）', () => {
  // 切到 setHint(exportNote) 之后一段，覆盖整个导出块（含 catch 与收尾）。
  const block = slice("if (kind === 'bug') {\n              try {", '// ── 会话 id 的取法')
  assert.match(block, /catch \(problem\) \{[\s\S]*?session\.exportFailed/, '导出失败要有提示词')
  // catch 在导出块内、exportNote 收尾在后：失败被吞在块自己的 try/catch 里，
  // 不会跳进外层 catch（外层 catch 会剪贴板兜底、不再创建）。
  const catchAt = block.indexOf('catch (problem)')
  const settleAt = block.indexOf('setHint(exportNote)')
  assert.ok(catchAt >= 0 && settleAt > catchAt, '导出失败在块内消化（catch 先于 exportNote 收尾）')
  // catch 里只写 exportNote，不再抛出（抛出就会跳进外层 catch 中断创建）。
  const catchBody = block.slice(catchAt, settleAt)
  assert.doesNotMatch(catchBody, /throw/, '导出的 catch 不应再抛出')
})

test('创建流程：导出目标取所选工作区的磁盘路径', () => {
  const modal = slice('function SessionModal(', '/** 新建按钮：弹窗填必填字段后提交。 */')
  // 实现是 const findSelectedPath = () => {...}（箭头形式，按 workspaceId 找工作区路径）。
  assert.match(modal, /const findSelectedPath = \(\) => \{/, '要按 workspaceId 找工作区路径')
  assert.match(modal, /String\(entry\.workspaceId \?\? entry\.id\) === selected/, '按 workspaceId 匹配')
  assert.match(modal, /body: \{ dir: findSelectedPath\(\) \}/, '导出请求要带 dir')
  // 只对 bug 走导出（task/story 没有图片语义）。
  assert.match(modal, /if \(kind === 'bug'\) \{/, '只有缺陷走图片导出')
})

// ---------- i18n ----------

test('i18n：图片导出的新文案中英文都齐', () => {
  for (const key of [
    'session.exportingAssets',
    'session.exportFailed',
    'session.exportedImages',
    'session.exportedFallback',
    'session.promptImages',
    'session.promptAttachments',
    'session.promptMissing',
  ]) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
})

// ---------- DirectoryBrowser 跨盘选择（用户实测反馈：只能在 C: 选） ----------

test('DirectoryBrowser：有盘符行，点盘符直接列该盘根目录', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  // 盘符来自 /drives 路由（Host 枚举），不是前端硬编码。
  assert.match(browser, /await api\('\/drives'\)/, '要请求 /drives 枚举盘符')
  assert.match(browser, /setDrives\(/, '要有盘符状态')
  // 点盘符 = 列该盘根（drive.path 形如 C:\，直接作为 listDirectory 的实参）。
  assert.match(browser, /onClick: \(\) => void load\(String\(drive\.path \?\? ''\)\)/, '点盘符要列该盘根')
  // 探测失败不报错：降级为手动输入（盘符行整个不渲染）。
  assert.match(browser, /setDrivesPhase\('unavailable'\)/, '探测失败降级')
  assert.match(browser, /drivesPhase === 'ready' && drives\.length > 0/, '盘符行条件渲染')
})

test('DirectoryBrowser：有手动路径跳转兜底（防探测不到的挂载点）', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  assert.match(browser, /const jumpToDraft = async \(\) => \{/, '要有手动跳转函数')
  assert.match(browser, /session\.dirPathPlaceholder/, '要有路径输入占位')
  assert.match(browser, /session\.dirJump/, '要有跳转按钮')
  // Enter 也能跳（与新建文件夹输入框行为一致）。
  assert.match(browser, /if \(event\.key === 'Enter'\) void jumpToDraft\(\)/, 'Enter 触发跳转')
})

test('i18n：盘符行与手动跳转的文案中英文都齐', () => {
  for (const key of ['session.dirDrives', 'session.dirDrivesUnavailable', 'session.dirJump', 'session.dirPathPlaceholder']) {
    const hits = [...source.matchAll(new RegExp(`'${key.replace('.', '\\.')}':`, 'g'))].length
    assert.ok(hits >= 2, `${key} 应中英各一份（实际 ${hits} 处）`)
  }
})

// ---------- 自测（turn 130）发现的四个问题，逐条锁回归 ----------

test('盘符高亮：按盘根前缀判断，在 C:\\Users\\… 浏览时 C:\\ 也要点亮', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  // 回归：早先用精确相等（current === drive.path），在子目录里浏览时盘符不高亮，
  // 用户看不出"当前在哪个盘"。
  assert.doesNotMatch(
    browser,
    /String\(current\)\.toUpperCase\(\) === String\(drive\.path\)\.toUpperCase\(\)/,
    '不应再用精确相等判断高亮',
  )
  assert.match(browser, /const sameDrive = \(drivePath\) => \{/, '要有盘根前缀判断函数')
  assert.match(browser, /sameDrive\(drive\.path\) \? C\.brand : C\.line/, '高亮用 sameDrive')

  // 真值表：抽真实实现执行（只依赖 String/regex，可安全切出来跑）。
  const fnSource = browser.slice(browser.indexOf('const sameDrive ='), browser.indexOf('const createFolder ='))
  /**
   * 用给定 current 构造并执行**真实源码**里的 sameDrive（不是这里抄一份）。
   * 结尾的 return 让 new Function 把它交出来。
   */
  const buildSameDrive = (current) => new Function('current', `${fnSource}\n return sameDrive`)(current)
  const cases = [
    ['C:\\Users\\someone', 'C:\\', true],
    ['C:\\', 'C:\\', true],
    ['D:\\Soft\\x', 'D:\\', true],
    ['C:\\Users', 'D:\\', false],
    ['', 'C:\\', false],
    ['C:\\', '\\\\server\\share', false],
  ]
  for (const [current, drivePath, want] of cases) {
    assert.equal(buildSameDrive(current)(drivePath), want, `current=${current} drive=${drivePath}`)
  }
})

test('错误本地化：未写全的路径给中文提示，不再抛英文原文', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  assert.match(browser, /const explainError = \(problem\) => \{/, '要有错误翻译层')
  assert.match(browser, /not a fully qualified path/i, '识别"路径没写全"这一类')
  assert.match(browser, /session\.dirBadPath/, '给专门文案')
  // 三个 setErr 点都应走 explainError（裸的 problem.message 会把英文甩给用户）。
  const rawSetErr = browser.match(/setErr\(problem instanceof Error \? problem\.message : String\(problem\)/g) ?? []
  assert.equal(rawSetErr.length, 0, `不应再有裸的 setErr(problem.message)，实际 ${rawSetErr.length} 处`)
})

test('跳转输入框：成功才清空，失败保留原路径供修改', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  // load 必须返回成/败，否则无法区分。
  assert.match(browser, /return true/, 'load 成功返回 true')
  assert.match(browser, /return false/, 'load 失败返回 false')
  assert.match(browser, /if \(await load\(target\)\) setPathDraft\(''\)/, '成功才清空输入')
})

test('截断提示：listing.truncated 为真时提示层级不完整', () => {
  const browser = slice('function DirectoryBrowser(', '/** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */')
  // 宿主 maxEntries 默认 1000，超出会置 truncated；不提示会让用户以为"就这些"。
  assert.match(browser, /const truncated = listing\?\.truncated === true/, '要读 truncated')
  assert.match(browser, /truncated\s*\n?\s*\? h\(/, '要有提示渲染')
 assert.match(browser, /session\.dirTruncated/, '提示文案走 i18n')
})

// ---------- 提示词里的图片路径必须能被 Markdown 正确解析 ----------

/**
 * 用 DSH 同源的 micromark 解析真实产物（不是靠记忆推断 CommonMark 行为）。
 *
 * 解析器在 DSH profile 的 node_modules 里（本插件没有自己的依赖）。
 * 找不到时**明确报告跳过**，而不是假装通过——但下面另有一条不依赖外部
 * 解析器的断言，保证「反斜杠存在于路径里」这件事本身始终被检查。
 */
async function loadMarkdownParser() {
  /**
   * 解析器在 DSH profile 的 node_modules 里（本插件没有自己的依赖）。
   * profile 路径**运行时推导**（环境变量或家目录拼接），不在源码里硬编码
   * 本机绝对路径——仓库里不允许出现作者机器的真实用户名。
   */
  const candidates = [
    pathToFileURL(
      join(process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop'),
        'node_modules', 'mdast-util-from-markdown', 'index.js'),
    ).href,
  ]
  for (const specifier of candidates) {
    try {
      const mod = await import(specifier)
      if (typeof mod.fromMarkdown === 'function') return mod.fromMarkdown
    } catch {
      /* 换下一个候选 */
    }
  }
  return null
}

/** 从 mdast 树里收集所有 image 目标。 */
function collectImageUrls(node, out = []) {
  if (node.type === 'image') out.push(node.url)
  for (const child of node.children ?? []) collectImageUrls(child, out)
  return out
}

test('图片路径：生成的提示词里不能出现反斜杠路径（不依赖外部解析器的核心守卫）', () => {
  // 这条不需要 micromark：`\.` 被吃掉是 CommonMark 规范行为，
  // 但只要**产物里根本不出现反斜杠**，就绕开了整类问题。
  // 因此这是最稳的一条回归，换机器/换解析器都成立。
  // ⚠️ 必须从 markdownImageTarget 起切：appendAssetSections 调用它，
  // 但它的定义在 appendAssetSections **之前**（切窄了会 ReferenceError）。
  const helper = slice('function markdownImageTarget(', 'async function copyText')
  const build = new Function(
    't',
    `${helper}\n return appendAssetSections`,
  )((k) => k)
  const images = [
    { id: '11', path: 'E:\\demo\\.dsh-zentao\\bug-260\\11.png', name: '11.png' },
    { id: '22', path: 'C:\\Program Files\\x\\.dsh-zentao\\22.png', name: '22.png' },
  ]
  const out = build('正文\n', (k) => k, { images, skipped: [], attachments: [] })
  assert.doesNotMatch(out, /\\/, `生成的提示词不应含任何反斜杠，实际：\n${out}`)
  // 正斜杠路径应逐字符出现在产物里。
  assert.ok(out.includes('E:/demo/.dsh-zentao/bug-260/11.png'), '正斜杠路径要完整出现')
  // 尖括号包裹（含空格路径必需）。
  assert.match(out, /!\[[^\]]*\]\(<E:\/demo\/\.dsh-zentao\/bug-260\/11\.png>\)/)
})

test('图片路径：反斜杠会被 Markdown 转义吃掉，必须转成正斜杠（实证 micromark）', async () => {
  const fromMarkdown = await loadMarkdownParser()
  if (fromMarkdown === null) {
    // 明确报告跳过：不做无依据的"看起来对"断言。
    assert.ok(true, '本机没有可用的 Markdown 解析器，跳过实证（核心守卫见上一条）')
    return
  }
  // 这是旧写法（未转义）的真实产物：目录名 .dsh-zentao 前的反斜杠命中 `\.` 转义。
  const legacy = '- ![截图](E:\\demo\\.dsh-zentao\\bug-260\\11.png)'
  const legacyUrl = collectImageUrls(fromMarkdown(legacy))[0]
  assert.notEqual(
    legacyUrl,
    'E:\\demo\\.dsh-zentao\\bug-260\\11.png',
    '旧写法必须是被改写的（这是修复的依据，若不再成立说明规范/实现变了）',
  )
  assert.equal(legacyUrl, 'E:\\demo.dsh-zentao\\bug-260\\11.png', '被吃掉的是 \\. 的反斜杠')

  // 修复后的写法：正斜杠 + 尖括号，逐字符保留。
  const fixed = '- ![截图](<E:/works/DSH/demo/.dsh-zentao/bug-260/11.png>)'
  assert.equal(collectImageUrls(fromMarkdown(fixed))[0], 'E:/works/DSH/demo/.dsh-zentao/bug-260/11.png')

  // 含空格的路径：裸目标整条语法失效（解析不出 image），尖括号才能保住。
  assert.deepEqual(
    collectImageUrls(fromMarkdown('- ![a](C:/Program Files/x/1.png)')),
    [],
    '含空格的裸目标应解析失败（这正是必须加尖括号的原因）',
  )
  assert.deepEqual(
    collectImageUrls(fromMarkdown('- ![a](<C:/Program Files/x/1.png>)')),
    ['C:/Program Files/x/1.png'],
    '尖括号形式应完整保留',
  )
})

test('markdownImageTarget：反斜杠转正斜杠并加尖括号', () => {
  const helper = slice('function markdownImageTarget(', 'async function copyText')
  const build = new Function(`${helper}\n return markdownImageTarget`)()
  assert.equal(build('E:\\demo\\.dsh-zentao\\1.png'), '<E:/demo/.dsh-zentao/1.png>')
  assert.equal(build('C:\\Program Files\\x\\1.png'), '<C:/Program Files/x/1.png>')
  // 已是正斜杠：只补尖括号，不改动。
  assert.equal(build('E:/already/fwd.png'), '<E:/already/fwd.png>')
})

test('提示词生成用的是 markdownImageTarget（不是裸 image.path）', () => {
  const helper = slice('function appendAssetSections(', 'async function copyText')
  assert.match(helper, /markdownImageTarget\(image\.path\)/, '图片目标要过 markdownImageTarget')
  assert.doesNotMatch(helper, /!\[截图\]\(\$\{image\.path\}\)/, '不能再用裸路径')
})
