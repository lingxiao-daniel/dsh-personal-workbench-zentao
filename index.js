/**
 * 禅道面板 Host 半边。
 *
 * 职责：拿账号密码向禅道 OpenAPI v2 换 token（内存缓存，401 时自动重登），
 * 把面板要用的数据收敛成精简 JSON，通过 webServer 暴露同源只读路由
 * `/zentao-panel/api/*` 给 Web 页面里的 Client 半边取数。
 *
 * 为什么不让前端直连禅道：token 必须留在 Host 侧，浏览器同源请求也避开了 CORS。
 */

import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

// ---- 测试工作台扩展（本地 fork 追加） ----
import { WorkbenchStore, DEFAULT_WRITE_POLICY } from './lib/workbench-store.mjs'
import { buildWorkbench, offlineToWorkItem, paginateWithCounts } from './lib/workitems.mjs'
import { DEFAULT_RISK_CONFIG as DEFAULT_CONFIG, LEVEL_RANK, isDone } from './lib/risk.mjs'
import { buildParticipation, toLedgerEntries, lifecyclePhase, needsMyAction } from './lib/story-scope.mjs'
// HTTP / 文本小工具（纯函数，已从本文件抽到 lib/，见该模块头部说明）。
import { isLoopback, looksLikeImage, stripHtml, textOf, toFileId, writeJson } from './lib/http-util.mjs'
// 网页端作用域查询（P2-1 / 批次 5）：补「我转出的」视角，见该模块头部说明。
import { ZentaoWebScope, fetchVerifiedAssignedTo } from './lib/scope-client.mjs'

/**
 * 地址 / 账号 / 密码一律不写进插件代码：首次启动是空的，
 * 由用户在面板「设置」里填写后落到 profile 数据目录（见 ACCOUNT_FILE）。
 * 这里保留空默认值只是为了给 AccountStore 一个同形状的兜底。
 */
const DEFAULT_BASE_URL = ''
const DEFAULT_ACCOUNT = ''
const DEFAULT_PASSWORD = ''
/** 本插件所有 HTTP 路由的公共前缀。 */
const ROUTE_PREFIX = '/zentao-panel/api'
/**
 * 图片代理路由前缀。
 * 禅道把 zentaosid 写成 `path=/biz/; HttpOnly` 且没有 SameSite=None，浏览器按 Lax 处理；
 * 工作台页面与禅道不同源（不同端口或主机），跨站 <img> 不会带上这个 Cookie，
 * 于是禅道 302 到登录页，截图全部裂开。这里由 Host 侧带 Cookie 取图再同源回吐，
 * 浏览器就不再需要跨站携带禅道 Cookie。
 */
const IMAGE_PREFIX = `${ROUTE_PREFIX}/image`
/** 单张图片代理的体积上限（字节），避免把大文件塞进内存。 */
const IMAGE_MAX_BYTES = 20 * 1024 * 1024
/**
 * 「转为会话」导出图片的落盘目录名（所选工作区下的隐藏目录）。
 *
 * 为什么不直接让会话读图片代理：插件路由带「连接信任检查 + 回环校验」，
 * 只放行携带浏览器会话的请求（实测无 Cookie 请求 401）；会话进程不是浏览器。
 * 文件落到磁盘、提示词里给绝对路径，是会话一定能读的通道。
 */
const ASSETS_DIR_NAME = '.dsh-zentao'
/**
 * 允许代理的图片类型（禅道 file-read 返回 image/png 等）。
 * 只放行不会执行脚本的位图：SVG 能带 <script>，一旦从本插件的同源地址吐出去，
 * 就等于在已登录的 DSH 源上执行任意脚本，所以直接不放行。
 */
const IMAGE_ALLOWED_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
])
/** 扩展名 → MIME 兜底：禅道对个别下载口只给 application/octet-stream。 */
const MIME_BY_EXTENSION = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
}
/** MIME → 扩展名反查：导出图片命名用。注意 jpeg 有两个合法扩展名，反查只取 jpg（历史上禅道文件名两者都有，取更常见的 jpg）。 */
export const EXT_BY_MIME = Object.fromEntries(
  Object.entries(MIME_BY_EXTENSION)
    // 反向遍历（jpeg 在 jpg 之后出现），保留先写入的 jpg。
    .reverse()
    .map(([extension, mime]) => [mime, extension]),
)
/** 单次禅道请求超时（毫秒）。 */
const REQUEST_TIMEOUT_MS = 60000
/** 「我的待办」聚合结果缓存时长（毫秒），避免每次刷新打十几次禅道。 */
const MINE_TTL_MS = 60000
/** 产品/迭代列表缓存时长（毫秒）。 */
const LIST_TTL_MS = 5 * 60 * 1000
/** 缺陷列表缓存时长（毫秒）。按「账号 + 产品 + 视图」缓存。 */
const BUGS_TTL_MS = 60000
/** 「我参与的需求」缓存时长（毫秒）。 */
const STORIES_TTL_MS = 60000
/** 全局搜索缓存时长（毫秒）。 */
const SEARCH_TTL_MS = 60000
/**
 * 各类 Map 缓存的**条数上限**。
 *
 * 这些 Map 的 key 含用户输入或账号×产品×视图的组合，只写不淘汰就是一条单调增长的
 * 内存泄漏（`searchCache` 的 key 直接是用户敲的每个关键词）。这里给一个远高于
 * 正常使用规模的硬上限，超过时按「最久未访问」淘汰。
 */
const CACHE_MAX_ENTRIES = 200
/**
 * 「我的待办」聚合时**每类扫描**的并发上限。
 * 禅道没有跨产品的"我的"接口，只能逐个产品/迭代查（本项目 29 产品 + 173 迭代）。
 *
 * 三类扫描是并行跑的，所以实际总并发 = 3 × 该值。
 * 实测该服务端单请求延迟波动极大（同一接口 0.4s ~ 8s），并发开太高反而更容易
 * 撞上慢响应、整体更慢；8 是保守且稳定的选择。
 */
const MINE_CONCURRENCY = 8
/** 扫迭代任务时的每页条数：实测 200 比 1000 略快（单迭代任务通常很少）。 */
const MINE_TASK_PAGE = 200
/**
 * 「我的待办」可容忍的最长陈旧时长（毫秒）：1 小时。
 *
 * 全量扫描实测约 49s（168 个请求、被长尾支配），而打开工作台是高频动作，
 * 不能让用户每隔 5 分钟就再等一次。这里放宽到 1 小时：打开时先直接用缓存秒出，
 * 并在后台静默刷新，用户看到的至多是 1 小时前的数据。
 */
const MINE_STALE_MS = 60 * 60 * 1000
/**
 * 「作用域快路径已确认空集」的负缓存时长（毫秒）。
 *
 * 为什么需要它：某些账号「指派给我的缺陷/任务」确实是 0（实测本账号如此）。
 * 这类账号走不了快路径，但"试一次"本身要花时间（热 cookie 约 418ms、
 * 冷启动约 1.6s）。若每次刷新都白试，它们会**净变慢**——那是引入回归。
 *
 * 为什么可以缓存：空集是稳定状态（不会凭空出现新条目）。
 * 唯一会改变它的是**写操作**（把某条指派给自己），而
 * `invalidateMine()` 会清掉这份记录，所以不会被它挡住。
 *
 * 5 分钟只是"兜底上限"：正常路径下任何相关写操作都会立即清掉。
 */
const SCOPE_EMPTY_SKIP_MS = 5 * 60 * 1000

/**
 * 数据目录解析优先级：
 *   1. 插件配置 dataDir（可在 profile 的 cordis.patch.yml 里给 personal-workbench 指定）
 *   2. 环境变量 DSH_WORKBENCH_DATA_DIR
 *   3. DSH_HOME（如 <DSH_HOME>）→ <DSH_HOME>/dsh-zentao-panel
 *   4. profile 兜底 ~/.dsh/profiles/<p>/data/dsh-zentao-panel
 */
function resolveDataDir(config) {
  const fromConfig = String(config?.dataDir ?? '').trim()
  if (fromConfig) return fromConfig
  const fromEnv = process.env.DSH_WORKBENCH_DATA_DIR
  if (fromEnv) return fromEnv
  const home = process.env.DSH_HOME
  if (home) return join(home, 'dsh-zentao-panel')
  const profile = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop')
  return join(profile, 'data', 'dsh-zentao-panel')
}

/** 请求体上限，防止被塞爆内存。 */
const MAX_BODY_BYTES = 64 * 1024

/** 缺陷状态码 → 中文。 */
const BUG_STATUS_TEXT = { active: '激活', resolved: '已解决', closed: '已关闭', postponed: '已延期' }
/**
 * 缺陷严重程度码 → 中文。
 *
 * ⚠️ **不是 1-4，而是 2-5**（且 `0` 是空值占位）。权威来源是禅道自己的
 * 「提 Bug」页里 `severityPicker` 的 `items`：
 *   {"0":"","2":"严重","3":"较大","4":"一般","5":"较小"}
 * 实测 300 条真实缺陷，取值也只落在 2/3/4/5 —— 从没出现过 1 或 6。
 *
 * 旧表写的是 `{1:'致命',2:'严重',3:'一般',4:'建议'}`，
 * 结果把「较大」显示成「一般」、「一般」显示成「提示」、「较小」根本没定义。
 * 这类枚举**不要靠猜**，去禅道页面读它的 items。
 */
const SEVERITY_TEXT = { 2: '严重', 3: '较大', 4: '一般', 5: '较小' }
/**
 * 优先级码 → 中文。
 *
 * ⚠️ 禅道实际是 **P0/P1/P2**（取值 1/2/3），不是「紧急/高/中/低」。
 * 权威来源：同一页面的 `priPicker` `items` = {"1":"P0","2":"P1","3":"P2"}；
 * 实测 300 条缺陷只出现 pri=1/2/3，没有 4。
 * 保留 P 编号而不是译成形容词：禅道界面上就叫 P0/P1/P2，用户按这个对齐。
 */
const PRI_TEXT = { 1: 'P0', 2: 'P1', 3: 'P2' }
/** 任务状态码 → 中文。 */
const TASK_STATUS_TEXT = { wait: '未开始', doing: '进行中', done: '已完成', pause: '已暂停', cancelled: '已取消', closed: '已关闭' }
/** 需求状态码 → 中文。 */
const STORY_STATUS_TEXT = { draft: '草稿', active: '激活', reviewing: '评审中', changed: '已变更', closed: '已关闭' }
/** 各对象可执行的动作及其接口契约（字段白名单 + 数字字段）。 */
const ACTION_SPEC = {
  bug: {
    resolve: {
      collection: 'bugs',
      suffix: '/resolve',
      method: 'PUT',
      fields: ['resolution', 'resolvedDate', 'resolvedBuild', 'assignedTo', 'comment'],
    },
    close: { collection: 'bugs', suffix: '/close', method: 'PUT', fields: ['comment'] },
    activate: {
      collection: 'bugs',
      suffix: '/activate',
      method: 'PUT',
      fields: ['openedBuild', 'assignedTo', 'comment'],
    },
    edit: {
      collection: 'bugs',
      suffix: '',
      method: 'PUT',
      // assignedTo 必须在这里：pickFields 会按白名单过滤，漏掉就等于"指派静默失效"
      // （禅道收到一个不含 assignedTo 的 PUT，返回 200 成功，但处理人根本没变）。
      // comment 同样必须放行：缺陷「指派」要能带备注，漏掉会让备注被静默丢弃。
      fields: ['title', 'severity', 'pri', 'type', 'steps', 'project', 'execution', 'story', 'assignedTo', 'comment'],
      numeric: ['severity', 'pri', 'project', 'execution', 'story'],
    },
    delete: { collection: 'bugs', suffix: '', method: 'DELETE', fields: [] },
  },
  task: {
    start: {
      collection: 'tasks',
      suffix: '/start',
      method: 'PUT',
      fields: ['realStarted', 'consumed', 'left', 'assignedTo', 'comment'],
      numeric: ['consumed', 'left'],
    },
    finish: {
      collection: 'tasks',
      suffix: '/finish',
      method: 'PUT',
      fields: ['currentConsumed', 'realStarted', 'finishedDate', 'assignedTo', 'consumed', 'comment'],
      numeric: ['currentConsumed', 'consumed'],
    },
    close: { collection: 'tasks', suffix: '/close', method: 'PUT', fields: ['comment'] },
    activate: {
      collection: 'tasks',
      suffix: '/activate',
      method: 'PUT',
      fields: ['left', 'assignedTo', 'comment'],
      numeric: ['left'],
    },
    edit: {
      collection: 'tasks',
      suffix: '',
      method: 'PUT',
      fields: ['name', 'assignedTo', 'pri', 'estimate', 'estStarted', 'deadline', 'desc'],
      numeric: ['pri', 'estimate'],
    },
    delete: { collection: 'tasks', suffix: '', method: 'DELETE', fields: [] },
  },
  story: {
    edit: {
      collection: 'stories',
      suffix: '',
      method: 'PUT',
      // qwtime = 期望交付时间（需求没有 deadline 字段，禅道用它存期望交付）。
      fields: ['title', 'pri', 'estimate', 'assignedTo', 'qwtime'],
      numeric: ['pri', 'estimate'],
    },
    change: {
      collection: 'stories',
      suffix: '/change',
      method: 'PUT',
      fields: ['title', 'reviewer', 'spec', 'verify'],
    },
    close: {
      collection: 'stories',
      suffix: '/close',
      method: 'PUT',
      fields: ['closedReason', 'comment'],
    },
    activate: {
      collection: 'stories',
      suffix: '/activate',
      method: 'PUT',
      fields: ['assignedTo', 'comment'],
    },
    delete: { collection: 'stories', suffix: '', method: 'DELETE', fields: [] },
  },
}

/** 各对象的新建接口契约。 */
const CREATE_SPEC = {
  bug: {
    collection: 'bugs',
    // ⚠️ 白名单漏字段 = 静默丢弃：`pickFields` 只保留这里列出的键，
    // 漏了就是"提交成功但字段没生效"（与指派那次同一个坑）。
    // 这里的字段对应禅道「提 Bug」页能落地的那部分；
    // openedBuild / module / plan / execution 暂缺，因为产品级接口对你当前账号 Not allowed。
    // `estimate` / `consumed` 是工时（预计/实际），禅道自己也用这两个名字。
    fields: [
      'productID', 'title', 'openedBuild', 'project', 'execution', 'module', 'branch',
      'severity', 'pri', 'type', 'steps', 'story',
      'assignedTo', 'deadline', 'estimate', 'consumed', 'qwtime',
    ],
    numeric: ['productID', 'project', 'execution', 'branch', 'severity', 'pri', 'story', 'estimate', 'consumed'],
    /**
     * 必填项对齐禅道「提 Bug」页的 form-group.required（实测 9 项）：
     *   product, module, openedBuild, assignedTo, title, type, severity, pri, steps
     *
     * 但只把我们**界面上确实提供**的几项设成必填。
     * 其中 `module` 是实测撞出来的：不传它禅道直接报「所属模块不能为空」——
     * 早期版本把它判成"做不了"，结果生不出单。
     *
     * 注意 `steps` 仍是**非**必填：网页端标红星，但 v2 API 实测允许空
     * （该产品下已有多条 steps 为空的缺陷）。网页红星是表单校验，不是接口契约。
     */
    required: ['productID', 'title', 'module'],
  },
  task: {
    collection: 'tasks',
    fields: ['name', 'executionID', 'type', 'assignedTo', 'estStarted', 'deadline', 'pri', 'estimate', 'desc', 'story'],
    numeric: ['executionID', 'pri', 'estimate', 'story'],
    required: ['name', 'executionID'],
  },
  story: {
    collection: 'stories',
    fields: ['productID', 'title', 'pri', 'estimate', 'spec', 'verify', 'assignedTo', 'category', 'source', 'qwtime'],
    numeric: ['productID', 'pri', 'estimate'],
    required: ['productID', 'title'],
  },
}

/**
 * 从表单里挑出白名单字段，数字字段转成数字，空字符串视为未填。
 * @param {Record<string, unknown>} input - 前端提交的值。
 * @param {string[]} fields - 允许的字段。
 * @param {string[]} [numeric] - 需要转数字的字段。
 */
function pickFields(input, fields, numeric) {
  const result = {}
  for (const key of fields) {
    const raw = input?.[key]
    if (raw === undefined || raw === null || raw === '') continue
    if (numeric?.includes(key)) {
      const value = Number(raw)
      if (!Number.isFinite(value)) continue
      result[key] = value
    } else {
      result[key] = raw
    }
  }
  return result
}

/** 缺陷类型码 → 中文。 */
const BUG_TYPE_TEXT = {
  codeerror: '代码错误',
  config: '配置相关',
  install: '安装部署',
  security: '安全相关',
  performance: '性能问题',
  standard: '标准规范',
  automation: '测试脚本',
  designdefect: '设计缺陷',
  others: '其他',
}
/** 需求阶段码 → 中文。 */
const STORY_STAGE_TEXT = {
  wait: '未开始',
  planned: '已计划',
  // 禅道里这个值在不同版本写成 projeted / projected，两个都收。
  projeted: '已立项',
  projected: '已立项',
  developing: '研发中',
  developed: '研发完毕',
  testing: '测试中',
  tested: '测试完毕',
  verified: '已验收',
  released: '已发布',
  closed: '已关闭',
}
/**
 * 操作历史里的动作码 → 中文。
 *
 * 键名与文案取自禅道自己的 `module/action/lang/zh-cn.php` 里 `$lang->action->label->*`，
 * 而不是凭感觉翻译；这里统一去掉原文案的过去式「了」（历史条目已有时间列，读起来更紧凑），
 * 并保留本项目既有条目的用词。
 *
 * ⚠️ 禅道 v2 的 actions **只回机器码、不回中文标签**，也没有可用的 label 字段，
 * 所以这张表必须自己保证覆盖率：漏一个码，时间线上就会直接露出英文（如 reviewpassed）。
 */
const ACTION_TEXT = {
  opened: '创建',
  created: '创建',
  openedbysystem: '系统创建',
  edited: '编辑',
  assigned: '指派',
  resolved: '解决',
  closed: '关闭',
  closedbychild: '同步关闭',
  closedbyparent: '同步关闭',
  closedbysystem: '系统关闭',
  activated: '激活',
  activatedbychild: '激活',
  started: '开始',
  finished: '完成',
  finishedbychild: '完成',
  paused: '暂停',
  resumed: '恢复',
  restarted: '继续',
  changed: '变更',
  commented: '备注',
  reviewed: '评审',
  confirmed: '确认',
  bugconfirmed: '确认',
  deleted: '删除',
  undeleted: '还原',
  undeletedby: '还原',
  syncdocs: '同步文档',
  // 需求评审流（本实例真实出现：12002 等需求的历史里就有这两条）。
  submitreview: '提交评审',
  reviewpassed: '确认通过',
  reviewrejected: '评审拒绝',
  reviewreverted: '撤销变更',
  reviewclarified: '待明确',
  recalled: '撤销评审',
  recalledchange: '撤销变更',
  addreviewer: '添加评审人',
  deletereviewer: '删除评审人',
  // 关联类动作（本实例真实出现：需求被关联到构建/项目）。
  linked2build: '关联构建',
  linked2project: '关联项目',
  linked2plan: '关联计划',
  linked2release: '关联发布',
  linked2execution: '关联执行',
  linked2kanban: '关联看板',
  linked2bug: '关联缺陷',
  linked2testtask: '关联测试单',
  linked2revision: '关联代码提交',
  unlinkedfrombuild: '移除构建',
  unlinkedfromproject: '移除项目',
  unlinkedfromplan: '移除计划',
  unlinkedfromrelease: '移除发布',
  unlinkedfromexecution: '移除执行',
  unlinkedfromtesttask: '移除测试单',
  unlinkedfromrevision: '取消关联代码提交',
  // 父子需求 / 需求拆分。
  createchildrenstory: '创建子需求',
  deletechildrenstory: '删除子需求',
  linkchildstory: '关联子需求',
  unlinkchildstory: '取消关联子需求',
  unlinkchildrenstory: '取消关联子需求',
  linkparentstory: '关联父需求',
  unlinkparentstory: '取消关联父需求',
  subdividestory: '细分需求',
  // 任务父子关系。
  createchildren: '创建子任务',
  deletechildrentask: '删除子任务',
  linkchildtask: '关联子任务',
  unlinkchildtask: '取消关联子任务',
  linkparenttask: '关联父任务',
  unlinkparenttask: '取消关联父任务',
  // 类型转换 / 流转。
  frombug: '由缺陷转入',
  tostory: '转为需求',
  totask: '转为任务',
  converttotask: '转为任务',
  fromlib: '从用例库导入',
  // 其余常见动作。
  saveddraft: '存为草稿',
  verified: '验收',
  blocked: '阻塞',
  hangup: '挂起',
  canceled: '取消',
  delayed: '延期',
  moved: '移动',
  copied: '复制',
  imported: '导入',
  uploaded: '上传',
  downloaded: '下载',
  notified: '通知',
  tracked: '跟踪',
  estimated: '估算',
  recordestimate: '记录工时',
  editestimate: '编辑工时',
  deleteestimate: '删除工时',
  collected: '收藏',
  uncollected: '取消收藏',
  marked: '编辑',
  hidden: '隐藏',
  published: '发布',
  releaseddoc: '发布',
  archived: '归档',
  executed: '执行',
  run: '执行',
  failed: '执行失败',
  syncgrade: '同步层级',
  synctwins: '同步修改',
  gitcommited: '提交代码',
  svncommited: '提交代码',
  createmr: '关联合并请求',
  deletemr: '取消合并请求',
  createdsnapshot: '创建快照',
  restoredsnapshot: '还原快照',
  editsnapshot: '编辑快照',
  deletesnapshot: '删除快照',
  linkedrepo: '关联代码库',
  unlinkedrepo: '取消关联代码库',
}
/** 缺陷解决方案码 → 中文。 */
const RESOLUTION_TEXT = {
  fixed: '已修复',
  notrepro: '无法重现',
  bydesign: '设计如此',
  duplicate: '重复缺陷',
  external: '外部原因',
  postponed: '延期处理',
  willnotfix: '不予解决',
  tostory: '转为需求',
}






/**
 * 提取重现步骤里内嵌的图片。
 *
 * 禅道的步骤 HTML 里放的是网页地址（`<img src="...fileID=190001">` 或 `file-read-190001.png`），
 * stripHtml 会把标签整段删掉，导致「只有截图、没有文字」的步骤整块变空。
 *
 * 这里只解析出**文件 ID**：图片由 Host 侧用 v2 `/files/{id}/download`（认 token）取回，
 * 前端拿同源代理地址 `<IMAGE_PREFIX>?file=<id>` 即可，不再依赖浏览器携带禅道 Cookie。
 * @param {any} value - 步骤 HTML / 评论 HTML。
 * @returns {{ id: string, alt: string, src: string }[]}
 */
function extractStepImages(value) {
  if (typeof value !== 'string') return []
  const seen = new Set()
  const images = []
  for (const tag of value.match(/<img[^>]*>/gi) ?? []) {
    const src = tag.match(/src=["']([^"']+)["']/i)?.[1]
    if (!src) continue
    // 形如 fileID=190001 / file-read-190001.png / files/190001 都归一到文件 ID。
    // 列表接口还会返回占位写法 `{190001.png}`（未渲染的步骤），同样要认。
    const id =
      src.match(/[?&]fileID=(\d+)/i)?.[1] ??
      src.match(/file-read-(\d+)/i)?.[1] ??
      src.match(/\/files?\/(\d+)/i)?.[1] ??
      src.match(/\{(\d+)\./)?.[1] ??
      ''
    if (id === '') continue
    if (seen.has(id)) continue
    seen.add(id)
    images.push({
      id,
      alt: tag.match(/alt=["']([^"']*)["']/i)?.[1] ?? '',
      src: `${IMAGE_PREFIX}?file=${encodeURIComponent(id)}`,
    })
  }
  return images
}


/**
 * 禅道 OpenAPI 客户端：负责登录换 token、401 自动重登与常用查询。
 */
/**
 * 账号密码存储：读写 profile 下的 account.json（权限 600）。
 * 文件不存在时回落到插件配置里的默认值，方便首次使用。
 */
class AccountStore {
  /**
   * @param {string} file - 凭据文件绝对路径。
   * @param {{ baseUrl: string, account: string, password: string }} defaults - 插件配置里的默认值。
   */
  constructor(file, defaults) {
    this.file = file
    this.defaults = defaults
    /** @type {{ baseUrl: string, account: string, password: string, stored: boolean } | undefined} */
    this.value = undefined
  }

  /** 读取当前凭据（带内存缓存）。 */
  read() {
    if (this.value !== undefined) return this.value
    let stored = {}
    try {
      stored = JSON.parse(readFileSync(this.file, 'utf8')) ?? {}
    } catch {
      stored = {}
    }
    const account = String(stored.account ?? '').trim()
    // loggedOut：用户主动退出登录后不再回落到插件配置里的默认密码。
    const loggedOut = stored.loggedOut === true
    const password = loggedOut ? '' : String(stored.password ?? '')
    this.value = {
      baseUrl: String(stored.baseUrl ?? '').trim().replace(/\/+$/, '') || this.defaults.baseUrl,
      account: account || this.defaults.account,
      // 退出登录后不回落到默认密码，否则「退出」等于没退。
      password: loggedOut ? '' : password || this.defaults.password,
      // 网页端长期 cookie（`za`/`zp`）：作用域端点复用（P2-1）。
      // 退出登录时一并作废——否则"退出"之后仍能靠 cookie 取到数据。
      cookie: loggedOut ? {} : (stored.cookie && typeof stored.cookie === 'object' ? stored.cookie : {}),
      // 是否真的落过盘（用于界面提示「当前用的是默认账号」）。
      stored: Boolean(account && password),
      // 只支持账号密码登录：token/cookie 均需手工维护，已在多环境验证不可靠，故移除。
      mode: 'password',
    }
    return this.value
  }

  /**
   * 覆写凭据。
   *
   * ⚠️ 账号**没变**时要保留已存的网页端 cookie：
   * 用户只是重填了一次密码（常见于"密码改了但账号没变"），
   * 这份 cookie 仍属同一账号、通常仍然有效，丢掉它会让下一次取数多做一次网页登录。
   * 账号**变了**则必须清掉：旧 cookie 属于旧账号，留着会拿旧登录态查新账号的数据
   * （结果错、且完全不报错——这正是最危险的一类）。
   *
   * @param {{ baseUrl: string, account?: string, password?: string }} next - 已验证过的凭据。
   */
  save(next) {
    const account = String(next.account ?? '').trim()
    // 读一次磁盘上的原始内容：内存里的 value 不含最新的 cookie 变更详情。
    let raw = {}
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8')) ?? {}
    } catch {
      raw = {}
    }
    const sameAccount = String(raw.account ?? '').trim() === account && account !== ''
    const cookie = sameAccount && raw.cookie && typeof raw.cookie === 'object' ? raw.cookie : {}
    const payload = {
      baseUrl: next.baseUrl,
      account,
      password: String(next.password ?? ''),
      loggedOut: false,
      cookie,
    }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(payload, null, 2), { mode: 0o600 })
    this.value = {
      baseUrl: payload.baseUrl,
      account: payload.account,
      password: payload.password,
      // 必须是对象（与 read() 的形状一致）：写成 '' 会让下游 `cookie[name]` 变成
      // 对字符串取索引，表现为"cookie 明明存了却读不到"。
      cookie,
      stored: Boolean(payload.account && payload.password),
      mode: 'password',
    }
  }

  /**
   * 保存网页端长期 cookie（`za`/`zp`），供作用域端点复用（P2-1）。
   *
   * 为什么单独存而不是塞进 `save()`：这两件事的生命周期不同。
   * 凭据是用户填的、长期不变；cookie 是服务端发的、约 30 天过期、
   * 且**每次登录都会刷新**。混在一起会让"保存账号"这种操作意外清掉仍在有效的 cookie。
   *
   * 明文风险与密码同级（都在 0600 的 account.json 里），
   * 所以这里沿用同一个文件与权限，不额外降低安全姿势。
   *
   * @param {Record<string, string>} cookies - 要保存的 cookie 键值。
   */
  saveCookies(cookies) {
    try {
      const current = this.read()
      // 再读一次磁盘上的原始内容：内存里的 value 不含 cookie，直接写会把它抹掉。
      let raw = {}
      try {
        raw = JSON.parse(readFileSync(this.file, 'utf8')) ?? {}
      } catch {
        raw = {}
      }
      const payload = {
        baseUrl: raw.baseUrl ?? current.baseUrl,
        account: raw.account ?? current.account,
        password: raw.password ?? '',
        loggedOut: raw.loggedOut === true,
        cookie: cookies && typeof cookies === 'object' ? cookies : {},
      }
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify(payload, null, 2), { mode: 0o600 })
      // 内存缓存同步，避免同进程内下次 read() 拿到旧值。
      if (this.value !== undefined) this.value.cookie = payload.cookie
    } catch {
      // cookie 落盘失败不影响本次请求（下次重新登录即可）。
    }
  }

  /** 退出登录：保留地址与账号，只抹掉密码。 */
  clear() {
    try {
      const current = this.read()
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(
        this.file,
        JSON.stringify(
          {
            baseUrl: current.baseUrl,
            account: current.account,
            password: '',
            loggedOut: true,
            // 退出登录必须同时作废长期 cookie：否则"退出"之后
            // 作用域端点仍能靠它取到数据，等于没退。
            cookie: {},
          },
          null,
          2,
        ),
        { mode: 0o600 },
      )
    } catch {
      // 退出登录失败不阻塞界面。
    }
    this.value = undefined
  }
}

/**
 * 读取并解析 JSON 请求体（超限直接截断）。
 * @param {any} req - Node 请求对象。
 * @returns {Promise<any>} 解析结果，非法 JSON 返回空对象。
 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > MAX_BODY_BYTES) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'))
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

/**
 * 把禅道文件 ID 落成安全的文件名：`<id>.<ext>`（默认 png）。
 * 只做「白名单扩展名 + 固定模式」，不信任禅道侧的原始文件名，防路径穿越。
 * @param {string|number} fileId - 禅道文件 ID（纯数字）。
 * @param {string} contentType - `fileBinary` 判定出的 MIME。
 */
function assetFileName(fileId, contentType) {
  const extension = EXT_BY_MIME[String(contentType ?? '').toLowerCase()] ?? 'png'
  return `${String(fileId).replace(/\D+/g, '') || '0'}.${extension}`
}

/**
 * 把文件安全地写到目录里：
 * - 文件名只允许字母数字点下划线连字符与中文，其余替换成下划线（防穿越/非法字符）；
 * - 目标已存在且内容相同则跳过（幂等：同一缺陷反复转会话不会重复下载）。
 * @param {string} dir - 目标目录。
 * @param {string} name - 期望文件名。
 * @param {Buffer} body - 内容。
 * @returns {Promise<string>} 实际写出的绝对路径。
 */
async function writeAsset(dir, name, body) {
  const safeName =
    String(name ?? '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim() || 'file'
  // 防穿越兜底：join 后必须仍在 dir 里。
  const target = join(dir, safeName)
  const resolvedDir = resolve(dir)
  const resolvedTarget = resolve(target)
  if (!resolvedTarget.startsWith(resolvedDir + sep)) {
    throw Object.assign(new Error(`非法的文件名：${safeName}`), { status: 400 })
  }
  try {
    const existing = await readFile(resolvedTarget)
    if (existing.equals(body)) return resolvedTarget
  } catch {
    /* 不存在即首次写入 */
  }
  // 目录不存在时自动补建（exportRoot 已建过，这里只是兜底，recursive 幂等）。
  mkdirSync(resolve(dir), { recursive: true })
  await writeFile(resolvedTarget, body)
  return resolvedTarget
}

/**
 * 枚举本机盘符（Windows）。
 *
 * 为什么不用 wmic/fsutil：两者在精简宿主里可能缺失或被策略拦截；
 * 对 `X:\` 逐个 fs access 探测是纯 Node 标准库做法（实测 C/D/E 正确返回，
 * 不存在的盘符会抛错被跳过）。非 Windows 平台返回空数组——
 * POSIX 下 `/` 就是根，浏览器组件从 home 一路「上一级」即可达根，不需要盘符行。
 * @returns {Promise<Array<{ path: string, label: string }>>}
 */
async function listDrives() {
  if (process.platform !== 'win32') return []
  const { access } = await import('node:fs/promises')
  const drives = []
  for (let code = 65; code <= 90; code++) {
    const path = `${String.fromCharCode(code)}:\\`
    try {
      await access(path)
      drives.push({ path, label: path })
    } catch {
      /* 盘符不存在（或光驱空），跳过 */
    }
  }
  return drives
}

/**
 * 「转为会话」的图片落盘（独立函数版，吃任意提供 `bug` / `fileBinary` 的 client，
 * 路由直接调它——测试的假 client 也走**同一份**真实实现）。
 *
 * 把缺陷相关图片（重现步骤内嵌 + 评论内嵌 + 评论图片附件）下载并写到
 * `dir/bug-<id>/`（或插件数据目录兜底），返回可直接写进提示词的路径清单。
 *
 * 为什么由 Host 做而不是前端拿代理 URL：代理路由只放行携带浏览器会话的请求
 * （requestRejection + 回环校验，实测无 Cookie 即 401），会话进程读不到；
 * 而 Host 持有禅道 token，可以真实取图落盘，提示词里的本地路径会话一定能读。
 *
 * @param {any} client - 禅道客户端（需要 bug(id) 与 fileBinary(id)）。
 * @param {number} id - 缺陷 ID。
 * @param {string} [dir] - 目标目录（前端所选工作区路径）；空/非法用插件数据目录。
 * @param {string} [assetsDir] - 插件数据目录（兜底根）。
 * @returns {Promise<{ images: Array<{ id: string, path: string, name: string }>, skipped: Array<{ id: string, title: string, reason: string }>, dir: string }>}
 */
async function exportBugAssets(client, id, dir, assetsDir) {
  const bug = await client.bug(id)
  /** 去重的下载清单：key 是文件 ID（同图在步骤/评论/附件重复出现只下一次）。 */
  const wanted = new Map()
  for (const image of Array.isArray(bug.stepImages) ? bug.stepImages : []) {
    if (String(image.id ?? '') !== '') wanted.set(String(image.id), { id: String(image.id), name: '', reason: 'step' })
  }
  for (const action of Array.isArray(bug.actions) ? bug.actions : []) {
    for (const image of Array.isArray(action.commentImages) ? action.commentImages : []) {
      if (String(image.id ?? '') !== '' && !wanted.has(String(image.id))) {
        wanted.set(String(image.id), { id: String(image.id), name: '', reason: 'comment' })
      }
    }
    for (const file of Array.isArray(action.files) ? action.files : []) {
      // normalizeAction 只给图片附件生成 url（非图会是 415），所以 url 非空即图片。
      if (Number(file.id ?? 0) > 0 && String(file.url ?? '') !== '' && !wanted.has(String(file.id))) {
        wanted.set(String(file.id), { id: String(file.id), name: String(file.title ?? ''), reason: 'attachment' })
      }
    }
  }
  const root = await exportRoot(client, dir, `bug-${Number(id) || 0}`, assetsDir)
  const images = []
  const skipped = []
  for (const entry of wanted.values()) {
    try {
      const resource = await client.fileBinary(entry.id)
      // 附件带原始文件名（更可读）；内嵌图没有可靠文件名，用 id 命名。
      const name = entry.name !== '' ? entry.name : assetFileName(entry.id, resource.contentType)
      const path = await writeAsset(root, name, resource.body)
      images.push({ id: entry.id, path, name })
    } catch (problem) {
      // 单图失败不整单失败：记下原因让提示词如实说"这张没带过去"。
      skipped.push({ id: entry.id, title: entry.name || `#${entry.id}`, reason: problem instanceof Error ? problem.message : String(problem) })
    }
  }
  return { images, skipped, dir: root }
}

/**
 * 导出根目录：优先用前端所选工作区下的 `.dsh-zentao/`，写不进（目录不存在/不可写）退回
 * 插件数据目录 `.dsh-zentao/`。创建失败直接抛，调用方转成 5xx 提示。
 * @param {any} client - 禅道客户端（取 assetsDir 兜底）。
 * @param {string} [dir] - 前端所选工作区路径。
 * @param {string} [subdir] - 子目录名（bug-<id>）。
 * @param {string} [fallbackRoot] - 兜底数据目录。
 */
async function exportRoot(client, dir, subdir, fallbackRoot) {
  /** 统一拼目标目录（usable 探测与返回值必须指向**同一个**目录）。 */
  const targetOf = (candidate) => join(candidate, ASSETS_DIR_NAME, subdir ?? '')
  /** 校验一个候选根：能 mkdirSync 且能写出探针文件才算可用。 */
  const usable = (candidate) => {
    try {
      const target = targetOf(candidate)
      mkdirSync(target, { recursive: true })
      const probe = join(target, '.probe')
      writeFileSync(probe, 'ok')
      unlinkSync(probe)
      return true
    } catch {
      return false
    }
  }
  const wanted = String(dir ?? '').trim()
  if (wanted !== '' && usable(wanted)) return targetOf(wanted)
  // 前端目录不可用时兜底到插件数据目录——图片不能静默消失。
  const fallback = String(fallbackRoot ?? client.assetsDir ?? '').trim()
  if (fallback !== '' && usable(fallback)) return targetOf(fallback)
  throw Object.assign(new Error('无法创建导出目录（所选工作区与插件数据目录都不可写）'), { status: 500 })
}

class ZentaoClient {
  /**
   * @param {{ baseUrl?: string, account?: string, password?: string }} config - 插件配置。
   * @param {AccountStore} store - 凭据存储（临时探测客户端不传）。
   * @param {WorkbenchStore} [workbench] - 工作台存储（需求参与台账）。
   *   注意与 `store`（凭据）**不是同一个东西**：凭据走 account.json，
   *   台账走 workbench.db。早期把台账写到 `this.store` 上会静默无效
   *   （AccountStore 没有那些方法，可选链调用直接跳过）。
   */
  constructor(config, store, workbench) {
    /** @type {AccountStore | undefined} 凭据存储（临时探测客户端不传）。 */
    this.store = store
    /**
     * 导出兜底目录（config.dataDir）。前端没选工作区/前端目录写入失败时，
     * 图片落到这里，提示词仍给出可读的绝对路径——宁可降级也不静默丢图。
     */
    this.assetsDir = resolveDataDir(config)
    /** @type {WorkbenchStore | undefined} 工作台存储（参与台账 / 缓存）。 */
    this.workbench = workbench
    /** @type {{ baseUrl: string, account: string, password: string }} */
    this.defaults = {
      baseUrl: String(config?.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
      account: String(config?.account ?? DEFAULT_ACCOUNT),
      password: String(config?.password ?? DEFAULT_PASSWORD),
    }
    /** @type {{ token: string, user: Record<string, unknown> } | undefined} */
    this.session = undefined
    /** 登录互斥，避免并发请求同时登录。 */
    this.loginPromise = undefined
    /** @type {{ at: number, value: unknown } | undefined} */
    this.mineCache = undefined
    /** @type {{ at: number, value: unknown } | undefined} 快路径临时快照（等后台权威扫描覆盖）。 */
    this.mineFastCache = undefined
    /** @type {Map<string, string> | undefined} */
    this.userNames = undefined
    /** @type {{ at: number, value: Array<{ id: number, name: string }> } | undefined} */
    this.productsCache = undefined
    /** @type {{ at: number, value: Array<{ id: number, name: string, status: string, parent: number }> } | undefined} */
    this.projectsCache = undefined
    /** @type {BoundedMap<string, { at: number, value: unknown }>} 执行下的版本列表（键是执行 ID） */
    this.buildsCache = new BoundedMap()
    /** @type {BoundedMap<string, { at: number, value: unknown }>} 新建表单的级联候选（键是产品 ID） */
    this.createOptionsCache = new BoundedMap()
    /** @type {{ at: number, value: Array<Record<string, unknown>> } | undefined} */
    this.executionsCache = undefined
    /** @type {{ at: number, value: Array<{ account: string, realname: string }> } | undefined} */
    this.usersCache = undefined
    /** @type {BoundedMap<string, { at: number, value: unknown }>} 全局搜索结果缓存（带上限） */
    this.searchCache = new BoundedMap()
    /**
     * @type {BoundedMap<string, { at: number, list: object[] }>} 缺陷列表缓存（带上限）。
     * 键是 `账号::产品::视图`——归属判定强依赖账号，换账号必须不复用。
     */
    this.bugsCache = new BoundedMap()
    /**
     * @type {Map<string, { at: number, value: object }>} 「我参与的需求」缓存（带上限）。
     * 键是账号：结果是"全生命周期"的（含已关闭），与产品视图选择无关。
     */
    this.myStoriesCache = new BoundedMap()
    /** @type {Map<string, Promise<any>>} 进行中的取数 Promise（单飞去重用）。 */
    this.inflight = new Map()
    /**
     * @type {Map<string, ZentaoWebScope>} 网页端作用域客户端（键是 `baseUrl::account`）。
     *
     * 按账号缓存而不是单例：cookie 与账号绑定，换账号必须换客户端，
     * 否则会拿旧账号的 cookie 查新账号的数据（结果错但不报错）。
     */
    this.scopeClients = new Map()
    /** 作用域通道最近一次失败原因（空串表示正常）；用于诊断，不参与业务判断。 */
    this.scopeLastError = ''
    /**
     * @type {Map<string, number>} 「作用域某类已确认空集」的时刻（负缓存）。
     * 键是 `账号::kind`；见 SCOPE_EMPTY_SKIP_MS 的说明。
     */
    this.scopeEmptySkip = new Map()
  }

  /** 当前生效的配置（有 store 时以文件为准）。 */
  get settings() {
    return this.store ? this.store.read() : this.defaults
  }

  get baseUrl() {
    return this.settings.baseUrl
  }

  get account() {
    return this.settings.account
  }

  get password() {
    return this.settings.password
  }

  /** 清空会话与各类缓存（换账号、退出登录时调用）。 */
  reset() {
    this.session = undefined
    this.loginPromise = undefined
    this.mineCache = undefined
    // 换账号/退出后不要再把旧账号的磁盘缓存捞回来。
    this.storeWarmTried = false
    this.mineFastCache = undefined
    // 同样作废可能正在跑的刷新（否则旧账号的结果会写进新账号的缓存）。
    this.mineGeneration = (this.mineGeneration ?? 0) + 1
    this.userNames = undefined
    this.productsCache = undefined
    this.projectsCache = undefined
    this.executionsCache = undefined
    this.usersCache = undefined
    // 这些 Map 的 key 含用户输入或账号×产品×视图组合，必须带上限
    // （见 BoundedMap：超过上限按最久未访问淘汰）。
    this.searchCache = new BoundedMap()
    this.bugsCache = new BoundedMap()
    this.myStoriesCache = new BoundedMap()
    // 版本列表按执行 ID 缓存，同样带上限。
    this.buildsCache = new BoundedMap()
    // 新建表单级联候选按产品 ID 缓存。
    this.createOptionsCache = new BoundedMap()
    // 进行中的取数 Promise（单飞去重用）。key 与各自缓存一致。
    this.inflight = new Map()
    // 作用域客户端同样要换：它的 cookie 属于**上一个账号**，
    // 留着会拿旧账号的登录态去查新账号（数据错且不报错）。
    this.scopeClients = new Map()
    this.scopeLastError = ''
    // 负缓存同样要清：它记的是"上一个账号某类为空"，
    // 换了账号还用就会**跳过新账号本该做的查询**（表现为新账号看不到数据）。
    this.scopeEmptySkip = new Map()
  }

  /**
   * 登录换取 token。
   * @returns {Promise<{ token: string, user: Record<string, unknown> }>} 会话信息。
   */
  async login() {
    // 代码里不存地址和账号，没配置就明确提示去设置里填。
    if (this.baseUrl === '' || this.account === '' || this.password === '') {
      throw Object.assign(new Error('还没有配置禅道地址或账号，请点右上角「设置」填写后保存'), { status: 401 })
    }
    const response = await fetch(`${this.baseUrl}/users/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: this.account, password: this.password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const body = await response.text()
    let payload
    try {
      payload = JSON.parse(body)
    } catch {
      throw new Error(`禅道登录返回非 JSON（HTTP ${response.status}）：${body.slice(0, 120)}`)
    }
    if (!response.ok || payload.status !== 'success' || typeof payload.token !== 'string') {
      const detail = textOf(payload.error) || body.slice(0, 120)
      const error = new Error(`禅道登录失败（HTTP ${response.status}）：${detail}`)
      // 401 让前端识别成「需要重新填账号」。
      error.status = 401
      throw error
    }
    return { token: payload.token, user: payload.user ?? {} }
  }

  /**
   * 取当前会话，没有则用账号密码登录。
   * @returns {Promise<{ token: string, user: Record<string, unknown> }>} 会话信息。
   */
  async ensureSession() {
    if (this.session !== undefined) return this.session
    if (this.loginPromise === undefined) {
      this.loginPromise = this.login().then(
        (session) => {
          this.session = session
          this.loginPromise = undefined
          return session
        },
        (error) => {
          this.loginPromise = undefined
          throw error
        },
      )
    }
    return this.loginPromise
  }

  /**
   * 取网页端作用域客户端（P2-1 / 批次 5）。
   *
   * ── 为什么是"懒创建 + 允许失败"──
   * 这套端点依赖网页 Cookie 登录，是**额外**的一条通道：
   * 它只用来补「我转出的」这个现有实现覆盖不到的口径。
   * 因此这里任何失败都返回 `undefined`，由调用方降级——**绝不让主流程挂掉**。
   *
   * ── 为什么按 baseUrl+account 缓存 ──
   * cookie 是登录态、与账号绑定。换账号必须换客户端，否则会拿旧账号的 cookie
   * 去查新账号的"我转出的"（返回的是旧账号的数据，且完全不报错）。
   *
   * @returns {ZentaoWebScope | undefined} 客户端；配置不全时 undefined。
   */
  scopeClient() {
    const { baseUrl, account, password, cookie } = this.settings
    if (baseUrl === '' || account === '' || password === '') return undefined
    const key = `${baseUrl}::${account}`
    if (this.scopeClients.get(key) === undefined) {
      this.scopeClients.set(
        key,
        new ZentaoWebScope({
          baseUrl,
          account,
          password,
          // 复用落盘的长期 cookie（约 30 天），避免每次进程启动都重新登录。
          cookies: cookie,
          onCookies: (next) => {
            // 只在内容真的变了才落盘：这个回调每次请求都会触发，
            // 无脑写会让每个请求都伴随一次磁盘写。
            const before = this.settings.cookie ?? {}
            const changed =
              Object.keys(next).length !== Object.keys(before).length ||
              Object.keys(next).some((name) => before[name] !== next[name])
            if (changed) this.store?.saveCookies?.(next)
          },
        }),
      )
    }
    return this.scopeClients.get(key)
  }

  /**
   * 查「我转出的」条目（`assignedBy` 视角）。
   *
   * 这是本批次要修的**已知缺陷**：现有实现靠禅道当前字段 + 本地台账判断参与，
   * 而实测「一批被转派的需求在转派后对方编辑、再由第三人关闭」时，
   * 这些需求在**所有当前字段里都找不到原指派人**（assignedTo/lastEditedBy/closedBy 全被覆盖）。
   * 作用域端点由**服务端**按 `assignedBy` 查询，不受字段被覆盖影响。
   *
   * 失败/不可用一律返回 `undefined`（调用方静默降级），并带 `why` 便于排查。
   *
   * @param {string} kind - bug / task / story。
   * @returns {Promise<{rows: object[], total: number, truncated: boolean} | undefined>}
   */
  async scopeAssignedBy(kind) {
    const client = this.scopeClient()
    if (client === undefined) return undefined
    try {
      const ready = await client.ensureSession()
      if (!ready.ok) {
        this.scopeLastError = String(ready.why ?? '登录失败')
        return undefined
      }
      const result = await client.fetchScopeAll(kind, 'assignedBy')
      if (!result.ok) {
        this.scopeLastError = String(result.why ?? '查询失败')
        return undefined
      }
      this.scopeLastError = ''
      return { rows: result.rows, total: result.total, truncated: result.truncated }
    } catch (failure) {
      // 任何异常（网络、解析、超时）都不能影响主流程——这条通道是**增强**。
      this.scopeLastError = failure instanceof Error ? failure.message : String(failure)
      return undefined
    }
  }

  /**
   * 用作用域端点快速取「指派给我的缺陷 / 任务」（P2-1 第二步）。
   *
   * ── 为什么只迁这两类，而不迁需求 ──
   * 需求的「我参与」有 6 个维度（openedBy/assignedTo/reviewer/reviewedBy/closedBy/
   * lastEditedBy），而作用域端点只认前两类（`reviewer` 参数实测**不被识别**）。
   * 实测本账号现有 73 条需求里，有 **15 条**（closedBy + lastEditedBy 维度）
   * 是作用域覆盖不到的——整体迁移会**静默漏掉**它们。所以需求维持现有扫描
   * （它同时服务需求页签，口径必须共用一套）。
   *
   * ── 为什么每类都要"空集即回退" ──
   * 实测一个危险特性：**查询参数不被识别时端点回全量**，而不是回空
   * （`story/zzzNotAField` 与 `story/reviewer` 都返回 12712 条）。
   * 但缺陷维度上，不存在的字段回的是 **0 条**——与"真的没有"**无法区分**。
   * 因此判据是保守的：**只有"非空且逐行自证属于我"才采用**，
   * 空集/失败/自证不过一律回退到现有全量扫描（宁可慢，不可错）。
   *
   * 代价要说清楚：像本账号这样"指派给我的缺陷/任务恰好为 0"的用户，
   * 两条快路径都不会启用，**看不到加速**。这是为正确性付的代价，不是遗漏。
   *
   * @param {string} account - 当前账号。
   * @returns {Promise<{bugs?: object[], tasks?: object[], notes: string[]}>} 可用的结果。
   */
  async mineViaScope(account) {
    const notes = []
    const out = {}
    if (account === '') return { notes }
    const client = this.scopeClient()
    if (client === undefined) return { notes }

    /**
     * 负缓存：作用是**避免重复白试**。
     *
     * 背景（实测）：本账号「指派给我的缺陷/任务」为 0 → 快路径不采用 → 回退扫描。
     * 而"试一次"要花时间：热 cookie 约 418ms、冷启动约 1.6s（含登录）。
     * 若每次刷新都白试一次，这类账号会**净变慢**——那是引入回归，不是优化。
     *
     * 所以：某类查出空集且已回退后，在 TTL 内不再重试。
     * 权威性由 `invalidateMine()` 保证：任何写操作（指派/解决/新建）都会清掉它，
     * 所以"我刚把缺陷指派给自己"不会被这个缓存挡住。
     */
    const skipKey = `${account}::`
    const skipped = (kind) => {
      const at = this.scopeEmptySkip?.get(`${skipKey}${kind}`)
      return at !== undefined && Date.now() - at < SCOPE_EMPTY_SKIP_MS
    }
    const markSkipped = (kind) => {
      if (this.scopeEmptySkip === undefined) this.scopeEmptySkip = new Map()
      this.scopeEmptySkip.set(`${skipKey}${kind}`, Date.now())
    }

    try {
      const ready = await client.ensureSession()
      if (!ready.ok) {
        notes.push(`作用域通道不可用（${ready.why}）`)
        return { notes }
      }
    } catch (failure) {
      notes.push(`作用域登录异常：${failure instanceof Error ? failure.message : failure}`)
      return { notes }
    }

    const names = await this.names()
    // 缺陷与任务各取一次，彼此独立（一类失败不影响另一类）。
    // 已判定为空的类别直接跳过，不再白发请求。
    const [bugResult, taskResult] = await Promise.all([
      skipped('bug')
        ? Promise.resolve({ ok: false, why: 'skipped', cachedEmpty: true })
        : fetchVerifiedAssignedTo(client, 'bug', account).catch((failure) => ({
            ok: false,
            why: failure instanceof Error ? failure.message : String(failure),
          })),
      skipped('task')
        ? Promise.resolve({ ok: false, why: 'skipped', cachedEmpty: true })
        : fetchVerifiedAssignedTo(client, 'task', account).catch((failure) => ({
            ok: false,
            why: failure instanceof Error ? failure.message : String(failure),
          })),
    ])

    if (bugResult.ok && bugResult.rows.length > 0) {
      // 与现有口径对齐：未关闭（作用域返回的行**含已关闭**，必须自己滤）。
      // 行内自带 productName（实测），所以不必再逐产品映射名称。
      out.bugs = bugResult.rows
        .filter((bug) => String(bug?.status ?? '') !== 'closed')
        .map((bug) => normalizeBug(bug, names))
      notes.push(`缺陷走作用域快路径（${out.bugs.length} 条）`)
      this.scopeEmptySkip?.delete(`${skipKey}bug`)
      // 自愈是**静默**的：不记下来则出问题时无法区分"本来就慢"与"一直在重登"。
      if (bugResult.healed === true) notes.push('缺陷：网页登录态已过期，本次已自动重新登录')
    } else if (bugResult.cachedEmpty === true) {
      notes.push('缺陷：近期已确认作用域为空集，跳过重试')
    } else if (bugResult.ok) {
      markSkipped('bug')
      notes.push('缺陷作用域返回空集，无法自证，已回退全量扫描')
    } else {
      // 走到这里通常是"网页登录态失效且自动重登也失败了"（密码改了/账号停用/网络不通）。
      // 自愈能覆盖"cookie 单纯过期"，但覆盖不了凭据本身不对——那种情况必须让用户知道去哪修。
      notes.push(
        bugResult.unauthenticated === true
          ? `缺陷：禅道网页登录失败，已回退全量扫描（请到「设置」检查账号密码）：${bugResult.why}`
          : `缺陷作用域不可用，已回退全量扫描：${bugResult.why}`,
      )
    }

    if (taskResult.ok && taskResult.rows.length > 0) {
      // 与现有口径对齐：排除 done/closed/cancel（禅道仪表盘也不计已取消）。
      // 行内自带 executionName（实测），不必再逐迭代映射名称。
      out.tasks = taskResult.rows
        .filter((task) => !['done', 'closed', 'cancel'].includes(String(task?.status ?? '')))
        .map((task) => normalizeTask(task, names))
      notes.push(`任务走作用域快路径（${out.tasks.length} 条）`)
      this.scopeEmptySkip?.delete(`${skipKey}task`)
      if (taskResult.healed === true) notes.push('任务：网页登录态已过期，本次已自动重新登录')
    } else if (taskResult.cachedEmpty === true) {
      notes.push('任务：近期已确认作用域为空集，跳过重试')
    } else if (taskResult.ok) {
      markSkipped('task')
      notes.push('任务作用域返回空集，无法自证，已回退全量扫描')
    } else {
      notes.push(
        taskResult.unauthenticated === true
          ? `任务：禅道网页登录失败，已回退全量扫描（请到「设置」检查账号密码）：${taskResult.why}`
          : `任务作用域不可用，已回退全量扫描：${taskResult.why}`,
      )
    }

    return { ...out, notes }
  }

  /**
   * 让「我的待办」聚合结果立即失效。
   *
   * 背景：`mine()` 把聚合结果缓存 60s，并允许最长 1 小时的 stale-while-revalidate。
   * 但**本插件自己写完禅道后从没失效过这份缓存**，于是"把需求转派给别人"这种操作
   * 在界面刷新后依然会把该条挂在「我」名下（用户看到的是"指派了但工作台没更新"）。
   * 所有经本插件落地的写操作成功后都必须调用这里。
   *
   * 内存与磁盘快照一起清：只清内存的话，进程重启后 `loadWarmMine` 会把旧快照捞回来。
   */
  invalidateMine() {
    this.mineCache = undefined
    this.mineFastCache = undefined
    // 缺陷列表缓存同样要清：它按账号/产品/视图缓存 60s，写操作后若不清，
    // 用户"把缺陷指派给别人"之后再打开页签还会看到它挂在自己名下。
    // 必须是 BoundedMap（带上限），不能用裸 Map——否则反复写操作会把上限丢掉。
    this.bugsCache = new BoundedMap()
    // 需求同理：转派后要立刻从"待我处理"里消失，但台账仍会记住我参与过。
    this.myStoriesCache = new BoundedMap()
    // 搜索结果里也含归属字段（row.mine），写操作后同样要失效，
    // 否则"刚指派完再搜索仍看到旧结果"最长 60s。
    this.searchCache = new BoundedMap()
    // 进行中的取数 Promise 也要作废：它们基于写操作之前的数据。
    this.inflight = new Map()
    // 作用域"空集"负缓存同样要清（P2-1 第二步）。
    //
    // 这一步**必须有**：负缓存记的是"指派给我的缺陷/任务为空"。
    // 用户刚把一条缺陷指派给自己时，若不清掉，下一次 refreshMine 会
    // 直接跳过作用域查询、并在空集上回退——但更糟的是，
    // 若快路径曾判定"空集"，这个判断在 TTL 内会一直压着真实的新数据。
    // 任何写操作都可能改变"我的"集合，所以统一在这里清。
    this.scopeEmptySkip = new Map()
    // 关键：把"这一代"的编号往前推，让**已经在跑**的后台刷新结果作废。
    //
    // 竞态现场：mine() 发现快照过期会先回旧数据，同时 startMineRefresh() 起一个
    // 约 10s 的后台全量扫描。若用户这期间把一条需求转派给别人，写操作会清缓存，
    // 但那个更早发起的扫描随后完成、把**转派前**的结果重新写回 mineCache，
    // 于是界面又显示"已经转派出去的需求还挂在我名下"——正是本插件修过的老毛病。
    // 每次失效都自增代次，refreshMine 落地前比对代次，不一致就直接丢弃结果。
    this.mineGeneration = (this.mineGeneration ?? 0) + 1
    // 磁盘缓存写失败不影响主流程（与 setJson 的容错口径一致）。
    try {
      this.store?.deleteJson?.('mineCache')
    } catch {
      /* 忽略 */
    }
  }

  /**
   * 带 token 请求禅道；遇到 401 自动重登重试一次。
   * @param {string} path - 以 / 开头的相对路径（可带 query）。
   * @param {{ method?: string, body?: any }} [options] - 写操作时传方法与请求体。
   * @returns {Promise<any>} 解析后的 JSON。
   */
  async request(path, options) {
    const session = await this.ensureSession()
    // 读还是写，决定「200 空体」怎么解释（见下面 call() 里的说明）。
    const isRead = options?.method === undefined || options.method === 'GET'
    const call = async (token) => {
      /** @type {any} */
      const init = {
        headers: { token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
      if (options?.method && options.method !== 'GET') {
        init.method = options.method
        init.headers['content-type'] = 'application/json'
        if (options.body !== undefined) init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`${this.baseUrl}${path}`, init)
      const body = await response.text()
      let payload
      let empty = false
      if (body === '') {
        // 禅道的 200 空体有两种完全不同的含义，必须区分开：
        //   a) 写操作成功：实测需求保存成功就是 HTTP 200 + 0 字节
        //      （content-type 仍写作 text/html）。这时重登重试毫无意义，
        //      旧代码会把一次「已经写成功」的操作报成「禅道接口返回空响应」，
        //      用户看到报错、实际禅道里已经改完（需求指派就是这个现象）。
        //   b) 读操作时会话刚失效/并发重置：只有这种情况才值得重登重试。
        // 实测写操作的失败路径（对象不存在 / 指派人非法 / 字段校验不过 /
        // 无权限）一律返回带 status:fail 的响应体，绝不会是空体，
        // 所以「写操作 + 空体」可以安全地判定为成功。
        empty = isRead
        payload = {}
      } else {
        try {
          payload = JSON.parse(body)
        } catch {
          throw new Error(
            `禅道接口返回非 JSON（${path}，HTTP ${response.status}）：地址可能不对，` +
              `请填到 api.php/v2 为止，例如 http://host/biz/api.php/v2`,
          )
        }
      }
      return { response, payload, empty }
    }
    let result = await call(session.token)
    // 会话失效或并发重置：丢掉旧会话重登一次再试。
    // 写操作只在 401 时重试：`status:fail` 是业务校验失败（指派人不存在、
    // 字段非法等），重试不会变成功，只会白写一次。
    const retryable = result.response.status === 401 || (isRead && (result.empty || result.payload?.status === 'fail'))
    if (retryable) {
      this.session = undefined
      const fresh = await this.ensureSession()
      result = await call(fresh.token)
    }
    // 读操作的空体（重试后仍空）才算异常；写操作的空体是保存成功的正常响应。
    if (result.empty) {
      throw Object.assign(new Error(`禅道接口返回空响应（${path}）`), { status: 502 })
    }
    if (!result.response.ok || result.payload?.status === 'fail' || result.payload?.status === 'failed') {
      const upstreamStatus = result.response.status
      const forbidden = upstreamStatus === 403 || textOf(result.payload?.error).includes('Access not allowed')
      const detail =
        textOf(result.payload?.error) ||
        textOf(result.payload?.reason) ||
        textOf(result.payload?.message) ||
        `HTTP ${result.response.status}`
      const label = forbidden
        ? `当前禅道账号没有该操作权限（${path}）：${detail}`
        : `禅道接口错误（${path}）：${detail}`
      throw Object.assign(new Error(label), { status: forbidden ? 403 : 502 })
    }
    return result.payload
  }

  /**
   * 取详情对象：禅道登录后紧接的首次详情请求偶发返回无关结构，
   * 这里缺键时重试一次，仍缺才判定不存在。
   * @param {string} path - 详情接口路径。
   * @param {string} key - 期望的对象键（bug | task | story）。
   */
  async detail(path, key) {
    let payload = await this.request(path)
    if (payload?.[key] === undefined || payload?.[key] === null) {
      // 并发请求把会话撞掉时，详情接口会短暂返回无关结构：重登后再取一次。
      await new Promise((resolve) => setTimeout(resolve, 300))
      this.reset()
      payload = await this.request(path)
    }
    if (payload?.[key] === undefined || payload?.[key] === null) {
      throw Object.assign(new Error(`未找到对象（${path}）`), { status: 404 })
    }
    return payload
  }

  /**
   * 分页取全某个集合。
   *
   * 禅道 v2 的 `limit`/`page` 参数会被忽略（永远只回默认的 20 条），必须用
   * `recPerPage` + `pageID`，并且按 `pager.recTotal` 判断是否取完。
   * 这里统一处理，避免各调用点各自漏页。
   *
   * @param {string} path - 不含分页参数的基础路径（可自带 query）。
   * @param {string} key - 装数据的字段名（products/executions/bugs/stories/tasks）。
   * @param {object} [opts] - { size, maxPages }。
   * @returns {Promise<object[]>} 全部条目。
   */
  async paged(path, key, opts = {}) {
    const size = Math.min(1000, Math.max(1, Number(opts.size) || 1000))
    const maxPages = Math.max(1, Number(opts.maxPages) || 50)
    const out = []
    const seen = new Set()
    for (let pageID = 1; pageID <= maxPages; pageID += 1) {
      const joiner = path.includes('?') ? '&' : '?'
      const payload = await this.request(`${path}${joiner}pageID=${pageID}&recPerPage=${size}`)
      const raw = payload?.[key]
      const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : []
      if (list.length === 0) break
      for (const item of list) {
        // 少数接口在翻页越界时会重复吐最后一页，用 id 去重兜底。
        const id = Number(item?.id ?? 0)
        if (id > 0) {
          if (seen.has(id)) continue
          seen.add(id)
        }
        out.push(item)
      }
      const total = Number(payload?.pager?.recTotal ?? 0)
      if (total > 0 && out.length >= total) break
      if (list.length < size && total === 0) break
    }
    return out
  }

  /** 产品列表（5 分钟缓存，面板每次刷新都要用名称补全产品标题）。 */
  async products() {
    const now = Date.now()
    if (this.productsCache !== undefined && now - this.productsCache.at < LIST_TTL_MS) return this.productsCache.value
    // 单飞：并发调用只真正拉一次（否则每个并发请求都翻一遍全部分页）。
    return singleFlight(this.inflight, 'products', async () => {
      // 拿到锁后再查一次缓存：等锁期间可能已经被别人填好了。
      if (this.productsCache !== undefined && Date.now() - this.productsCache.at < LIST_TTL_MS) {
        return this.productsCache.value
      }
      // 默认只回 20 条（本项目共 31 个产品），必须翻页取全。
      const all = await this.paged('/products', 'products')
      const value = all
        .filter((item) => item && item.status !== 'closed')
        .map((item) => ({ id: Number(item.id), name: String(item.name ?? '') }))
        .filter((item) => item.id > 0)
        // 产品按 ID 倒序（最新的排最前）。
        .sort((left, right) => right.id - left.id)
      this.productsCache = { at: Date.now(), value }
      return value
    })
  }

  /** 迭代列表（5 分钟缓存）。 */
  async executions() {
    const now = Date.now()
    if (this.executionsCache !== undefined && now - this.executionsCache.at < LIST_TTL_MS) {
      return /** @type {any} */ (this.executionsCache.value)
    }
    return singleFlight(this.inflight, 'executions', async () => {
      if (this.executionsCache !== undefined && Date.now() - this.executionsCache.at < LIST_TTL_MS) {
        return /** @type {any} */ (this.executionsCache.value)
      }
      // 默认只回 20 条（本项目共 173 个迭代），必须翻页取全。
      const all = await this.paged('/executions?status=all', 'executions')
      const value = all
        .map((item) => ({
          id: Number(item.id),
          name: String(item.name ?? ''),
          project: Number(item.project ?? 0),
          status: String(item.status ?? ''),
          begin: textOf(item.begin),
          end: textOf(item.end),
        }))
        .filter((item) => item.id > 0)
        // 迭代按 ID 倒序（最新的排最前）。
        .sort((left, right) => right.id - left.id)
      this.executionsCache = { at: Date.now(), value }
      return value
    })
  }

  /**
   * 某个产品下「新建缺陷」要用的级联候选：项目 / 执行 / 版本。
   *
   * ⚠️ 这是本项目里**最重要的一处通路选择**，值得说清楚：
   *
   * 我先后试过三条路，前两条都不对：
   *   1. `/products/{id}/projects|executions|builds` → 全部 `Not allowed`
   *   2. 用 `/projects` + `/executions` 全局列表本地拼 → 项目记录**没有 product 字段**，
   *      执行记录的 `product` 又恒为 0（`multiple=1` 表示多产品执行），拼不出来
   *   3. ✅ **禅道「提 Bug」页自己用的下载接口**：
   *      `/bug-create-{productID}-0.json`
   *
   * 第 3 条才是对的：那是**禅道自己**给提单页准备的候选数据，已经按产品过滤过，
   * 一个请求就把 projects / executions / builds 全拿到。
   * 与其在 v2 上拼凑一个近似答案，不如用它自己的数据源。
   *
   * 数据形态（实测产品 63）：
   *   branches   : { "0": "主干", "128": "V1.0.3（Flow）", ... }   5 个
   *   projects   : { "467": "Ultra-Flow V1.0.0产品开发", ... }   7 个
   *   executions : { "1455": "Ultra-Flow V1.0.3版本产品开发项目/…", ... }
   *   builds     : [ { value: 1805, text: "V1.0.3（Flow）/Flow-1.0.3-beta5" }, ... ]
   *   moduleOptionMenu : { "2922": "/工作台/个人工作台", ... }
   *
   * ⚠️ **模块必须按「产品 + 分支」取**，不能只取 branch=0：
   * 实测各分支的模块数完全不同（主干 181 / V1.0.0 19 / V1.0.1 57 / V1.0.2 39 / V1.0.3 72），
   * 而且模块路径带分支前缀（`/V1.0.0（Flow）/工作台`）。
   * 只取主干会让用户在其它分支下看到一堆对不上的模块。
   *
   * 「项目 → 执行」的归属靠**执行显示名的前缀** `项目名/` 判断：
   * 实测 0 个孤儿执行，两个有执行的项目各匹配 3 个。
   * `projectExecutionPairs` 不能用——那是另一套互不重合的 ID 集合（7 个项目里只有 1 个在里面）。
   *
   * @param {number} productID - 产品 ID。
   * @param {number} [branchID] - 分支 ID，默认 0（主干）。模块/版本随它变。
   * @returns {Promise<{branches: object[], projects: object[], executions: object[], builds: object[], modules: object[]}>}
   */
  async createOptions(productID, branchID = 0) {
    const id = Number(productID)
    const branch = Number(branchID) || 0
    const empty = { branches: [], projects: [], executions: [], builds: [], modules: [] }
    if (!Number.isFinite(id) || id <= 0) return empty
    const key = `createOptions::${id}::${branch}`
    const now = Date.now()
    if (this.createOptionsCache.has(key)) {
      const hit = this.createOptionsCache.get(key)
      if (hit !== undefined && now - hit.at < LIST_TTL_MS) return /** @type {any} */ (hit.value)
    }
    return singleFlight(this.inflight, key, async () => {
      const scope = this.scopeClient()
      if (scope === undefined) return empty
      const ready = await scope.ensureSession()
      if (!ready.ok) return empty
      const payload = await scope.fetchJson(`/bug-create-${id}-${branch}.json`)
      const data = payload ?? {}
      // 分支列表在每个分支的响应里都一样，取当前响应的即可（含当前分支名）。
      const branches = Object.entries(data.branches ?? {}).map(([bid, name]) => ({
        id: Number(bid),
        name: String(name ?? '').trim(),
      }))
      const projects = Object.entries(data.projects ?? {}).map(([pid, name]) => ({
        id: Number(pid),
        name: String(name ?? ''),
      }))
      // 执行显示名是 `项目名/执行名`；同时把归属项目算出来，前端就不必再解析字符串。
      const executions = Object.entries(data.executions ?? {}).map(([eid, full]) => {
        const text = String(full ?? '')
        const slash = text.indexOf('/')
        return {
          id: Number(eid),
          name: slash >= 0 ? text.slice(slash + 1) : text,
          fullName: text,
          // 归属项目名（斜杠前那段）；没斜杠就是空。
          projectName: slash >= 0 ? text.slice(0, slash) : '',
        }
      })
      const builds = (Array.isArray(data.builds) ? data.builds : [])
        .map((item) => ({
          // `trunk` 是禅道的哨兵值（主干），不是数字 ID。
          id: String(item.value ?? ''),
          name: String(item.text ?? ''),
        }))
        .filter((item) => item.id !== '')
      /**
       * 模块候选。键是模块 ID，值是带层级前缀的路径（`/工作台/个人工作台`）。
       * `0` 是根节点（显示为 `/`），也就是"不指定模块"——禅道把它当合法值。
       */
      const modules = Object.entries(data.moduleOptionMenu ?? {}).map(([mid, path]) => ({
        id: String(mid),
        path: String(path ?? ''),
      }))
      const value = { branches, projects, executions, builds, modules }
      this.createOptionsCache.set(key, { at: Date.now(), value })
      return value
    })
  }

  /**
   * 项目列表（5 分钟缓存）。
   *
   * 用途：新建缺陷时填「所属项目」。
   *
   * 为什么用全局 `/projects` 而不是 `/products/{id}/projects`：
   * 后者对当前账号返回 `Not allowed`（实测），而前者能正常取到 15 条。
   * 产品级接口无权限时不要假装能用——换一条真有权限的通路。
   */
  async projects() {
    const now = Date.now()
    if (this.projectsCache !== undefined && now - this.projectsCache.at < LIST_TTL_MS) {
      return /** @type {any} */ (this.projectsCache.value)
    }
    return singleFlight(this.inflight, 'projects', async () => {
      if (this.projectsCache !== undefined && Date.now() - this.projectsCache.at < LIST_TTL_MS) {
        return /** @type {any} */ (this.projectsCache.value)
      }
      // `/projects` 默认只回 20 条，必须翻页取全。
      const all = await this.paged('/projects', 'projects')
      const value = all
        .map((item) => ({
          id: Number(item.id),
          name: String(item.name ?? ''),
          status: String(item.status ?? ''),
          parent: Number(item.parent ?? 0),
        }))
        .filter((item) => item.id > 0)
        // 按名称排序：新建表单里用户是按名字找项目的。
        .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
      this.projectsCache = { at: Date.now(), value }
      return value
    })
  }

  /**
   * 某个执行下的版本（build）列表。
   *
   * 用途：「提 Bug」表单里填「影响版本」。
   *
   * ⚠️ 为什么不是 `/products/{id}/builds`：那个接口对当前账号是 `Not allowed`（实测）。
   * 但**执行级**的 `/executions/{id}/builds` 有权限（实测执行 471 返回 6 条）。
   * 一次无权限不要紧，别就此判定整个字段做不了——先找替代通路。
   *
   * 返回的 `displayName` 复刻禅道的显示格式 `branchName/name`：
   * 用户在禅道界面上看到的是 `V1.0.0（Flow）/beta6版本`，
   * 只给 `name`（`beta6版本`）会让他对不上号。
   *
   * @param {number} execution - 执行 ID。
   * @returns {Promise<Array<{id:number, name:string, branchName:string, displayName:string}>>}
   */
  async executionBuilds(execution) {
    const id = Number(execution)
    if (!Number.isFinite(id) || id <= 0) return []
    const key = `builds::${id}`
    const now = Date.now()
    if (this.buildsCache.has(key)) {
      const hit = this.buildsCache.get(key)
      if (hit !== undefined && now - hit.at < LIST_TTL_MS) return /** @type {any} */ (hit.value)
    }
    return singleFlight(this.inflight, key, async () => {
      const payload = await this.request(`/executions/${id}/builds`)
      const raw = payload?.builds
      const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : []
      const value = list
        .map((item) => {
          const name = String(item.name ?? '')
          const branchName = String(item.branchName ?? '')
          return {
            id: Number(item.id),
            name,
            branchName,
            // 禅道的显示格式是 `分支/版本`；没有分支时只显示版本名。
            displayName: branchName !== '' && branchName !== '主干' ? `${branchName}/${name}` : name,
          }
        })
        .filter((item) => item.id > 0)
        .sort((left, right) => right.id - left.id)
      this.buildsCache.set(key, { at: Date.now(), value })
      return value
    })
  }

  /**
   * 账号 → 真实姓名 映射（结果缓存）。
   *
   * `/users` 对普通账号是 403 Not allowed（禅道限制枚举全员），
   * 但 `/my/work` 与 `/my/todo` 都会顺带返回完整的 `users` 映射（实测可达数百人），
   * 一次请求即可，且是当前账号有权看的范围。
   */
  async names() {
    if (this.userNames !== undefined) return this.userNames
    // 单飞：并发调用只拉一次（否则每个并发请求都各查一遍 /my/work）。
    return singleFlight(this.inflight, 'names', async () => {
      if (this.userNames !== undefined) return this.userNames
      const map = new Map()
      const absorb = (users) => {
        if (!users || typeof users !== 'object') return
        for (const [account, value] of Object.entries(users)) {
          const key = String(account ?? '')
          if (key === '') continue
          const realname = typeof value === 'string' ? value : String(value?.realname ?? value?.name ?? '')
          map.set(key, realname || key)
        }
      }
      try {
        absorb((await this.request('/my/work')).users)
        if (map.size === 0) {
          // 退路：个别禅道版本 my/work 不带 users。
          const payload = await this.request('/users')
          for (const user of Array.isArray(payload.users) ? payload.users : []) {
            const account = String(user?.account ?? '')
            if (account !== '') map.set(account, String(user.realname || account))
          }
        }
      } catch {
        // 拿不到用户表不影响主流程，退化成显示账号。
      }
      // ⚠️ 只有真的拿到人时才缓存：空表（例如 /users 403 且 my/work 没带 users）
      // 缓存起来会让后续所有请求都拿不到姓名映射。
      if (map.size > 0) this.userNames = map
      return map
    })
  }

  /**
   * 当前登录账号。
   *
   * 缺陷/需求都按 `assignedTo` / `openedBy` 本地判定归属，必须拿到账号本身
   * （不是姓名）。取不到会话时回落到配置账号，都为空则返回空串——
   * 调用方据此走"无法判定归属"的保守分支。
   */
  async currentAccount() {
    try {
      const session = await this.ensureSession()
      const account = String(session.user?.account ?? '').trim()
      if (account !== '') return account
    } catch {
      // 会话不可用时用配置账号兜底（与 currentAccount() 在 index.js 里的口径一致）。
    }
    return String(this.settings.account ?? '').trim()
  }

  /**
   * 产品下的缺陷列表。
   *
   * ⚠️ 数据范围（重要）：这是**个人**工作台，缺陷只能出现「我创建的」或
   * 「指派给我的」。大团队实例上全部缺陷可达数万条、未关闭也常达数百条，
   * 直接回全量会让面板被与使用者无关的缺陷淹没（用户实测反馈）。
   *
   * 实现要点（结论均由只读探针在真实实例上核对过）：
   *   - `browseType=openedbyme` 在**缺陷**上是可用的服务端视图，且与
   *     `all` 里本地按 `openedBy` 筛选的结果**逐条一致**（0 漏 0 多）；
   *     而 `assignedtome` 在缺陷上实测恒为 0（禅道只对需求实现该视图），
   *     连非法视图名也返回 0，所以**不能**单独依赖它。
   *   - 因此「我创建的」交给服务端视图（省掉下载全库），
   *     「指派给我的」用 `unclosed` + 本地按人筛选补齐（与本实例语义一致：
   *     已关闭缺陷的 `assignedTo` 会被写成 `closed`，不再属于任何人）。
   *   - 两者结果按 id 合并去重，就是最终口径。
   *
   * @param {number|'all'} product - 产品 ID，或 'all' 聚合全部产品。
   * @param {string} browseType - 浏览类型：all / unclosed / assignedtome。
   * @param {number} page - 页码，从 1 开始。
   * @param {number} limit - 每页条数。
   */
  async bugs(product, browseType, page, limit) {
    // 先取账号：判定不了归属就没必要再去打禅道（而且未登录时那些请求本来也会失败）。
    const account = await this.currentAccount()
    if (account === '') {
      // 不装作"这是我的缺陷列表"：明确回一个空集合 + unavailable 标记，
      // 界面据此提示"未登录/拿不到账号"，而不是展示别人的缺陷。
      return {
        bugs: [],
        pager: { recTotal: 0, recPerPage: limit, pageID: page, pageTotal: 1 },
        scope: { account: '', onlyMine: true, unavailable: true },
      }
    }
    // 缺陷列表按「账号 + 产品 + 视图」缓存 60s：一次取数要扫 29 个产品（实测约 4s），
    // 而切换页签、改前端筛选都会重新请求。缓存让这些高频动作变成立即返回。
    // 写操作会通过 invalidateMine 之外的方式失效（见 act/create/remove 调用点）。
    const cacheKey = `${account}::${product}::${browseType}`
    // 顺手清掉已过期的条目：它们只会占着条数上限（BoundedMap 有硬上限）。
    this.bugsCache.prune(BUGS_TTL_MS)
    const pageOf = (list) => {
      const start = (page - 1) * limit
      return {
        bugs: list.slice(start, start + limit),
        pager: {
          recTotal: list.length,
          recPerPage: limit,
          pageID: page,
          pageTotal: Math.max(1, Math.ceil(list.length / limit)),
        },
        scope: { account, onlyMine: true, unavailable: false },
      }
    }
    const cached = this.bugsCache.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < BUGS_TTL_MS) {
      return pageOf(cached.list)
    }
    // 单飞：同一个「账号::产品::视图」的并发请求只扫一次禅道
    //（一次 miss 要扫 29 个产品 × 2 个视图，重复跑代价很高）。
    const list = await singleFlight(this.inflight, `bugs::${cacheKey}`, async () => {
      const hit = this.bugsCache.get(cacheKey)
      if (hit !== undefined && Date.now() - hit.at < BUGS_TTL_MS) return hit.list
      const [names, products] = await Promise.all([this.names(), this.products()])
    const nameOf = (id) => products.find((item) => item.id === Number(id))?.name ?? ''
    // product=all 时把各产品的缺陷聚合起来（禅道没有跨产品的缺陷接口）。
    const targets = product === 'all' ? products.map((item) => item.id) : [Number(product)]

    /**
     * 取某个服务端视图的全量。
     * branch=all 不能省：产品是 branch 类型时，不传 branch 只回主干，
     * 分支上的缺陷会整批漏掉（例如 #90001 在 branch 186，主干列表里查不到）。
     *
     * 用 mapPool 限制并发而不是 Promise.all 一次性打出去：29 个产品 × 2 个视图
     * 同时发就是 58 个请求，实测会被服务端的长尾拖慢（与 refreshMine 的结论一致）。
     */
      const collect = async (view) => {
        const query = new URLSearchParams({ browseType: view, branch: 'all' }).toString()
        const pages = await mapPool(targets, MINE_CONCURRENCY, (id) =>
          this.paged(`/products/${id}/bugs?${query}`, 'bugs', { size: 1000 }).catch(() => []),
        )
        return pages.flatMap((rows) => (Array.isArray(rows) ? rows : []))
      }

      // 「我创建的」+「指派给我的」两条路并行取，再取并集。
      //
      // 「指派给我的」这一路固定用 `unclosed`，**不跟着「全部」去取 all**：
      //   - 禅道关闭缺陷时会把 `assignedTo` 写成字符串 `closed`（实测占已关闭
      //     缺陷的绝大多数），所以绝大多数已关闭缺陷按禅道语义**没有负责人**，
      //     它们靠 `openedbyme`（我创建的）就能带出来；
      //   - 取 all 要下载全库缺陷（大实例实测可达数万条、耗时近百秒），而未关闭量级小得多，
      //     只为兜住少数遗留脏数据（旧版本关闭时没清 assignedTo）不值得，
      //     而且这些遗留条目里绝大多数 openedBy 与 assignedTo 是同一个人，本来就在结果里。
      // 已知取舍：极少数「他人创建、指派给我、已关闭且 assignedTo 未被清空」的遗留缺陷
      // 不会出现在「全部」视图里。这是为可用性做的让步，已在 README 记录。
      const allStatuses = browseType === 'all'
      const [opened, assignedRaw] = await Promise.all([collect('openedbyme'), collect('unclosed')])
      // 「我创建的」要按当前视图滤状态：openedbyme 是**不分状态**的视图
      // （实测大产品的该视图绝大多数条目都是已关闭），所以未关闭视图必须自己
      // 再滤一道 `status !== 'closed'`，否则「未关闭」页签会被历史已关闭缺陷塞满。
      const open = (bug) => allStatuses || String(bug?.status ?? '') !== 'closed'
      const openedByMe = opened.filter((bug) => open(bug) && isOwnedBy(bug.openedBy, account))
      // 指派给我的：unclosed 视图下不存在已关闭条目，本地按人筛即可。
      const assignedToMe = assignedRaw.filter((bug) => isOwnedBy(bug.assignedTo, account))
      // 两条路都可能被多个产品重复返回同一条缺陷，按 id 去重。
      const unique = dedupeById([...openedByMe, ...assignedToMe])

      const normalized = unique
        .map((bug) => normalizeBug({ ...bug, productName: bug.productName || nameOf(bug.product) }, names))
        .sort((left, right) => Number(right.id) - Number(left.id))
      // 归一化后的全量结果进缓存（分页在缓存之上做，换页不必重扫）。
      this.bugsCache.set(cacheKey, { at: Date.now(), list: normalized })
      return normalized
    })
    return pageOf(list)
  }

  /**
   * 缺陷详情。
   * @param {number} id - 缺陷 ID。
   */
  async bug(id) {
    const payload = await this.detail(`/bugs/${id}`, 'bug')
    const names = await this.names()
    const bug = payload.bug
    let productName = String(bug.productName ?? '')
    if (productName === '' && Number(bug.product ?? 0) > 0) {
      const products = await this.products().catch(() => [])
      productName = products.find((item) => item.id === Number(bug.product))?.name ?? ''
    }
    const normalized = normalizeBug({ ...bug, productName }, names, true)
    normalized.actions = normalizeActions(payload.actions, names)
    return normalized
  }

  /**
   * 迭代下的任务。
   * @param {number} execution - 迭代 ID。
   */
  async tasks(execution) {
    // 必须给迭代 ID，否则禅道接口没有可查范围。
    if (!Number.isFinite(Number(execution)) || Number(execution) <= 0) {
      throw Object.assign(new Error('缺少或非法的参数 execution'), { status: 400 })
    }
    const payload = await this.request(`/executions/${Number(execution)}/tasks?limit=200`)
    const [names, executions] = await Promise.all([this.names(), this.executions().catch(() => [])])
    const executionName = executions.find((item) => item.id === Number(execution))?.name ?? ''
    const list = (Array.isArray(payload.tasks) ? payload.tasks : [])
      .filter((task) => task && Number(task.deleted ?? 0) === 0)
      .map((task) => normalizeTask({ ...task, executionName: task.executionName || executionName }, names))
    return { tasks: list }
  }

  /**
   * 产品下的需求。
   * @param {number} product - 产品 ID。
   */
  async stories(product, browseType = 'all') {
    const [names, products] = await Promise.all([this.names(), this.products()])
    const nameOf = (id) => products.find((item) => item.id === Number(id))?.name ?? ''
    // product=all 时聚合全部产品的需求（禅道没有跨产品需求接口）。
    const targets = product === 'all' ? products.map((item) => item.id) : [Number(product)]
    // branch=all：产品是 branch 类型时，不传 branch 只回主干，分支上的需求会漏掉。
    const common = new URLSearchParams({ browseType, branch: 'all' })
    const pages = await Promise.all(
      targets.map((id) =>
        this.paged(`/products/${id}/stories?${common.toString()}`, 'stories', { size: 1000 }).catch(() => []),
      ),
    )
    const list = dedupeById(pages.flatMap((rows) => (Array.isArray(rows) ? rows : [])))
      .filter((story) => story && Number(story.deleted ?? 0) === 0)
      .map((story) => normalizeStory({ ...story, productName: story.productName || nameOf(story.product) }, names))
      .sort((left, right) => Number(right.id) - Number(left.id))
    return { stories: list }
  }

  /**
   * 「我参与的需求」——全生命周期跟踪。
   *
   * ⚠️ 数据范围（重要）：这是**个人**工作台，需求只能出现与我相关的。
   * 大团队实例的全公司需求可达上万条、其中绝大多数已关闭，直接回全量既没用又慢。
   *
   * 口径（用户确认）：
   *   1. **严格按创建人**：`openedBy` 真等于当前账号才算"我创建的"。
   *      （不用服务端 `assignedbyme` 视图——实测它的语义是"我最后编辑的"，
   *      与"我创建的"不符，会误导。）
   *   2. **纳入评审维度**：`reviewer`（待我评审）/ `reviewedBy`（我评审过）都算参与。
   *   3. **全生命周期**：**不按状态过滤**，已关闭的需求也要保留，
   *      否则"跟踪到关闭"无从谈起；"默认只看未关闭"是界面层的展示选择。
   *
   * 三层取数（成本从低到高，逐层兜底）：
   *   - 未关闭池（`browseType=unclosed`，实测与"全量里 status≠closed"逐条一致）→ 字段筛候选
   *   - 已关闭补充（`browseType=closedbyme`，实测精确返回"我关闭的"）→ 避免漏掉历史
   *   - 台账（本地 SQLite，只增不删）→ 记住"我曾参与、但现在字段里已经没有我"的
   *
   * 转派（禅道的"指派"动作）会让 `assignedTo` 变成别人，之后对方编辑又覆盖
   * `lastEditedBy`、第三人关闭再覆盖 `closedBy`——实测**13/13** 转派出去的需求
   * 在所有当前字段里都找不到我。所以这里额外用 `/my/dynamic` 增量捕获
   * "我最近指派过谁"，把结果并进台账。
   *
   * @param {{ force?: boolean }} [options] - force=true 时跳过缓存。
   * @returns {Promise<object>} 归一化需求 + scope 元信息。
   */
  async myStories(options = {}) {
    // 单飞：同一个账号的并发请求只扫一次禅道。
    //
    // 不带这层时，`mine({force:true})` 和需求页签的刷新可能同时发起全量扫描
    //（各自要扫 29 个产品 × 2 个视图），白白翻倍请求量。
    // 用账号做键（不同账号口径不同，不能互相复用）。
    const accountKey = String(this.session?.user?.account ?? this.settings.account ?? '').trim()
    if (options.force !== true) {
      return singleFlight(this.inflight, `stories::${accountKey}`, () => this.myStoriesUncached(options))
    }
    // force（用户显式刷新）：不参与单飞，否则会拿到别人正在跑的旧结果。
    return this.myStoriesUncached(options)
  }

  /**
   * 「我参与的需求」的实际实现（含缓存读写）。
   *
   * 拆出来是为了让 `myStories` 能套单飞而不必改动这 160 行主体。
   * 不要直接调用它——走 `myStories()`。
   */
  async myStoriesUncached(options = {}) {
    const account = await this.currentAccount()
    if (account === '') {
      return {
        stories: [],
        scope: { account: '', onlyMine: true, unavailable: true, degraded: false, warnings: [] },
      }
    }
    // 按账号缓存 60s：一次取数要扫 29 个产品 + 可能的详情校验，而切页签会重复请求。
    const cacheKey = `stories::${account}`
    this.myStoriesCache.prune(STORIES_TTL_MS)
    const cached = this.myStoriesCache.get(cacheKey)
    if (options.force !== true && cached !== undefined && Date.now() - cached.at < STORIES_TTL_MS) {
      return { ...cached.value, cached: true }
    }

    const warnings = []
    // 作用域端点（`assignedBy`）与原有扫描**并行**发起：它是独立的一条通道，
    // 不占用 MINE_CONCURRENCY 的额度，也不会拉长关键路径。
    // 失败/不可用返回 undefined，下面按"没有这层补充"处理。
    const scopePromise = this.scopeAssignedBy('story')
    const [names, products, ledger] = await Promise.all([
      this.names(),
      this.products(),
      // 台账读自 workbench（workbench.db），不是凭据 store。
      Promise.resolve(this.workbench?.listStoryParticipation?.(account) ?? []),
    ])
    const nameOf = (id) => products.find((item) => item.id === Number(id))?.name ?? ''
    const targets = products.map((item) => item.id)

    /**
     * 取某个视图的全量。
     * ⚠️ 这里**不能**再 `catch(() => [])`：那会把"禅道挂了/权限不足"伪装成
     * "你没有需求"。上一轮断网时正是这个写法，让"全量"**悄悄缩水到只剩零头**。
     * 现在失败会记账到 warnings，并置 degraded=true 让界面明确提示数据可能不全。
     */
    const collect = async (view) => {
      const query = new URLSearchParams({ browseType: view, branch: 'all' }).toString()
      const pages = await mapPool(targets, MINE_CONCURRENCY, async (id) => {
        try {
          return await this.paged(`/products/${id}/stories?${query}`, 'stories', { size: 1000 })
        } catch (failure) {
          warnings.push(`需求视图 ${view} 拉取失败（产品 #${id}）：${failure instanceof Error ? failure.message : failure}`)
          return []
        }
      })
      return pages.flatMap((rows) => (Array.isArray(rows) ? rows : []))
    }

    // 未关闭池（快、准）+ 我关闭的（补历史）。
    // ⚠️ **串行**取这两个视图，不要 Promise.all：refreshMine 里三类扫描已经各开
    // 8 路并发，这里若再并行两个视图就会变成 8(bug)+16(story)+8(task)=32 路，
    // 实测会撞上服务端长尾（该服务端单请求 0.4s~8s 波动极大），整体更慢。
    // 串行后总并发仍是 3×8=24，与 MINE_CONCURRENCY 的注释一致。
    const unclosedRaw = await collect('unclosed')
    const closedByMeRaw = await collect('closedbyme')
    const notDeleted = (story) => story && Number(story.deleted ?? 0) === 0
    const pool = dedupeById([...unclosedRaw.filter(notDeleted), ...closedByMeRaw.filter(notDeleted)])

    // 动作历史（`/my/dynamic` 增量）：捞"转派出去、字段已无我"的需求。
    // 只对**未关闭池里字段命中我**的做确认是无意义的（已经确认了），
    // 真正需要动作历史的是"转派出去后字段已无我"的需求，只能靠这个增量捕获。
    const dynamicEntries = await this.captureParticipationFromDynamic(account, warnings).catch(() => [])
    const actionResults = {}
    for (const entry of dynamicEntries) actionResults[entry.id] = { mine: true, assignedByMe: entry.assignedByMe }

    // 服务端作用域（`assignedBy`）：本批次新增的第四层，最权威。
    const scope = await scopePromise
    /**
     * `notices` 与 `warnings` 的区别（很重要，别合并）：
     *   - `warnings`  = **现有扫描**失败 → 数据确实不全 → 置 degraded，界面要明确警告。
     *   - `notices`   = **增强通道**不可用 → 现有数据仍然完整，只是少了这层补充。
     *
     * 合并二者会让"cookie 过期"这种小事把界面染成"数据可能不全"，
     * 反而让用户不再相信那个警告——真实的数据缺失就再也提示不出来了。
     */
    const notices = []
    if (scope === undefined && this.scopeLastError !== '') {
      notices.push(`作用域补充（我转出的）不可用：${this.scopeLastError}`)
    }
    if (scope?.truncated === true) {
      // 取到上限仍有剩余：这一条是**真的可能漏数据**，所以进 warnings（置 degraded）。
      warnings.push(`作用域补充（我转出的）已达单次上限（${scope.rows.length}/${scope.total}），可能有遗漏`)
    }

    const { entries, fromLedger, fromField, fromAction, fromScope } = buildParticipation({
      account,
      stories: pool,
      ledger,
      isOwned: isOwnedBy,
      actionResults,
      scopeRows: scope?.rows,
    })

    // 台账落库（只增不删）。
    try {
      this.workbench?.recordStoryParticipation?.(account, toLedgerEntries(entries))
    } catch (failure) {
      warnings.push(`参与台账写入失败：${failure instanceof Error ? failure.message : failure}`)
    }

    // 先按 id 建索引，避免 O(n²)；台账里可能有当前池里已经不存在的历史需求。
    const byId = new Map(pool.map((story) => [Number(story.id ?? 0), story]))

    // 第三层：台账/动作带出来、但本轮池里没有的需求（典型是"我转派出去后被别人关闭"）——
    // 它们在未关闭池和 closedbyme 里都不存在，只有 id 没有标题。
    // 异步补齐标题与状态，否则界面上会出现一堆没有标题的空行（实测 13 行）。
    // 失败不影响主流程：拿不到就保留占位，并在 warnings 里记账。
    const missing = [...entries.values()].filter((entry) => byId.get(entry.id) === undefined)
    await mapPool(missing, MINE_CONCURRENCY, async (entry) => {
      try {
        const payload = await this.detail(`/stories/${entry.id}`, 'story')
        const raw = payload?.story ?? payload
        if (raw && typeof raw === 'object') {
          // 补进索引，下面统一走同一条归一化路径。
          byId.set(entry.id, { ...raw, _fromDetail: true })
        }
      } catch (failure) {
        warnings.push(`需求 #${entry.id} 详情补全失败：${failure instanceof Error ? failure.message : failure}`)
      }
    })

    // 补齐后统一渲染。
    const list = []
    for (const entry of entries.values()) {
      const raw = byId.get(entry.id)
      if (raw === undefined) {
        // 详情也拿不到：保留最小占位，让用户至少看到"我曾参与 #id"，并标记 stale。
        list.push({
          id: entry.id,
          title: entry.title || '',
          status: entry.status || '',
          statusText: STORY_STATUS_TEXT[entry.status] ?? entry.status ?? '',
          product: 0,
          productName: '',
          assignedTo: '',
          assignedToName: '',
          openedBy: '',
          openedByName: '',
          // 详情都拿不到（只有台账里的 id）：无法判定归属，按"不需我处理"处理，
          // 只在「全部」里露出，避免让用户对着一条空记录以为要去做。
          needsAction: false,
          participation: { reason: entry.reason, dimensions: String(entry.dimensions ?? '').split(',').filter(Boolean), fromLedger: true },
          stale: true,
        })
        continue
      }
      const normalized = normalizeStory({ ...raw, productName: raw.productName || nameOf(raw.product) }, names)
      // 「还需要我处理」在**服务端**算一次，界面与 mine() 共用同一判定，
      // 避免两边各写一套导致"总览说要做、页签说不做"。
      normalized.needsAction = needsMyAction(normalized, account, isOwnedBy)
      normalized.participation = {
        reason: entry.reason,
        dimensions: String(entry.dimensions ?? '').split(',').filter(Boolean),
        fromLedger: entry.fromLedger === true,
        // 这条是由服务端 assignedBy 作用域确认的（最可靠的"我转出过"证据）。
        fromScope: entry.fromScope === true,
      }
      list.push(normalized)
    }
    list.sort((left, right) => Number(right.id) - Number(left.id))

    const value = {
      stories: list,
      scope: {
        account,
        onlyMine: true,
        unavailable: false,
        // degraded：现有扫描有请求失败 → 结果可能不全，界面必须明说，不能装作完整。
        degraded: warnings.length > 0,
        warnings: warnings.slice(0, 5),
        // notices 是"增强通道不可用"，**不影响**数据完整性判断（见上面 warnings/notices 的说明）。
        notices: notices.slice(0, 3),
        counts: {
          total: list.length,
          // open = 还需要我处理的（界面「未关闭」视图的条数）。
          open: list.filter((story) => story.needsAction === true).length,
          // tracking = 我参与过但不需我处理的（转派出去等），只在「全部」里出现。
          tracking: list.filter((story) => story.needsAction !== true).length,
          fromField,
          fromLedger,
          fromAction,
          // 由服务端 assignedBy 作用域带出来的条数（本批次新增）。
          fromScope,
        },
      },
    }
    this.myStoriesCache.set(cacheKey, { at: Date.now(), value })
    return { ...value, cached: false }
  }

  /**
   * 从禅道「我的动态」增量捕获"我最近指派过/参与过"的需求。
   *
   * 为什么需要它：转派（`action=assigned`）之后 `assignedTo` 就不是我了，
   * 后续编辑/关闭还会覆盖 `lastEditedBy` / `closedBy`，于是**任何字段筛选都会跟丢**
   * （实测 13/13 全丢）。而禅道没有批量动作查询接口，只能从"我的动态"拿最近的。
   *
   * ⚠️ 该接口能力很有限（实测）：
   *   - 每次固定回 50 条，`recPerPage` / `pageID` 都被忽略；
   *   - `date=` 一传就返回 0（除 `direction=prev` 跳到很旧的一段，中间拿不到）；
   *   - `recTotal=1000` 是硬编码，不可信。
   * 所以它只能做**增量**（补最近发生的），历史缺口由本地台账长期累积来补。
   * 拿不到不算失败（只是这次没新增），但底层异常要记账。
   *
   * @param {string} account - 当前账号。
   * @param {string[]} warnings - 失败记账。
   * @returns {Promise<Array<{id: number, assignedByMe: boolean}>>} 捕获到的需求。
   */
  async captureParticipationFromDynamic(account, warnings) {
    let payload
    try {
      payload = await this.request('/my/dynamic?type=all&recPerPage=1000&direction=next')
    } catch (failure) {
      warnings.push(`我的动态拉取失败：${failure instanceof Error ? failure.message : failure}`)
      return []
    }
    // dateGroups 是**对象**（{ '2026年11月26日': [actions] }），不是数组。
    const groups = payload?.dateGroups
    if (groups === null || typeof groups !== 'object') return []
    const found = new Map()
    for (const actions of Object.values(groups)) {
      if (!Array.isArray(actions)) continue
      for (const action of actions) {
        // 只关心需求（缺陷/任务有各自的页签与口径）。
        if (String(action?.objectType ?? '') !== 'story') continue
        if (String(action?.actor ?? '').trim() !== account) continue
        const id = Number(action?.objectID ?? 0)
        if (id <= 0) continue
        const previous = found.get(id)
        found.set(id, {
          id,
          assignedByMe: previous?.assignedByMe === true || String(action?.action ?? '') === 'assigned',
        })
      }
    }
    return [...found.values()]
  }

  /**
   * 任务详情。
   * @param {number} id - 任务 ID。
   */
  async task(id) {
    const payload = await this.detail(`/tasks/${id}`, 'task')
    const names = await this.names()
    const task = payload.task ?? payload
    let executionName = String(task.executionName ?? '')
    if (executionName === '' && Number(task.execution ?? 0) > 0) {
      const executions = await this.executions().catch(() => [])
      executionName = executions.find((item) => item.id === Number(task.execution))?.name ?? ''
    }
    const normalized = normalizeTask({ ...task, executionName }, names, true)
    // 子任务：禅道详情接口把 children 返回成 { id: task } 字典，转成按 id 排序的数组。
    normalized.children = Object.values(task.children ?? {})
      .filter((child) => child && typeof child === 'object')
      .map((child) => ({
        id: Number(child.id ?? 0),
        name: String(child.name ?? ''),
        status: String(child.status ?? ''),
        statusText: TASK_STATUS_TEXT[String(child.status ?? '')] ?? String(child.status ?? ''),
        progress: Number(child.progress ?? 0),
        assignedToName:
          String(child.assignedToRealName ?? '') ||
          names.get(String(child.assignedTo ?? '')) ||
          String(child.assignedTo ?? ''),
      }))
      .sort((left, right) => left.id - right.id)
    // 子任务要能跳回父任务，多取一次父任务名字（失败不阻塞详情）。
    if (normalized.parent > 0) {
      try {
        const parentPayload = await this.detail(`/tasks/${normalized.parent}`, 'task')
        const parentTask = parentPayload.task ?? parentPayload
        normalized.parentName = String(parentTask.name ?? '')
      } catch (error) {
        normalized.parentName = ''
      }
    }
    normalized.actions = normalizeActions(payload.actions, names)
    return normalized
  }

  /**
   * 需求详情。
   * @param {number} id - 需求 ID。
   */
  async story(id) {
    const payload = await this.detail(`/stories/${id}`, 'story')
    const names = await this.names()
    const normalized = normalizeStory(payload.story ?? payload, names, true)
    normalized.actions = normalizeActions(payload.actions, names)
    return normalized
  }

  /**
   * 用户列表（指派下拉用，5 分钟缓存）。
   *
   * `/users` 对普通账号是 403，改从 `names()` 取——它由 `/my/work` 的完整 users 映射构建，
   * 所以指派下拉能列出全公司人员，而不是空的。
   */
  async users() {
    const now = Date.now()
    if (this.usersCache !== undefined && now - this.usersCache.at < LIST_TTL_MS) return this.usersCache.value
    return singleFlight(this.inflight, 'users', async () => {
      if (this.usersCache !== undefined && Date.now() - this.usersCache.at < LIST_TTL_MS) return this.usersCache.value
      // names() 自己已单飞，这里不会重复打禅道。
      const names = await this.names()
      const value = [...names.entries()]
        .map(([account, realname]) => ({ account, realname: realname || account }))
        .sort((left, right) => left.account.localeCompare(right.account))
      // 空名单不缓存：否则一次瞬时失败会让"指派给我"长期没有候选人。
      if (value.length > 0) this.usersCache = { at: Date.now(), value }
      return value
    })
  }

  /**
   * 执行一个业务动作（解决/关闭/激活/编辑/删除）。
   * @param {string} kind - bug | task | story。
   * @param {number} id - 对象 ID。
   * @param {string} action - 动作名。
   * @param {Record<string, unknown>} fields - 表单值（只取白名单字段）。
   */
  async act(kind, id, action, fields) {
    // 删除是**不可逆**的高危操作，且禅道是团队共享数据：面板与 Agent 一律不做，
    // 需要删除请到禅道网页操作（那里有权限校验与完整的关联影响提示）。
    // 放在最前面：即使前端有遗漏的入口、或模型直接调工具，也拦得住。
    if (action === 'delete') throw deleteNotAllowed()
    /**
     * 「指派」是**一等动作**，不走 ACTION_SPEC 的通用动作表。
     *
     * 原因：三种对象的指派通道不同（**需求与缺陷都必须走专用 `/assignTo`**
     * 才会真正改处理人并留痕；任务的 `/assignTo` 被拒，仍走通用 edit），
     * 这套差异集中在 `assign()` 里。
     * 若让 assign 混进 ACTION_SPEC，就会被当成普通动作按同一个 collection/suffix 发出，
     * 需求退回"改得动库但不写历史"、缺陷则**连处理人都不会变**（实测静默失效）。
     */
    if (action === 'assign') {
      return this.assign(kind, id, fields?.assignedTo, fields?.comment)
    }
    const spec = ACTION_SPEC[kind]?.[action]
    if (!spec) throw Object.assign(new Error(`不支持的操作：${kind}/${action}`), { status: 400 })
    const body = pickFields(fields, spec.fields, spec.numeric)
    if (kind === 'bug' && action === 'resolve' && !body.resolvedBuild) body.resolvedBuild = 'trunk'
    if (kind === 'task' && action === 'finish' && typeof body.finishedDate === 'string' && body.finishedDate.length <= 10) {
      const now = new Date()
      const pad = (value) => String(value).padStart(2, '0')
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      if (!body.realStarted || String(body.realStarted).slice(0, 10) === body.finishedDate) body.finishedDate = stamp
    }
    /**
     * 「编辑」表单里带「指派给」时，通用 edit 改处理人是**不生效**的：
     *   - 需求：改得动库，但 `story::update()` 的比较集不含 assignedTo → 不留痕；
     *   - 缺陷：通用 `PUT /bugs/{id}` **连库都不改**（实测 200「保存成功」但处理人没变）。
     *
     * 所以两者都先补一次专用 `/assignTo`，再用通用 edit 落其它字段。
     *
     * 顺序不能反：若先 edit，assignedTo 已经是新值了，随后 assignTo 的 old == new，
     * 同值指派会被禅道短路，历史照样是空的。
     * 也必须先读一次现值：只有真的换人才发 assignTo，避免"改个标题却多出一条指派记录"。
     *
     * （任务不在此列：它的 `/assignTo` 被拒，通用 edit 本来就生效。）
     */
    if ((kind === 'story' || kind === 'bug') && action === 'edit') {
      const target = typeof body.assignedTo === 'string' ? body.assignedTo.trim() : ''
      if (target !== '' && target !== 'closed') {
        const collection = kind === 'story' ? 'stories' : 'bugs'
        const key = kind === 'story' ? 'story' : 'bug'
        const current = await this.request(`/${collection}/${id}`)
        const from = String(current?.[key]?.assignedTo ?? '').trim()
        if (from !== target) {
          await this.request(`/${collection}/${id}/assignTo`, { method: 'PUT', body: { assignedTo: target } })
        }
      }
    }
    const payload = await this.request(`/${spec.collection}/${id}${spec.suffix}`, {
      method: spec.method,
      body: spec.method === 'DELETE' ? undefined : body,
    })
    // 写完立刻失效聚合缓存：否则刷新页面仍会命中旧快照，看起来像"改了没生效"。
    this.invalidateMine()
    return { ok: true, kind, id, action, result: payload }
  }

  /**
   * 新建对象。
   * @param {string} kind - bug | task | story。
   * @param {Record<string, unknown>} fields - 表单值。
   */
  async create(kind, fields) {
    const spec = CREATE_SPEC[kind]
    if (!spec) throw Object.assign(new Error(`不支持的新建类型：${kind}`), { status: 400 })
    const body = pickFields(fields, spec.fields, spec.numeric)
    for (const key of spec.required) {
      if (body[key] === undefined || body[key] === '') {
        throw Object.assign(new Error(`缺少必填字段：${key}`), { status: 400 })
      }
    }
    const payload = await this.request(`/${spec.collection}`, { method: 'POST', body })
    // 新建的需求/任务有可能直接指派给自己，同样要让聚合缓存失效。
    this.invalidateMine()
    return { ok: true, kind, result: payload }
  }

  /**
   * 删除对象。
   * @param {string} kind - bug | task | story。
   * @param {number} id - 对象 ID。
   */
  async remove(kind, id) {
    // 面板与 Agent 都不提供删除，见 act() 上方说明。这里保留方法体只为兼容旧调用点，
    // 但一律拒绝——绝不能出现"某个入口还能删"的漏洞。
    throw deleteNotAllowed()
  }

  /**
   * 批量执行同一动作。
   * 逐条串行调用（禅道对并发写不友好），返回成功数与失败明细。
   * @param {string} kind - bug | task | story。
   * @param {number[]} ids - 对象 ID 列表。
   * @param {string} action - 动作名（resolve / close / activate / delete ...）。
   * @param {Record<string, unknown>} fields - 动作字段。
   * @returns {Promise<{kind: string, action: string, total: number, ok: number, failed: Array<{id: number, error: string}>}>} 结果。
   */
  /**
   * 指派（单个对象）。
   *
   * **需求与缺陷都走专用 `/{collection}/{id}/assignTo`**：
   * 通用 `PUT /stories/{id}` 改库不留痕；通用 `PUT /bugs/{id}` 更糟——
   * 返回 200「保存成功」但处理人根本不变（实测）。任务例外，见下方注释。
   * @param {'bug'|'task'|'story'} kind 对象类型
   * @param {number} id 对象 ID
   * @param {string} account 目标账号
   * @param {string} [comment] 指派备注（任务不支持，传了会报错）
   * @returns {Promise<object>} 禅道返回结果
   */
  async assign(kind, id, account, comment) {
    const target = String(account ?? '').trim()
    if (target === '') throw Object.assign(new Error('缺少必填字段：assignedTo'), { status: 400 })
    // 备注与指派**同一个请求**发出：分两次写会产生"指派成功、备注失败"的半成品，
    // 而禅道的指派历史本来就在这一步落定。空串不发，避免写入空备注。
    const note = String(comment ?? '').trim()

    /**
     * ⚠️ 任务**不支持**指派备注，这里显式拒绝而不是静默丢弃。
     *
     * 依据（实测）：抓任务编辑表单 `task-edit-{id}.html?onlybody=yes`，name 集合为
     * `name, desc, ..., assignedTo, syncChildren`——**没有 comment**。
     * 所以备注无处可写，若假装成功就是"界面说有备注、禅道里没有"。
     */
    if (kind === 'task' && note !== '') {
      throw Object.assign(
        new Error('禅道任务的指派不支持备注（实测任务编辑表单没有 comment 字段），请到禅道网页补充备注'),
        { status: 400 },
      )
    }

    /**
     * 需求与缺陷**都必须走专用 `/{collection}/{id}/assignTo`**。
     *
     * ── 需求为什么必须走专用端点 ──
     * `story::update()` 只在 `common::createChanges()` 非空时写 action，
     * 而它的比较字段集不含 `assignedTo` → 通用 edit 换人**不留痕**。
     *
     * ── 缺陷为什么**同样**必须走专用端点（本条是实测纠正，原实现是错的）──
     * 旧实现让缺陷走通用 `PUT /bugs/{id}`，实测**返回 200「保存成功」但
     * assignedTo 完全没变、也没有任何 action**——又一个"静默失效"。
     * 对照实测 `PUT /bugs/{id}/assignTo`：处理人真的变了，且新增一条
     * `assigned`（含备注）。两个缺陷实例（active / resolved）均验证通过。
     */
    if (kind === 'story' || kind === 'bug') {
      const collection = kind === 'story' ? 'stories' : 'bugs'
      const key = kind === 'story' ? 'story' : 'bug'
      const path = `/${collection}/${id}/assignTo`
      /**
       * 同值指派要分对象处理（实测差异）：
       *   - 需求：禅道对 old == new **短路**，不写历史 → 与其发一个静默无效的请求，
       *     不如先读一次现值、直接告诉用户"处理人没变"，避免"点了没反应"。
       *   - 缺陷：`bug::assign()` 即使同值也会写 `assigned` 历史 → 照常发出去。
       */
      if (kind === 'story') {
        const current = await this.request(`/${collection}/${id}`)
        const from = String(current?.[key]?.assignedTo ?? '').trim()
        if (from === target) {
          return {
            ok: true,
            kind,
            id,
            action: 'assign',
            unchanged: true,
            assignedTo: target,
            // 这条提示由界面展示：说明"为什么禅道里没有新记录"。
            note: '处理人没有变化，禅道不会为同值指派生成历史记录（需求侧实测如此）',
          }
        }
      }
      const body = note === '' ? { assignedTo: target } : { assignedTo: target, comment: note }
      const payload = await this.request(path, { method: 'PUT', body })
      this.invalidateMine()
      return { ok: true, kind, id, action: 'assign', result: payload }
    }

    // 任务：`/tasks/{id}/assignTo` 实测被拒（`Execution is not allowed.`），
    // 通用 edit 可用（`PUT /tasks/{id}` 实测 success），因此任务仍走通用 edit。
    if (kind === 'task') {
      return this.act(kind, id, 'edit', { assignedTo: target })
    }

    throw Object.assign(new Error(`不支持指派的对象类型：${kind}`), { status: 400 })
  }

  async batchAct(kind, ids, action, fields) {
    // 批量删除同样拒绝：危险程度比单条删除更高，必须在入口就拦住，
    // 不能依赖"循环里每条都失败"来兜底。
    if (action === 'delete') throw deleteNotAllowed()
    const list = Array.isArray(ids)
      ? ids.map((item) => Number(item)).filter((item) => Number.isFinite(item) && item > 0)
      : []
    if (list.length === 0) throw Object.assign(new Error('没有选中任何对象'), { status: 400 })
    if (list.length > 100) throw Object.assign(new Error('一次最多批量处理 100 条'), { status: 400 })
    // 倒序执行：子任务 id 必然大于父任务，先处理子任务，父任务才能被关闭
    const ordered = [...list].sort((left, right) => right - left)
    const failed = []
    let ok = 0
    for (const id of ordered) {
      try {
        if (action === 'assign') await this.assign(kind, id, (fields ?? {}).assignedTo, (fields ?? {}).comment)
        else await this.act(kind, id, action, fields ?? {})
        ok += 1
      } catch (error) {
        failed.push({ id, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { kind, action, total: list.length, ok, failed }
  }

  /**
   * 全局搜索：缺陷 / 任务 / 需求。
   *
   * ⚠️ 旧实现是「把所有产品的缺陷、所有迭代的任务、所有产品的需求各拉一页，再本地过滤」，
   * 实测**漏得离谱**（这就是"右上角搜索没生效"的根因）：
   *   - `/products/{id}/stories` 忽略 `limit`，永远只回 20 条 → 大产品有数千条需求，只能看到 20 条；
   *   - `/products/{id}/bugs` 用 `recPerPage=500` 只取第 1 页 → 大产品有数千条缺陷，绝大部分被漏掉；
   *   - 任务只扫前若干个迭代（远少于总数），覆盖率极低。
   * 于是搜真实项目关键词几乎必然 0 结果。
   *
   * 现在改为**优先走禅道服务端搜索** `/search/index?words=`（实测能返回全库级 recTotal），
   * 再按类型归一化成与界面一致的形状。
   *
   * 注意两个实测坑：
   *   1. 参数名是 `words`，不是 `keyword`（用 keyword 会静默返回 0 条）；
   *   2. 服务端**按编号搜不可靠**（用某个需求编号搜得 0 条，用一个短数字却能带回上千条无关结果），
   *      所以纯数字关键词额外走一次「按 ID 直接查详情」兜底。
   *
   * ⚠️ 数据范围：搜索命中也会进**个人**工作台，所以缺陷结果同样只保留
   * 「我创建的」或「指派给我的」（`filterMine`），否则搜一个常见词就会把
   * 全公司几十万条缺陷里的无关条目翻出来。对象类型只有缺陷收敛——
   * 需求/任务本来就是禅道按"我的"范围返回的视图。
   *
   * @param {string} keyword 关键词（编号 / 标题 / 处理人）
   * @param {number} limit 每类最多返回条数
   * @returns {Promise<{keyword: string, bugs: object[], tasks: object[], stories: object[]}>}
   */
  async search(keyword, limit = 15) {
    const needle = String(keyword ?? '').trim()
    const size = Math.min(50, Math.max(1, Number(limit) || 15))
    if (needle === '') return { keyword: '', bugs: [], tasks: [], stories: [] }

    const cacheKey = `${needle}::${size}`
    // 这个 Map 的 key 直接是用户敲的关键词，历史上只写不删——先清过期项，
    // 再靠 BoundedMap 的条数上限兜底（见 CACHE_MAX_ENTRIES）。
    this.searchCache.prune(SEARCH_TTL_MS)
    const cached = this.searchCache.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < SEARCH_TTL_MS) return cached.value
    // 单飞：连点搜索/重复关键词并发时只打一次禅道。
    return singleFlight(this.inflight, `search::${cacheKey}`, () => this.searchUncached(needle, size, cacheKey))
  }

  /**
   * 全局搜索的实际实现（含缓存写入）。
   *
   * 拆出来是为了让 `search` 能套单飞而不必改动主体。不要直接调用——走 `search()`。
   */
  async searchUncached(needle, size, cacheKey) {
    const names = await this.names()
    const bugs = []
    const tasks = []
    const stories = []
    const seen = { bug: new Set(), task: new Set(), story: new Set() }
    // 纯数字关键词：用户几乎一定是要找"编号为这个的对象"。
    // 服务端的全文匹配会顺带匹到别的字段（实测搜 "12003" 会带出 bug #17001 这类噪声），
    // 所以数字查询只认 objectID 完全相同的结果。
    const numericOnly = /^\d+$/.test(needle)

    /** 吃下一条服务端搜索结果；只保留我们支持的三种对象。 */
    const absorb = (item) => {
      const kind = String(item?.objectType ?? '')
      const id = Number(item?.objectID ?? 0)
      if (!Number.isFinite(id) || id <= 0) return
      if (numericOnly && id !== Number(needle)) return
      // 标题里带 <span class='text-danger'> 高亮标签，转成纯文本。
      const title = stripHtml(String(item?.title ?? '')).replace(/\s+/g, ' ').trim()
      if (kind === 'bug' || kind === 'task' || kind === 'story') {
        if (seen[kind].has(id)) return
        seen[kind].add(id)
        const row = { id, objectType: kind, title }
        if (kind === 'bug') bugs.push(row)
        else if (kind === 'task') tasks.push(row)
        else stories.push(row)
      }
    }

    // ---------- 1. 服务端搜索 ----------
    try {
      const payload = await this.request(
        `/search/index?words=${encodeURIComponent(needle)}&pageID=1&recPerPage=100`,
      )
      for (const item of Object.values(payload?.results ?? {})) absorb(item)
    } catch {
      // 服务端搜索不可用（老版本禅道 / 权限受限）时静默降级到下面的按 ID 兜底，
      // 不把用户的关键词搜索直接报错。
    }

    // ---------- 2. 纯数字：按 ID 直接查详情 ----------
    // 服务端搜索对编号不可靠（实测 "12001" 搜需求返回 0 条），所以编号必须单独兜底。
    if (numericOnly) {
      const id = Number(needle)
      await Promise.all(
        [
          ['story', `/stories/${id}`],
          ['bug', `/bugs/${id}`],
          ['task', `/tasks/${id}`],
        ].map(async ([kind, path]) => {
          if (seen[kind].has(id)) return
          try {
            const payload = await this.request(path)
            const raw = payload?.[kind]
            if (raw === undefined || raw === null) return
            seen[kind].add(id)
            const title = String(raw.title ?? raw.name ?? '')
            const row = { id, objectType: kind, title }
            if (kind === 'bug') bugs.push(row)
            else if (kind === 'task') tasks.push(row)
            else stories.push(row)
          } catch {
            // 该类型下不存在这个编号（很常见：同一个编号往往只属于一种对象）
          }
        }),
      )
    }

    // ---------- 3. 补齐展示字段 ----------
    // 服务端搜索只回编号 + 标题；列表还要显示处理人，用人员表补一次。
    // 只补将要展示的那几条，避免为一个关键词打几十个详情请求。
    // 缺陷额外用它判定归属：搜索结果进的是个人工作台，无关缺陷必须滤掉。
    const account = await this.currentAccount()
    const decorate = async (rows, kind) => {
      const top = rows.slice(0, size)
      // 先并发补字段、把「是否属于我」记在行上，最后按原顺序过滤：
      // 直接在 Promise 回调里 push 会让结果顺序跟着网络完成顺序漂移。
      await Promise.all(
        top.map(async (row) => {
          try {
            const collection = kind === 'bug' ? 'bugs' : kind === 'story' ? 'stories' : 'tasks'
            const payload = await this.request(`/${collection}/${row.id}`)
            const raw = payload?.[kind] ?? {}
            const assignedTo = String(raw.assignedTo ?? '')
            row.assignedToName = names.get(assignedTo) ?? assignedTo
            row.ownerName = row.assignedToName
            row.pri = raw.pri
            row.status = raw.status
            // 缺陷按「我创建的 ∪ 指派给我的」收敛（与缺陷列表口径一致）。
            row.openedBy = String(raw.openedBy ?? '')
            row.mine = kind !== 'bug' || isOwnedBy(raw.assignedTo, account) || isOwnedBy(raw.openedBy, account)
          } catch {
            row.assignedToName = ''
            row.ownerName = ''
            // 详情取不到就无法判定归属：缺陷一律不显示（宁可少、不可滥），
            // 需求/任务保持原样（它们本来就是服务端"我的"视图的结果）。
            row.mine = kind !== 'bug'
          }
          if (kind === 'task') row.name = row.title
        }),
      )
      return top.filter((row) => row.mine !== false)
    }

    const [bugRows, taskRows, storyRows] = await Promise.all([
      decorate(bugs, 'bug'),
      decorate(tasks, 'task'),
      decorate(stories, 'story'),
    ])

    const value = { keyword: needle, bugs: bugRows, tasks: taskRows, stories: storyRows }
    this.searchCache.set(cacheKey, { at: Date.now(), value })
    return value
  }

  // ---------- 二进制资源（步骤截图 / 附件）----------
  /** 去掉 /api.php/vN 得到网页根地址（如 http://host/biz）。 */
  get webBaseUrl() {
    return String(this.baseUrl || '').replace(/\/api\.php\/v\d+$/, '')
  }

  /**
   * 用 v2 API 取禅道上的文件（步骤截图 / 附件）。
   *
   * v2 的 `/files/{id}/download` 认 token，因此不再需要浏览器会话 Cookie，
   * 也就绕开了「跨站 <img> 不带 Cookie」的老问题（禅道网页的 file-read-*.png 会 302）。
   * @param {string|number} fileId - 禅道文件 ID。
   * @returns {Promise<{ body: Buffer, contentType: string }>} 资源内容与类型。
   */
  async fileBinary(fileId) {
    const id = String(fileId ?? '').trim()
    if (!/^\d+$/.test(id)) {
      throw Object.assign(new Error('缺少或非法的 file 参数'), { status: 400 })
    }
    const session = await this.ensureSession()
    const response = await fetch(`${this.baseUrl}/files/${id}/download`, {
      headers: { token: session.token },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.status === 401 || response.status === 403) {
      throw Object.assign(new Error('禅道登录已失效，请重新在「设置」里保存账号密码'), { status: 401 })
    }
    if (!response.ok) {
      throw Object.assign(new Error(`禅道文件请求失败（#${id}，HTTP ${response.status}）`), { status: 502 })
    }
    // 禅道对下载口返回 application/octet-stream，按请求头的文件名兜底判断类型。
    const disposition = String(response.headers.get('content-disposition') ?? '')
    const named = disposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)/i)?.[1] ?? ''
    const rawType = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const ext = String(decodeURIComponent(named)).split('.').pop()?.toLowerCase() ?? ''
    const contentType = IMAGE_ALLOWED_TYPES.has(rawType) ? rawType : (MIME_BY_EXTENSION[ext] ?? '')
    if (!IMAGE_ALLOWED_TYPES.has(contentType)) {
      throw Object.assign(new Error(`不支持的资源类型：${rawType || ext || '未知'}（#${id}）`), { status: 415 })
    }
    const body = Buffer.from(await response.arrayBuffer())
    if (body.byteLength > IMAGE_MAX_BYTES) {
      throw Object.assign(new Error('图片过大，已跳过代理'), { status: 413 })
    }
    // Content-Type 不完全可信，再用文件头确认一次，避免把 HTML/脚本当图片回吐。
    if (!looksLikeImage(body)) {
      throw Object.assign(new Error(`资源内容不是图片（#${id}）`), { status: 415 })
    }
    return { body, contentType }
  }

  /**
   * 「转为会话」的图片落盘（委托独立函数；保留方法形态便于真实客户端调用）。
   * @param {number} id - 缺陷 ID。
   * @param {string} [dir] - 目标目录（前端所选工作区路径）；空/非法用插件数据目录。
   */
  async exportBugAssets(id, dir) {
    return exportBugAssets(this, id, dir, this.assetsDir)
  }

  /**
   * 「我的待办」聚合结果。
   *
   * 默认走缓存（新鲜直接返回；过期但在 1 小时内先回旧数据再后台刷新），
   * 因为一次权威全量扫描要 25s+。
   *
   * @param {{ force?: boolean }} [options] - force=true 时忽略内存/磁盘缓存，
   *   同步跑一次权威全量扫描（用户点「刷新」、或刚做过写操作时用）。
   */
  async mine(options = {}) {
    if (options.force === true) {
      // 用户显式要求最新数据：清掉快路径快照，直接跑权威扫描。
      this.mineFastCache = undefined
      return this.refreshMine()
    }
    const now = Date.now()
    if (this.mineCache === undefined) this.loadWarmMine()
    if (this.mineCache !== undefined) {
      // 新鲜：直接用。
      if (now - this.mineCache.at < MINE_TTL_MS) {
        return { .../** @type {any} */ (this.mineCache.value), cached: true }
      }
      // 已过期但还没太旧：先把旧数据返回给界面，同时在后台刷新（stale-while-revalidate）。
      // 冷启动要扫 100+ 个迭代（实测约 49s），不能让用户每次刷新都干等。
      if (now - this.mineCache.at < MINE_STALE_MS) {
        this.startMineRefresh()
        return { .../** @type {any} */ (this.mineCache.value), cached: true, stale: true }
      }
    }
    // 没有任何可用缓存（进程刚起且磁盘也无快照，或快照超过 1 小时）：
    // 先用 /my/work 这类服务端"我的"视图快速拼一版顶上，避免首屏干等 49s，
    // 再在后台跑一次逐产品全量扫描做权威校正。
    // 后台校正要 ~25s，这期间若用户反复打开，不能每次都重付快路径的 6~9s。
    const nowFast = Date.now()
    if (this.mineFastCache !== undefined && nowFast - this.mineFastCache.at < MINE_TTL_MS) {
      this.startMineRefresh()
      return { ...this.mineFastCache.value, cached: false, partial: true }
    }
    const fast = await this.fastMine()
    if (fast !== undefined) {
      this.startMineRefresh()
      return fast
    }
    // 快路径也拿不到（接口不可用）：只能退化成同步全量扫描。
    return this.refreshMine()
  }
  /** 若没有正在进行的刷新，就在后台跑一次全量扫描（结果进缓存，供下次读）。 */
  startMineRefresh() {
    if (this.mineRefreshing) return
    this.mineRefreshing = this.refreshMine()
      .catch(() => undefined)
      .finally(() => {
        this.mineRefreshing = undefined
      })
  }

  /**
   * 服务端侧「我的」快速视图：用 `/my/work?mode=<kind>&type=assignedTo` 一次拿到
   * 指派给我的需求 / 任务 / 缺陷，替代逐产品逐迭代的 168 次请求。
   *
   * ⚠️ 实测这条路径**只有需求维度可自证完整**（本账号 20 条，与逐产品扫描逐条一致）；
   * 缺陷与任务维度在当前账号上恰好都是 0 条，无法证明它不会漏数据（该接口对
   * `type=assignedTo` 的缺陷视图实测恒为 0，而 `type=openedBy` 却能正常返回数千条，
   * 说明参数语义在缺陷维度上不可靠）。因此这里的结果**只用于让界面先出数据**，
   * 权威结果一律以后台的全量扫描为准；两者都为空才会返回 undefined 走同步扫描。
   *
   * @returns {Promise<{account: string, bugs: object[], stories: object[], tasks: object[], cached: boolean, partial: boolean} | undefined>}
   */
  async fastMine() {
    try {
      // 与 refreshMine 同一套代次校验：扫描期间若发生写操作，这份快照不能落地。
      const generation = this.mineGeneration ?? 0
      const account = await this.currentAccount()
      const [names, products] = await Promise.all([this.names().catch(() => new Map()), this.products()])
      const nameOfProduct = (id) => products.find((item) => item.id === Number(id))?.name ?? ''

      /** 取一个 mode 的全部页（该接口认 recPerPage + pageID，实测 pageTotal 可用）。 */
      const collect = async (mode, key) => {
        const out = []
        for (let pageID = 1; pageID <= 10; pageID += 1) {
          const payload = await this.request(
            `/my/work?mode=${mode}&type=assignedTo&recPerPage=1000&pageID=${pageID}`,
          )
          const raw = payload?.[key]
          const list = Array.isArray(raw) ? raw : Object.values(raw ?? {})
          if (list.length === 0) break
          out.push(...list)
          const pageTotal = Number(payload?.pager?.pageTotal ?? 1)
          if (!(pageTotal > pageID)) break
        }
        return out
      }

      const [bugs, stories, tasks] = await Promise.all([
        collect('bug', 'bugs'),
        collect('story', 'stories'),
        collect('task', 'tasks'),
      ])

      const value = {
        account,
        // 数据生成时刻：界面据此提示"数据有多旧"，也便于排查"没及时更新"。
        generatedAt: new Date().toISOString(),
        // 只保留确实指派给当前账号且未关闭的，口径与 refreshMine 对齐。
        bugs: dedupeById(
          bugs
            .filter((bug) => isOwnedBy(bug?.assignedTo, account))
            .map((bug) => normalizeBug({ ...bug, productName: bug.productName || nameOfProduct(bug.product) }, names)),
        )
          .filter((bug) => bug.status !== 'closed')
          .sort((a, b) => b.id - a.id),
        stories: dedupeById(
          stories
            .filter((story) => isOwnedBy(story?.assignedTo, account))
            .filter((story) => Number(story?.deleted ?? 0) === 0)
            .map((story) => normalizeStory({ ...story, productName: story.productName || nameOfProduct(story.product) }, names)),
        ).sort((a, b) => b.id - a.id),
        tasks: dedupeById(
          tasks
            .filter((task) => isOwnedBy(task?.assignedTo, account))
            .map((task) => normalizeTask(task, names)),
        )
          .filter((task) => !['done', 'closed', 'cancel'].includes(String(task.status ?? '')))
          .sort((a, b) => b.id - a.id),
      }

      // 三个维度全空 → 很可能只是接口没给数据（而非"我真的没有待办"）：
      // 返回 undefined，让调用方走权威的全量扫描，避免把"空"误报成结果。
      if (value.bugs.length === 0 && value.stories.length === 0 && value.tasks.length === 0) return undefined
      // 快路径期间发生过写操作 → 这份结果已过时，不留在快照里（见 invalidateMine 的说明）。
      if ((this.mineGeneration ?? 0) !== generation) return { ...value, cached: false, partial: true, discarded: true }
      // 记一份内存快照：后台全量扫描跑完前，重复打开不必再走一遍快路径。
      this.mineFastCache = { at: Date.now(), value }
      return { ...value, cached: false, partial: true }
    } catch {
      // 快路径只是优化，失败就退回全量扫描。
      return undefined
    }
  }

  /**
   * 读一个带时间戳与账号归属的磁盘缓存。
   *
   * 统一处理三件事，避免每个调用点各自漏掉：
   *   1. 太旧（超过 ttl）当没有；
   *   2. 账号换了不能复用；
   *   3. 库坏了/格式变了只当缓存未命中，不影响主流程。
   *
   * @param {string} key - settings 表里的键。
   * @param {number} ttl - 可接受的最大陈旧时长（毫秒）。
   * @returns {{ at: number, value: any } | undefined} 命中的缓存。
   */
  readDiskCache(key, ttl) {
    if (this.store?.getJson === undefined) return undefined
    try {
      const saved = this.store.getJson(key)
      if (!saved || typeof saved !== 'object') return undefined
      const at = Number(saved.at ?? 0)
      if (!Number.isFinite(at) || at <= 0) return undefined
      if (Date.now() - at > ttl) return undefined
      const value = saved.value
      if (value === undefined || value === null) return undefined
      // 账号隔离：换账号后不能复用别人的数据。
      // 老快照没有顶层 account 字段（账号信息在 value.account 里），
      // 那种情况交给调用点自己校验，这里只在不为空时强制比对。
      const owner = String(saved.account ?? '')
      if (owner !== '' && owner !== String(this.settings.account ?? '')) return undefined
      return { at, value }
    } catch {
      return undefined
    }
  }

  /** 写一个带时间戳与账号归属的磁盘缓存（写失败不抛，缓存不该影响主流程）。 */
  writeDiskCache(key, value) {
    try {
      return this.store?.setJson?.(key, { at: Date.now(), account: String(this.settings.account ?? ''), value }) ?? false
    } catch {
      return false
    }
  }

  /**
   * 从磁盘捞回上次的「我的待办」结果。
   *
   * 进程重启后内存缓存是空的，而重新扫一遍要 25s+；先把上次的结果顶上去
   * （标记 stale），再由 mine() 触发后台刷新，重启后首屏就能立刻出数据。
   */
  loadWarmMine() {
    if (this.storeWarmTried) return
    this.storeWarmTried = true
    const saved = this.readDiskCache('mineCache', MINE_STALE_MS)
    if (saved === undefined) return
    const value = saved.value
    if (!value || typeof value !== 'object') return
    if (!Array.isArray(value.bugs) || !Array.isArray(value.tasks) || !Array.isArray(value.stories)) return
    // 缓存里的 account 是禅道登录账号（可能比设置里的更准），仍然校验一次。
    if (String(value.account ?? '') !== String(this.settings.account ?? '')) return
    this.mineCache = { at: saved.at, value }
  }

  /** 真正去禅道抓"我的待办"（缺陷 + 需求 + 任务），结果写进缓存。 */
  async refreshMine() {
    // 记下发起时的代次：如果扫描过程中发生过写操作（invalidateMine），
    // 本次结果就是"写之前"的快照，绝不能落地，否则会把转派/解决掉的条目写回列表。
    const generation = this.mineGeneration ?? 0
    const [products, executions, names] = await Promise.all([this.products(), this.executions(), this.names()])
    const account = await this.currentAccount()

    // 性能：禅道没有跨产品的"我的"集合接口，只能逐产品/逐迭代查（共 150+ 次请求）。
    // 关键是**三类扫描并行跑**：实测串行约 45s，三路并行约 10s。
    // 每类内部再用受限并发，避免把两百个请求一次性打过去（那样反而更慢）。
    // ⚠️ 扫描失败**不能**伪装成"你没有待办"。
    //
    // 这里曾经是 `catch { return [] }`：一次禅道抖动/超时/权限不足，就会让本函数产出
    // 一份"空待办"，再被无条件写进内存与磁盘，最长发霉 1 小时。用户看到的是
    // "我的待办是空的"，而不是"取数失败"——这正是 myStories 里已经记录过的同一起事故
    // （见 myStories 的 collect()：断网时"全量"曾悄悄缩水到只剩零头）。
    //
    // 现在统一口径：任何一路失败都记账到 warnings，并置 degraded=true；
    // **只要有一路失败，就不写缓存**（既不入内存也不落盘），让下一次读取重新扫描。
    const warnings = []
    const noteFailure = (label, failure) => {
      const detail = failure instanceof Error ? failure.message : String(failure)
      // 只在首次出现时记全量信息，避免上百个产品失败时把 warnings 撑爆。
      if (warnings.length < 20) warnings.push(`${label}：${detail}`)
    }

    // ---- 先试作用域快路径（P2-1 第二步）----
    //
    // 关键设计：**逐类决定**，不是全有全无。
    // 只有"作用域返回了非空且逐行自证属于我"的那一类才走快路径；
    // 其余（空集 / 失败 / 自证不过）照旧跑现有全量扫描。
    // 这样即使作用域通道整个不可用，行为也与改造前**完全一致**（纯回退）。
    const scopeFast = await this.mineViaScope(account).catch((failure) => {
      noteFailure('作用域快路径异常', failure)
      return { notes: [] }
    })
    const scopeNotes = scopeFast.notes ?? []
    const bugsFromScope = Array.isArray(scopeFast.bugs)
    const tasksFromScope = Array.isArray(scopeFast.tasks)

    const [bugResults, storyResults, taskResults] = await Promise.all([
      // 缺陷：能走快路径就不扫（省掉 30 产品 × 2 视图）。
      bugsFromScope
        ? Promise.resolve([scopeFast.bugs])
        : mapPool(products, MINE_CONCURRENCY, async (product) => {
            try {
              // branch=all 必须带上，否则分支上的缺陷整批漏掉。
              // 注意：缺陷侧的 browseType=assignedtome 在 v2 上返回 0 条（禅道只对需求生效），
              // 所以这里取未关闭集合后按 assignedTo 本地筛选。
              // 口径是"待办"= 指派给我，所以即使 browseType=openedbyme 可用也不在这里用：
              // 我创建但指派给别人的缺陷不该占用我的待办清单（缺陷页签才按并集展示）。
              const list = await this.paged(
                `/products/${product.id}/bugs?browseType=unclosed&branch=all`,
                'bugs',
                { size: 1000 },
              )
              return list
                .filter((bug) => isOwnedBy(bug?.assignedTo, account))
                .map((bug) => normalizeBug({ ...bug, productName: product.name }, names))
                .filter((bug) => bug.status !== 'closed')
            } catch (failure) {
              noteFailure(`缺陷（产品 #${product.id}）扫描失败`, failure)
              return []
            }
          }),

      // 需求：复用「我参与的需求」同一套口径（创建/指派/评审/我转派过 + 本地台账），
      // 避免总览与需求页签各算一套、数字对不上。
      // 总览是"我还要干什么"，所以只取 **needsAction** 的（= 未关闭且处理人是我 / 待我评审）；
      // 我转派出去、已评审完、已关闭的都不该占用总览（它们在需求页签的「全部」里可查）。
      (async () => {
        try {
          // force=true：refreshMine 是**权威**重新扫描，不能读 myStories 的 60s 缓存，
          // 否则"后台刷新"名义上跑了却拿回同一份旧需求，界面上的刷新按钮会形同虚设。
          const result = await this.myStories({ force: true })
          // myStories 自己也会带 warnings/degraded（它内部按视图记过账），一并上浮。
          if (Array.isArray(result?.warnings)) {
            for (const item of result.warnings) {
              if (warnings.length < 20) warnings.push(`需求：${item}`)
            }
          }
          return (result?.stories ?? [])
            .filter((story) => Number(story?.deleted ?? 0) === 0)
            .filter((story) => story.needsAction === true)
        } catch (failure) {
          noteFailure('需求扫描失败', failure)
          return []
        }
      })(),

      // 已关闭迭代不必扫：实测 63 个已关闭迭代里未完成任务只有 7 个，且没有一个是我的。
      // 跳过它们能省掉约三分之一的请求。
      // 任务：能走快路径就不扫（省掉逐迭代请求）。
      tasksFromScope
        ? Promise.resolve([scopeFast.tasks])
        : mapPool(executions.filter((execution) => execution.status !== 'closed'), MINE_CONCURRENCY, async (execution) => {
            try {
              const list = await this.paged(`/executions/${execution.id}/tasks`, 'tasks', { size: MINE_TASK_PAGE })
              return list
                .filter((task) => isOwnedBy(task?.assignedTo, account))
                .map((task) => normalizeTask({ ...task, executionName: execution.name }, names))
            } catch (failure) {
              noteFailure(`任务（迭代 #${execution.id}）扫描失败`, failure)
              return []
            }
          }),
    ])

    const degraded = warnings.length > 0

    const value = {
      account,
      // 数据生成时刻：界面据此提示"数据有多旧"，也便于排查"没及时更新"。
      generatedAt: new Date().toISOString(),
      bugs: dedupeById(bugResults.flat()).sort((a, b) => b.id - a.id),
      stories: dedupeById(storyResults.flat()).sort((a, b) => b.id - a.id),
      // 与禅道"指派给我"的口径对齐：已取消的任务不算待办（禅道仪表盘也不计它）。
      tasks: dedupeById(taskResults.flat())
        .filter((task) => !['done', 'closed', 'cancel'].includes(String(task.status ?? '')))
        .sort((a, b) => b.id - a.id),
      warnings,
      degraded,
      // 作用域快路径的实际使用情况（走没走、为什么没走）。
      // 放进返回值是为了**可诊断**：用户看到"还是慢"，能立刻知道是回退而非失效。
      scopeNotes,
    }
    // 扫描期间发生过写操作：这批数据已经过时，直接返回但不写缓存
    // （调用方拿到的是瞬时结果，下一次读取会重新走扫描）。
    if ((this.mineGeneration ?? 0) !== generation) {
      return { ...value, cached: false, discarded: true }
    }
    // ⚠️ 有失败就**不缓存**：这份结果缺了部分数据，把它当成权威结论缓存起来
    // （内存 60s / 磁盘 1h）正是本插件修过的老毛病。返回给调用方是可以的，
    // 但要让下一次读取重新扫描，直到拿到一份完整结果为止。
    if (degraded) {
      return { ...value, cached: false, degraded: true }
    }
    this.mineCache = { at: Date.now(), value }
    // 权威结果已就位，快路径的临时快照没必要再留着。
    this.mineFastCache = undefined
    // 落盘一份：进程重启后 loadWarmMine 能先顶上，不必再等一次全量扫描。
    this.writeDiskCache('mineCache', value)
    return { ...value, cached: false }
  }
}

/**
 * 有并发上限的 map。
 *
 * 禅道没有"跨迭代/跨产品的我的任务"接口，只能逐个迭代查；无脑 Promise.all 会把
 * 一百多个请求同时打过去（实测反而更慢，容易被禅道限流），串行又太慢。
 * 这里固定开 N 个 worker 消费同一个队列，既不冲垮服务端也能拿满并发。
 * 实测 16 路是甜点（高于 24 明显变慢）。
 *
 * @param {any[]} items - 待处理条目。
 * @param {number} limit - 并发上限。
 * @param {(item: any, index: number) => Promise<any>} fn - 处理函数。
 * @returns {Promise<any[]>} 与输入等长的结果。
 */
async function mapPool(items, limit, fn) {
  const list = Array.isArray(items) ? items : []
  const out = new Array(list.length)
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length || 1))
  let next = 0
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= list.length) return
        out[index] = await fn(list[index], index)
      }
    }),
  )
  return out
}

/**
 * 一个带上限的 Map：超过 `max` 条时按「最久未访问」淘汰。
 *
 * 用于所有按用户输入 / 账号组合做 key 的缓存。普通 Map 只写不删就是内存泄漏
 * （`searchCache` 的 key 是用户敲的每个关键词，`bugsCache` 是 账号×产品×视图 的组合）。
 *
 * get() 会把命中的 key 移到末尾，所以「末尾=最近使用、开头=最久未用」。
 * 依赖 JS Map 的插入有序语义，O(1) 完成淘汰。
 */
class BoundedMap extends Map {
  constructor(max = CACHE_MAX_ENTRIES) {
    super()
    this.max = max
  }

  set(key, value) {
    // 先删再插：保证这个 key 落到末尾（最近使用）。
    if (this.has(key)) this.delete(key)
    super.set(key, value)
    // 超限时从头开始淘汰，直到回到上限内。
    while (this.size > this.max) {
      const oldest = this.keys().next()
      if (oldest.done === true) break
      this.delete(oldest.value)
    }
    return this
  }

  get(key) {
    if (!this.has(key)) return undefined
    const value = super.get(key)
    // 命中即刷新新鲜度。
    this.delete(key)
    super.set(key, value)
    return value
  }

  /** 删掉所有已过期的条目（TTL 到期的清出去，避免它们占着上限）。 */
  prune(ttlMs, now = Date.now()) {
    for (const [key, entry] of this) {
      if (entry === null || typeof entry !== 'object') continue
      const at = Number(entry.at ?? 0)
      if (at > 0 && now - at >= ttlMs) this.delete(key)
    }
  }
}

/**
 * 单飞（single-flight）：同一个 key 的并发调用只跑一次 `fn`。
 *
 * 缓存都是「先查、miss 后 await、完成后才写回」，没有这层保护时，
 * 并发请求同一个 key 会各自打一遍禅道——`/bugs?product=all` 一次要扫
 * 29 个产品 × 2 个视图（约 58 个请求），两个并发就是 116 个。
 *
 * @param {Map<string, Promise<any>>} inflight - 存放进行中 Promise 的表。
 * @param {string} key - 去重键。
 * @param {() => Promise<any>} fn - 真正的取数逻辑。
 */
function singleFlight(inflight, key, fn) {
  const running = inflight.get(key)
  if (running !== undefined) return running
  const promise = Promise.resolve()
    .then(fn)
    .finally(() => {
      // 无论成功失败都要清掉，否则一次失败会让这个 key 永久返回旧 Promise。
      inflight.delete(key)
    })
  inflight.set(key, promise)
  return promise
}

/** 按 id 去重（多产品聚合时同一条需求/缺陷可能被多个产品返回）。 */
function dedupeById(list) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(list) ? list : []) {
    const id = Number(item?.id ?? 0)
    if (id > 0) {
      if (seen.has(id)) continue
      seen.add(id)
    }
    out.push(item)
  }
  return out
}

/**
 * 「不提供删除」的统一错误。
 *
 * 删除在禅道里不可逆（还会级联影响关联的用例/任务/历史），属于高危操作。
 * 本插件彻底不提供该能力：详情按钮、批量操作栏、HTTP 路由、Agent 工具全部拒绝，
 * 需要删除请到禅道网页操作（那里有权限校验与关联影响提示）。
 *
 * 返回 403 而不是 404：这是明确的策略拒绝，不是"对象不存在"，便于排查。
 */
function deleteNotAllowed() {
  return Object.assign(
    new Error('本面板不提供删除：删除不可逆，属于高危操作，请到禅道网页处理。/ Deletion is not available here; do it in ZenTao.'),
    { status: 403 },
  )
}

/**
 * 禅道的人员字段是否包含某个账号。
 *
 * ⚠️ 禅道同一类字段有两种形态，必须都支持，否则会**静默漏判**：
 *   - 字符串：`assignedTo` / `openedBy` / `reviewedBy`（多人时是 `,a,b` 逗号串）；
 *   - **数组**：需求的 `reviewer` 实测是 `["alice","bob"]`。
 * 早期实现只拆逗号串，遇到数组会整体转成 `"alice,bob"` 再按逗号拆——
 * 看着像能用，但元素里若带空格就会失配，且语义上与"数组"不同，容易踩坑。
 * 已关闭缺陷的 `assignedTo` 会被写成字符串 `closed`，自然不会被任何账号命中。
 *
 * @param {unknown} value - 禅道人员字段（字符串 / 逗号串 / 数组）。
 * @param {string} account - 当前登录账号（空串时一律返回 false）。
 * @returns {boolean} 该字段是否指向此账号。
 */
function isOwnedBy(value, account) {
  const who = String(account ?? '').trim()
  if (who === '') return false
  if (Array.isArray(value)) return value.some((part) => String(part ?? '').trim() === who)
  return String(value ?? '')
    .split(',')
    .map((part) => part.trim())
    .includes(who)
}

/**
 * 把禅道缺陷对象收敛成面板用的精简结构。
 * @param {any} bug - 禅道原始缺陷。
 * @param {Map<string, string>} names - 账号 → 姓名。
 * @param {boolean} [withDetail] - 是否带上步骤详情。
 */
function normalizeBug(bug, names, withDetail = false) {
  const assignee = String(bug.assignedTo ?? '')
  const openedBy = String(bug.openedBy ?? '')
  const resolvedBy = String(bug.resolvedBy ?? '')
  const type = String(bug.type ?? '')
  const resolution = String(bug.resolution ?? '')
  const normalized = {
    id: Number(bug.id ?? 0),
    title: String(bug.title ?? ''),
    severity: Number(bug.severity ?? 3),
    severityText: SEVERITY_TEXT[Number(bug.severity ?? 3)] ?? '一般',
    pri: Number(bug.pri ?? 3),
    priText: PRI_TEXT[Number(bug.pri ?? 3)] ?? '中',
    status: String(bug.status ?? ''),
    statusText: BUG_STATUS_TEXT[String(bug.status ?? '')] ?? String(bug.status ?? ''),
    type,
    typeText: BUG_TYPE_TEXT[type] ?? type,
    assignedTo: assignee,
    // 禅道把已关闭缺陷的指派字段写成字符串 "closed"，统一替换成占位符。
    assignedToName: assignee === 'closed' ? '—' : (names.get(assignee) ?? assignee),
    assignedDate: textOf(bug.assignedDate),
    openedBy,
    openedByName: names.get(openedBy) ?? openedBy,
    openedDate: textOf(bug.openedDate),
    product: Number(bug.product ?? 0),
    productName: String(bug.productName ?? ''),
    executionName: String(bug.executionName ?? ''),
    projectName: String(bug.projectName ?? ''),
    moduleTitle: String(bug.moduleTitle ?? ''),
    storyTitle: String(bug.storyTitle ?? ''),
    openedBuild: String(bug.openedBuild ?? ''),
    deadline: textOf(bug.deadline),
    resolvedBy,
    resolvedByName: resolvedBy ? (names.get(resolvedBy) ?? resolvedBy) : '',
    // 「处理人」展示用：已关闭缺陷的 assignedTo 被写成 "closed"，真正的负责人是解决者。
    ownerName:
      String(bug.status ?? '') === 'closed'
        ? resolvedBy
          ? (names.get(resolvedBy) ?? resolvedBy)
          : ''
        : assignee === 'closed'
          ? ''
          : (names.get(assignee) ?? assignee),
    resolvedDate: textOf(bug.resolvedDate),
    resolution,
    resolutionText: RESOLUTION_TEXT[resolution] ?? resolution,
    confirmed: Number(bug.confirmed ?? 0),
    keywords: String(bug.keywords ?? ''),
  }
  if (withDetail) {
    normalized.steps = stripHtml(bug.steps)
    // 步骤里的截图单独返回：它们不在 files 里，只能从 HTML 里抽，再用 v2 文件口取图。
    normalized.stepImages = extractStepImages(bug.steps)
    normalized.os = String(bug.os ?? '')
    normalized.browser = String(bug.browser ?? '')
    normalized.fileCount = Array.isArray(bug.files) ? bug.files.length : 0
  }
  return normalized
}

/**
 * 把禅道任务对象收敛成面板用的精简结构。
 * @param {any} task - 禅道原始任务。
 * @param {Map<string, string>} names - 账号 → 姓名。
 */
function normalizeTask(task, names, withDetail = false) {
  const assignee = String(task.assignedTo ?? '')
  const openedBy = String(task.openedBy ?? '')
  const finishedBy = String(task.finishedBy ?? '')
  const normalized = {
    id: Number(task.id ?? 0),
    name: String(task.name ?? ''),
    status: String(task.status ?? ''),
    statusText: TASK_STATUS_TEXT[String(task.status ?? '')] ?? String(task.status ?? ''),
    pri: Number(task.pri ?? 3),
    priText: PRI_TEXT[Number(task.pri ?? 3)] ?? '中',
    progress: Number(task.progress ?? 0),
    estimate: Number(task.estimate ?? 0),
    consumed: Number(task.consumed ?? 0),
    left: Number(task.left ?? 0),
    deadline: textOf(task.deadline),
    estStarted: textOf(task.estStarted),
    realStarted: textOf(task.realStarted),
    finishedDate: textOf(task.finishedDate),
    assignedTo: assignee,
    assignedToName: String(task.assignedToRealName ?? '') || names.get(assignee) || assignee,
    openedBy,
    openedByName: names.get(openedBy) ?? openedBy,
    openedDate: textOf(task.openedDate),
    execution: Number(task.execution ?? 0),
    executionName: String(task.executionName ?? ''),
    fromBug: Number(task.fromBug ?? 0),
    parent: Number(task.parent ?? 0),
    path: String(task.path ?? ''),
    isParent: Number(task.isParent ?? 0) === 1,
    depth: Math.max(0, String(task.path ?? '').split(',').filter((part) => part !== '').length - 1),
    childCount: Array.isArray(task.children) ? task.children.length : Object.keys(task.children ?? {}).length,
    finishedBy,
    finishedByName: finishedBy ? (names.get(finishedBy) ?? finishedBy) : '',
  }
  if (withDetail) {
    normalized.desc = stripHtml(task.desc)
    normalized.storyID = Number(task.story ?? 0)
    normalized.storyTitle = String(task.storyTitle ?? '')
    normalized.storySpec = stripHtml(task.storySpec)
    normalized.storyVerify = stripHtml(task.storyVerify)
    normalized.closedReason = String(task.closedReason ?? '')
  }
  return normalized
}

/**
 * 把禅道需求对象收敛成面板用的精简结构。
 * @param {any} story - 禅道原始需求。
 * @param {Map<string, string>} names - 账号 → 姓名。
 * @param {boolean} [withDetail] - 是否带上需求描述与验收标准。
 */
function normalizeStory(story, names, withDetail = false) {
  const assignee = String(story.assignedTo ?? '')
  const openedBy = String(story.openedBy ?? '')
  const stage = String(story.stage ?? '')
  const normalized = {
    id: Number(story.id ?? 0),
    title: String(story.title ?? ''),
    status: String(story.status ?? ''),
    statusText: STORY_STATUS_TEXT[String(story.status ?? '')] ?? String(story.status ?? ''),
    stage,
    // 未知阶段不要原样吐英文给界面。
    stageText: STORY_STAGE_TEXT[stage] ?? '',
    pri: Number(story.pri ?? 3),
    priText: PRI_TEXT[Number(story.pri ?? 3)] ?? '中',
    estimate: Number(story.estimate ?? 0),
    assignedTo: assignee,
    // 已关闭需求的指派字段同样会被禅道写成字符串 "closed"。
    assignedToName: assignee === 'closed' ? '—' : (names.get(assignee) ?? assignee),
    openedBy,
    openedByName: names.get(openedBy) ?? openedBy,
    openedDate: textOf(story.openedDate),
    /**
     * 期望交付时间。
     *
     * ⚠️ 禅道需求里这个字段叫 `qwtime`，**不是** `deadline`（需求的 deadline 恒为空）；
     * 早期实现只读 deadline，于是所有需求的期望交付时间都丢了。
     * 列表接口就带 qwtime，无需额外请求详情。
     */
    deadline: textOf(story.qwtime),
    /** 计划上线日期（同属需求的时间字段，一并带出，避免详情页缺项）。 */
    planOnline: textOf(story.zhengshine),
    product: Number(story.product ?? 0),
    productName: String(story.productName ?? ''),
    category: String(story.category ?? ''),
    source: String(story.source ?? ''),
    taskCount: Array.isArray(story.tasks) ? story.tasks.length : 0,
    /**
     * 待评审人。
     *
     * ⚠️ 这个字段是**数组**（实测 `["alice","bob"]`），且必须原样保留：
     * 早期 normalizeStory 只带出 `reviewedBy`（已评审人，逗号串），把 `reviewer` 整个丢了，
     * 于是"待我评审"这个维度在**归一化之后就永远判定不出来**（needsMyAction 看不到它）。
     * 这里保留数组形态，交给 isOwnedBy 处理（它已兼容数组与逗号串）。
     */
    reviewer: Array.isArray(story.reviewer) ? story.reviewer.map((who) => String(who ?? '')) : [],
    /** 已评审人（累积列表，禅道写成 `,a,b` 这种逗号串）。 */
    reviewedBy: String(story.reviewedBy ?? ''),
  }
  if (withDetail) {
    normalized.spec = stripHtml(story.spec)
    normalized.verify = stripHtml(story.verify)
    normalized.closedReason = String(story.closedReason ?? '')
  }
  return normalized
}

/**
 * 当前账号视图（绝不回显密码）。
 * @param {ZentaoClient} client - 禅道客户端。
 */
async function configView(client) {
  const settings = client.store ? client.store.read() : { baseUrl: client.baseUrl, account: client.account, password: client.password, stored: false }
  let user = client.session?.user
  let error = ''
  const hasSecret = Boolean(settings.password)
  if (!user && hasSecret) {
    try {
      user = (await client.ensureSession()).user
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
    }
  }
  return {
    baseUrl: settings.baseUrl,
    account: settings.account,
    hasPassword: Boolean(settings.password),
    mode: 'password',
    stored: Boolean(settings.stored),
    loggedIn: Boolean(user),
    user: user ? { account: String(user.account ?? settings.account), realname: String(user.realname ?? '') } : null,
    error,
  }
}

/**
 * 校验并保存凭据：只支持账号密码，保存前先登录验证一次，失败不落盘。
 * @param {ZentaoClient} client - 禅道客户端。
 * @param {any} input - 请求体（{ baseUrl, account, password }）。
 */

/**
 * 解析并探测禅道 API 根地址：用户可能只填 http://host 或 http://host/biz。
 * 依次探测常见部署路径，能返回 JSON（哪怕 401）即说明 API 在该路径。
 * @param {string} rawBase - 用户填写地址。
 * @returns {Promise<string>} 以 api.php/v2 结尾的地址。
 */
async function detectApiBase(rawBase) {
  const base = String(rawBase ?? '').trim().replace(/\/+$/, '')
  if (base === '') return base
  if (/\/api\.php\/v[12]$/.test(base)) return base
  const candidates = [
    `${base}/api.php/v2`,
    `${base}/biz/api.php/v2`,
    `${base}/zentao/api.php/v2`,
  ]
  for (const candidate of candidates) {
    try {
      const response = await fetch(`${candidate}/users/me`, { signal: AbortSignal.timeout(8000) })
      JSON.parse(await response.text())
      return candidate
    } catch {
      // 换下一个候选
    }
  }
  return `${base}/api.php/v2`
}

async function saveConfig(client, input) {
  const rawBase = String(input?.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!rawBase) {
    throw Object.assign(new Error('禅道地址必填'), { status: 400 })
  }
  const account = String(input?.account ?? '').trim()
  const password = String(input?.password ?? '')

  // 先探测真实 API 根地址：用户常只填 http://host，需要补到 /api.php/v2。
  const baseUrl = await detectApiBase(rawBase)

  if (!account || !password) {
    throw Object.assign(new Error('禅道地址、账号、密码都要填'), { status: 400 })
  }
  // 先用临时客户端试登录，避免把错的密码写进文件。
  const probe = new ZentaoClient({ baseUrl, account, password })
  let session
  try {
    session = await probe.login()
  } catch (failure) {
    throw Object.assign(new Error(failure instanceof Error ? failure.message : String(failure)), { status: 401 })
  }
  client.store?.save({ baseUrl, account, password })
  client.reset()
  client.session = session
  return {
    ok: true,
    baseUrl,
    user: { account: String(session.user?.account ?? account), realname: String(session.user?.realname ?? '') },
  }
}

/** 评审结果码 → 中文（出现在 action.extra 里，形如 `pass|draft`）。 */
const REVIEW_EXTRA_TEXT = {
  pass: '通过',
  draft: '草稿',
  reject: '拒绝',
  revert: '撤销',
  clarify: '待明确',
}

/** 关闭原因码 → 中文（`closed` 动作的 extra，实测形如 `Postponed`）。 */
const CLOSED_REASON_EXTRA_TEXT = {
  done: '已完成',
  subdivided: '已拆分',
  duplicate: '重复',
  postponed: '延期',
  willnotdo: '不做',
  cancel: '已取消',
  bydesign: '设计如此',
}

/** 解决方案码 → 中文（`resolved` 动作的 extra，实测形如 `fixed`）。 */
const RESOLUTION_EXTRA_TEXT = {
  fixed: '已修复',
  notrepro: '无法重现',
  bydesign: '设计如此',
  duplicate: '重复缺陷',
  external: '外部原因',
  postponed: '延期处理',
  willnotfix: '不予解决',
  tostory: '转为需求',
}

/**
 * 按动作码把 `extra` 里的机器值翻成中文。
 *
 * `extra` 的语义随动作而变，同一个字段可能是目标对象名、账号、结果码或原因码，
 * 必须按动作分别解释，否则时间线上就会露出 `Postponed` / `fixed` 这类英文。
 * @param {string} code - 动作码。
 * @param {string} extra - 已去标签、去空白的 extra。
 * @param {Map<string, string>} names - 账号 → 姓名。
 * @returns {string} 展示用文本（认不出时原样返回）。
 */
function actionDetail(code, extra, names) {
  if (extra === '') return ''
  const lookup = (table, value) => table[value.toLowerCase()] ?? value
  if (code === 'assigned') return names.get(extra) ?? extra
  if (code === 'closed' || code === 'closedbychild' || code === 'closedbysystem') return lookup(CLOSED_REASON_EXTRA_TEXT, extra)
  if (code === 'resolved') return lookup(RESOLUTION_EXTRA_TEXT, extra)
  // 其余按评审结果处理（`pass|draft` 多值、`Pass` 单值，均大小写不敏感）。
  return extra
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => lookup(REVIEW_EXTRA_TEXT, part))
    .join('、')
}

/**
 * 归一化一条操作历史（禅道详情接口自带 actions）。
 * @param {Record<string, any>} action - 禅道原始历史项。
 * @param {Map<string, string>} names - 账号 → 姓名。
 */
function normalizeAction(action, names) {
  const actor = String(action.actor ?? '')
  const code = String(action.action ?? '')
  const files = Array.isArray(action.files) ? action.files : []
  /**
   * 目标对象名。
   *
   * `linked2build` / `linked2project` 这类动作光有动作名等于没说——「关联构建」是关联到哪个构建？
   * 禅道把目标放在 `extra` 里，形式有两种：
   *   - HTML 链接：`<a ...>示例版本-1.0.3</a>`（构建/项目/需求）
   *   - 纯值：`zhangsan`（指派人）、`pass|draft`（评审结果）
   * 这里统一 stripHtml + 去掉多余空白；`a|b` 形式的评审结果转成更可读的写法。
   */
  const extra = stripHtml(textOf(action.extra)).replace(/\s+/g, ' ').trim()
  const detail = actionDetail(code, extra, names)
  return {
    id: Number(action.id ?? 0),
    code,
    text: ACTION_TEXT[code] ?? code,
    // 认不出的码留空，让前端知道"没有中文"，而不是把英文码当文案显示。
    known: ACTION_TEXT[code] !== undefined,
    detail,
    actor,
    actorName: names.get(actor) ?? (actor === 'system' ? '系统' : actor),
    date: textOf(action.date),
    comment: stripHtml(action.comment),
    files: files.map((file) => {
      const id = Number(file.id ?? 0)
      const title = String(file.title ?? file.name ?? '')
      const ext = title.split('.').pop()?.toLowerCase() ?? ''
      return {
        id,
        title,
        size: Number(file.size ?? 0),
        // 只有图片能走同源代理（代理只放行位图，别的类型会 415）。
        url: id > 0 && MIME_BY_EXTENSION[ext] ? `${IMAGE_PREFIX}?file=${encodeURIComponent(String(id))}` : '',
      }
    }),
  }
}

/**
 * 归一化操作历史，并把评论里内嵌的截图抽出来。
 * 评论里的图片同样不在 files 字段里，只能从 HTML 里解析，否则时间线会只剩空白。
 * @param {any} actions - 禅道返回的 actions（数组或字典）。
 * @param {Map<string, string>} names - 账号 → 姓名。
 */
function normalizeActions(actions, names) {
  const list = Array.isArray(actions) ? actions : actions && typeof actions === 'object' ? Object.values(actions) : []
  return list
    .filter((action) => action && typeof action === 'object')
    .map((action) => {
      const normalized = normalizeAction(action, names)
      normalized.commentImages = extractStepImages(action.comment)
      return normalized
    })
}

/**
 * 把禅道读写能力注册成模型可见的工具，让会话里能直接查/改禅道。
 * @param {any} ctx - 插件上下文（需要 webServer 之外的 tools 服务）。
 * @param {ZentaoClient} client - 禅道客户端（与面板共用登录态与缓存）。
 * @param {WorkbenchStore} [store] - 测试工作台存储（线下任务 + 风险配置）。
 * @returns {Array<() => void>} 各工具的注销函数。
 */
function registerTools(ctx, client, store) {
  /** 统一的可空字符串取值。 */
  const pick = (args, key) => {
    const value = args?.[key]
    return value === undefined || value === null || value === '' ? '' : String(value)
  }
  /** 按处理人与关键词过滤（禅道列表接口不支持这些条件）。 */
  const filterItems = (items, owner, keyword) => {
    let list = items
    if (owner !== '') {
      const needle = owner.toLowerCase()
      list = list.filter((item) => {
        const name = String(item.ownerName ?? item.assignedToName ?? '')
        if (needle === 'none') return name === '' || name === '—'
        return name.toLowerCase().includes(needle) || String(item.assignedTo ?? '').toLowerCase().includes(needle)
      })
    }
    if (keyword !== '') {
      const needle = keyword.toLowerCase()
      list = list.filter((item) => `${item.title ?? ''} ${item.name ?? ''}`.toLowerCase().includes(needle))
    }
    return list
  }
  /** 给模型看的一句话摘要。 */
  const summarize = (label, items) => {
    const head = items
      .slice(0, 8)
      .map((item) => {
        const state = item.statusText || item.stageText || ''
        return `#${item.id} ${item.title || item.name || ''}${state ? ` [${state}]` : ''}`
      })
      .join('\n')
    return `${label} 共 ${items.length} 条${head ? `\n${head}${items.length > 8 ? '\n…' : ''}` : ''}`
  }
  /** 工具输出统一 schema：至少带一句 summary。 */
  const output = {
    schema: {
      type: 'object',
      properties: { summary: { type: 'string', description: '一句话结果摘要' } },
      additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.summary ?? JSON.stringify(value)) }],
  }
  const badRequest = (message) => Object.assign(new Error(message), { status: 400 })
  const disposers = []
  const register = (definition) => disposers.push(ctx.tools.register(definition))

  /**
   * 写保护闸门：**严禁 Agent 擅自修改禅道上的需求/缺陷**。
   *
   * 默认拒绝，只有用户在面板「设置 → 写保护」里显式打开才放行。
   * 面板上人工点击的写操作走 HTTP 路由，不经过这里（用户点按钮即为明确意图）。
   *
   * @param {string} kind - bug / story / task。
   */
  const assertAgentMayWrite = (kind) => {
    if (kind !== 'bug' && kind !== 'story') return
    const policy = store?.getWritePolicy?.() ?? { allowAgentWriteBug: false, allowAgentWriteStory: false }
    const allowed = kind === 'bug' ? policy.allowAgentWriteBug : policy.allowAgentWriteStory
    if (allowed === true) return
    const label = kind === 'bug' ? '缺陷' : '需求'
    throw badRequest(
      `已阻止：Agent 默认不允许修改禅道${label}（严禁擅自改动禅道上的需求/缺陷）。` +
        `如确需放行，请在面板「设置」里打开「允许 Agent 写${label}」后重试；` +
        `也可以在禅道网页或面板界面上由人工完成这次修改。`,
    )
  }

  register({
    name: 'zentao_list',
    description:
      '禅道列表查询。object 选 products（产品）/ executions（迭代）/ bugs（缺陷）/ tasks（任务）/ stories（需求）。' +
      '查缺陷或需求时 product 传产品 ID 或 all（全部产品）；查任务时 execution 传迭代 ID，不传则返回指派给我的未完成任务。' +
      'status 支持 unclosed/all/active/resolved/closed 或 task 的 wait/doing/done；owner 传姓名片段或 none（未指派）；keyword 匹配标题。' +
      '注意：**缺陷只返回与我相关的**（我创建的或指派给我的），看不到别人的缺陷；按编号查单个缺陷用 zentao_get。',
    parameters: {
      type: 'object',
      properties: {
        object: { type: 'string', enum: ['products', 'executions', 'bugs', 'tasks', 'stories'], description: '要查询的对象类型' },
        product: { type: 'string', description: '产品 ID，或 all 表示全部产品' },
        execution: { type: 'string', description: '迭代（执行）ID，查任务时使用' },
        status: { type: 'string', description: '状态过滤；留空按未关闭处理' },
        owner: { type: 'string', description: '处理人姓名或账号片段；none 表示未指派' },
        keyword: { type: 'string', description: '标题关键词' },
        limit: { type: 'number', description: '最多返回条数，默认 30，上限 200' },
      },
      required: ['object'],
      additionalProperties: false,
    },
    output,
    execute: async (args) => {
      const object = pick(args, 'object')
      const limit = Math.min(200, Math.max(1, Number(args?.limit) || 30))
      const owner = pick(args, 'owner')
      const keyword = pick(args, 'keyword')
      const status = pick(args, 'status')
      if (object === 'products') {
        const items = await client.products()
        return { object, total: items.length, items, summary: summarize('产品', items) }
      }
      if (object === 'executions') {
        const items = await client.executions()
        return { object, total: items.length, items, summary: summarize('迭代', items) }
      }
      if (object === 'bugs') {
        const product = pick(args, 'product') || 'all'
        // 口径已收敛：无论哪个视图都只回「我创建的 ∪ 指派给我的」。
        // assignedtome 保留为兼容别名（历史调用），语义等同于未关闭。
        const serverView = status === 'all' ? 'all' : 'unclosed'
        const payload = await client.bugs(product, serverView, 1, 1000)
        let items = Array.isArray(payload.bugs) ? payload.bugs : []
        if (status !== '' && status !== 'all' && status !== 'unclosed' && status !== 'assignedtome') {
          items = items.filter((item) => item.status === status)
        }
        items = filterItems(items, owner, keyword).slice(0, limit)
        return {
          object,
          total: items.length,
          items,
          scope: payload.scope ?? null,
          summary: summarize('缺陷（仅我创建的或指派给我的）', items),
        }
      }
      if (object === 'tasks') {
        const execution = pick(args, 'execution')
        let items = []
        if (execution !== '') {
          const payload = await client.tasks(Number(execution))
          items = Array.isArray(payload.tasks) ? payload.tasks : []
        } else {
          const payload = await client.mine()
          items = Array.isArray(payload.tasks) ? payload.tasks : []
        }
        if (status !== '' && status !== 'all') items = items.filter((item) => item.status === status)
        items = filterItems(items, owner, keyword).slice(0, limit)
        return { object, total: items.length, items, summary: summarize('任务', items) }
      }
      if (object === 'stories') {
        const product = pick(args, 'product') || 'all'
        const payload = await client.stories(product)
        let items = Array.isArray(payload.stories) ? payload.stories : []
        if (status !== '' && status !== 'all') items = items.filter((item) => item.status === status)
        items = filterItems(items, owner, keyword).slice(0, limit)
        return { object, total: items.length, items, summary: summarize('需求', items) }
      }
      throw badRequest('object 只能是 products/executions/bugs/tasks/stories')
    },
  })

  register({
    name: 'zentao_get',
    description:
      '读取禅道单个对象的完整详情与操作历史（actions：谁在什么时候做了什么、评论、附件）。object 取 bug/task/story，id 传对象编号。改之前先读，确认当前状态。',
    parameters: {
      type: 'object',
      properties: {
        object: { type: 'string', enum: ['bug', 'task', 'story'], description: '对象类型' },
        id: { type: 'number', description: '对象编号，例如 260' },
      },
      required: ['object', 'id'],
      additionalProperties: false,
    },
    output,
    execute: async (args) => {
      const object = pick(args, 'object')
      const id = Number(args?.id)
      if (!Number.isFinite(id) || id <= 0) throw badRequest('id 必须是正整数')
      const item =
        object === 'bug'
          ? await client.bug(id)
          : object === 'task'
            ? await client.task(id)
            : object === 'story'
              ? await client.story(id)
              : undefined
      if (item === undefined) throw badRequest('object 只能是 bug/task/story')
      const actions = Array.isArray(item.actions) ? item.actions : []
      const title = item.title || item.name || ''
      return {
        object,
        id,
        item,
        actions,
        summary: `${object} #${id} ${title} [${item.statusText ?? ''}]，历史 ${actions.length} 条`,
      }
    },
  })

  register({
    name: 'zentao_create',
    description:
      '在禅道新建对象，会产生真实数据。kind=bug 必填 productID 与 title；kind=task 必填 name 与 executionID（可加 assignedTo/estimate/deadline/pri/desc）；kind=story 必填 productID 与 title（可加 pri/estimate/spec/verify/assignedTo）。' +
      '注意：新建**缺陷或需求**默认被写保护拦住（严禁擅自改动禅道），需要用户在面板设置里显式放行。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bug', 'task', 'story'], description: '要新建的对象类型' },
        fields: { type: 'object', additionalProperties: true, description: '字段键值，按 kind 的必填项传' },
      },
      required: ['kind', 'fields'],
      additionalProperties: false,
    },
    output,
    execute: async (args) => {
      const kind = pick(args, 'kind')
      assertAgentMayWrite(kind)
      const fields = args?.fields !== null && typeof args?.fields === 'object' ? args.fields : {}
      const result = await client.create(kind, fields)
      return { kind, result, summary: `已新建 ${kind}：${JSON.stringify(result?.result ?? result)}` }
    },
  })

  register({
    name: 'zentao_act',
    description:
      '对禅道对象执行写操作，会产生真实变更。kind=bug 支持 assign/resolve/close/activate/edit；kind=task 支持 start/finish/close/activate/edit；kind=story 支持 assign/edit/change/close/activate。' +
      '**不支持 delete**：删除不可逆，属于高危操作，请到禅道网页处理。' +
      'assign 必填 assignedTo（目标账号）；缺陷与需求的 assign 可另带 comment（备注，会写进禅道指派历史），任务的 assign 不支持 comment（禅道任务无该字段，带了会被拒绝）。' +
      'fields 里可以带 comment（会写进禅道操作历史）。resolve 必填 resolution（fixed/notrepro/bydesign/duplicate/external/postponed/willnotfix/tostory）；task 的 start 必填 realStarted，finish 必填 currentConsumed/realStarted/finishedDate；story 的 change 必填 reviewer，close 必填 closedReason。' +
      '注意：**缺陷与需求默认被写保护拦住**——严禁擅自修改禅道上的需求或缺陷，需要用户在面板设置里显式放行后才可写。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bug', 'task', 'story'], description: '对象类型' },
        id: { type: 'number', description: '对象编号' },
        action: { type: 'string', description: '动作：resolve/close/activate/edit/start/finish/change（不含 delete）' },
        fields: { type: 'object', additionalProperties: true, description: '动作参数，例如 { comment, resolution }' },
      },
      required: ['kind', 'id', 'action'],
      additionalProperties: false,
    },
    output,
    execute: async (args) => {
      const kind = pick(args, 'kind')
      const action = pick(args, 'action')
      const id = Number(args?.id)
      // 写保护：先拦再解析其余参数，避免"参数不全"的错误掩盖了真正的拒绝理由。
      assertAgentMayWrite(kind)
      if (!Number.isFinite(id) || id <= 0) throw badRequest('id 必须是正整数')
      if (action === '') throw badRequest('action 不能为空')
      const fields = args?.fields !== null && typeof args?.fields === 'object' ? args.fields : {}
      const result = await client.act(kind, id, action, fields)
      return { kind, id, action, result, summary: `已对 ${kind} #${id} 执行 ${action}` }
    },
  })

  if (store !== undefined) {
    // ---------- 测试工作台工具（线下任务 + 风险） ----------
    /** 当前账号姓名（优先真实姓名；未登录为空串即由 store 留空）。 */
    const currentOwner = () => {
      const user = client.session?.user
      return String(user?.realname ?? user?.account ?? '')
    }
    /**
     * 当前登录的禅道账号（不是姓名）。线下任务按它隔离，换账号后只看得到自己的。
     * 取不到会话时回落到配置里的账号；都拿不到就返回空串
     * （store 对空串不做过滤，避免配置缺失时把任务全藏起来）。
     */
    const currentAccount = () => {
      const fromSession = String(client.session?.user?.account ?? '').trim()
      if (fromSession !== '') return fromSession
      return String(client.store?.read?.()?.account ?? '').trim()
    }

    register({
      name: 'workbench_list',
      description:
        '个人工作台总览：合并禅道"指派给我的缺陷/任务"与本地线下任务，按风险等级 + 截止日排序，' +
        '每条带 risk.level（high/medium/low/none）与原因。默认**不含**已完成/已关闭条目（总览是"还要干什么"）；' +
        'source 可限定 zentao/offline；risk 只筛高/中风险；includeDone 控制是否包含已完成。',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['all', 'zentao', 'offline'], description: '来源，默认 all' },
          risk: { type: 'string', enum: ['high', 'medium'], description: '只返回该等级及以上风险' },
          includeDone: { type: 'boolean', description: '是否包含已完成条目，默认 false' },
          limit: { type: 'number', description: '最多返回条数，默认 30，上限 200' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (args) => {
        const source = pick(args, 'source') || 'all'
        const risk = pick(args, 'risk')
        const includeDone = args?.includeDone === true
        const limit = Math.min(200, Math.max(1, Number(args?.limit) || 30))
        const config = store.getRiskConfig()
        let zentao = { bugs: [], tasks: [], stories: [] }
        let zentaoWarning = ''
        if (source === 'all' || source === 'zentao') {
          try {
            zentao = await client.mine()
          } catch (failure) {
            zentaoWarning = `禅道不可用：${failure instanceof Error ? failure.message : String(failure)}`
          }
        }
        let offline = []
        if (source === 'all' || source === 'offline') {
          offline = store.listTasks({ account: currentAccount() })
        }
        const { items } = buildWorkbench({ zentao, offline, zentaoWarning }, { now: new Date(), riskConfig: config })
        let list = items
        if (!includeDone) {
          // 与 /workitems 路由保持一致：用同一套"已完成"判定，避免两处口径漂移。
          list = list.filter((item) => !isDone(item.status))
        }
        if (risk !== '') {
          const threshold = LEVEL_RANK[risk] ?? 0
          list = list.filter((item) => (LEVEL_RANK[item.risk?.level ?? 'none'] ?? 0) >= threshold)
        }
        // ⚠️ 这里曾经用 `summary`（截断前的全量汇总）配 `total: list.length`（截断后），
        // 两者口径不一致：total 跟着 limit 变，而 counts 又是另一套数字。
        // 现在统一走 paginateWithCounts：total=命中全量、shown=本次返回、counts 对全量汇总。
        const page = paginateWithCounts(list, limit)
        // ⚠️ output.schema 把 summary 约束为 string（见上方 output 定义）。
        // 这里原先塞的是 computeSummary 的**对象**，导致工具输出校验直接失败
        // （"value.summary" must be a string），整个 workbench_list 不可用。
        // 修复：summary 放人类可读的一句话；结构化计数改由 counts 承载。
        const truncNote = page.truncated ? `，已显示前 ${page.shown} 条` : ''
        const summaryText = `总览 ${page.total} 条，高风险 ${page.counts.high}，逾期 ${page.counts.overdue}${truncNote}`
        return {
          total: page.total,
          shown: page.shown,
          truncated: page.truncated,
          summary: summaryText,
          summaryText,
          counts: page.counts,
          items: page.list,
          warnings: zentaoWarning ? [zentaoWarning] : [],
        }
      },
    })

    register({
      name: 'offline_task',
      description:
        '维护本地线下任务（只写本机 SQLite，不回写禅道）。action=create 必填 title；action=update 传 id 与 fields（部分字段）；' +
        'action=status 改状态（todo/doing/blocked/done）；action=delete 删任务。owner 缺省用当前账号姓名。' +
        '字段：title/description/status/progress/priority(P0-P3)/owner/due(YYYY-MM-DD)/startedAt(YYYY-MM-DD，实际开始)/estimateHours/consumedHours/tags/links。' +
        'startedAt 留空时，任务首次转入 doing/blocked 会自动补为当天；可显式传值纠正。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'update', 'status', 'delete'], description: '操作' },
          id: { type: 'string', description: '任务 id（update/status/delete 必填）' },
          fields: { type: 'object', additionalProperties: true, description: 'create/update 的字段' },
          status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'done'], description: 'action=status 时的目标状态' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output,
      execute: async (args) => {
        const action = pick(args, 'action')
        if (action === 'create') {
          const fields = args?.fields !== null && typeof args?.fields === 'object' ? args.fields : {}
          const task = store.createTask(fields, { defaultOwner: currentOwner(), account: currentAccount() })
          return { ok: true, task, summary: `已创建线下任务「${task.title}」#${task.id}` }
        }
        if (action === 'status') {
          const id = pick(args, 'id')
          const status = pick(args, 'status')
          if (id === '' || status === '') throw badRequest('action=status 需要 id 与 status')
          const task = store.updateTask(id, { status }, { account: currentAccount() })
          return { ok: true, task, summary: `任务 #${id} 状态已改为 ${status}` }
        }
        if (action === 'update') {
          const id = pick(args, 'id')
          const fields = args?.fields !== null && typeof args?.fields === 'object' ? args.fields : {}
          if (id === '') throw badRequest('action=update 需要 id')
          const task = store.updateTask(id, fields, { defaultOwner: currentOwner(), account: currentAccount() })
          return { ok: true, task, summary: `已更新任务 #${id}「${task.title}」` }
        }
        if (action === 'delete') {
          const id = pick(args, 'id')
          if (id === '') throw badRequest('action=delete 需要 id')
          store.deleteTask(id, { account: currentAccount() })
          return { ok: true, summary: `已删除任务 #${id}` }
        }
        throw badRequest('action 只能是 create/update/status/delete')
      },
    })

    register({
      name: 'workbench_risks',
      description:
        '列出个人工作台当前的中/高风险条目（含逾期、临近到期、久未解决、停滞、阻塞、进度滞后），用于"今天先干什么"决策。' +
        'level 传 high/medium 过滤；不带则默认只看中高风险并按风险降序。' +
        '返回 total（命中全量，不随 limit 缩小）、shown、truncated 与 counts（各规则分类计数）。',
      parameters: {
        type: 'object',
        properties: {
          level: { type: 'string', enum: ['high', 'medium'], description: '最低风险等级' },
          limit: { type: 'number', description: '最多返回条数，默认 20' },
        },
        additionalProperties: false,
      },
      output,
      execute: async (args) => {
        const level = pick(args, 'level')
        const limit = Math.min(50, Math.max(1, Number(args?.limit) || 20))
        const config = store.getRiskConfig()
        let zentao = { bugs: [], tasks: [], stories: [] }
        let zentaoWarning = ''
        try {
          zentao = await client.mine()
        } catch (failure) {
          zentaoWarning = `禅道不可用：${failure instanceof Error ? failure.message : String(failure)}`
        }
        const { items } = buildWorkbench(
          { zentao, offline: store.listTasks({ account: currentAccount() }), zentaoWarning },
          { now: new Date(), riskConfig: config },
        )
        // ⚠️ 不传 level 时，`LEVEL_RANK['']` 是 undefined、`?? 0` 得到 0，
        // 于是 rank>=0 恒真——low/none 也被当成"中高风险"返回，
        // 与工具说明「不带则全部中高风险」相矛盾。默认应为 medium。
        const threshold = level === '' ? LEVEL_RANK.medium : (LEVEL_RANK[level] ?? LEVEL_RANK.medium)
        const matched = items.filter((item) => (LEVEL_RANK[item.risk?.level ?? 'none'] ?? 0) >= threshold)
        // ⚠️ 这里曾经是 `.slice(0, limit)` 之后拿 `risky.length` 当 total，
        // 于是 limit 一设小、total 就跟着变小：超出部分被静默丢弃，
        // 而返回值却让你以为"就只有这么多"。现在 total 恒为命中全量。
        const page = paginateWithCounts(matched, limit)
        const risky = page.list.map((item) => ({
          key: item.key,
          title: item.title,
          level: item.risk.level,
          // 这里显式列出字段（而不是整个 risk 透传）是为了固定接口面。
          // `labelKey` 由 `assessRisk` 在构造 reason 时就算好了（见 lib/risk.mjs），
          // 直接取用即可 —— 不要在这里再调一次 ruleKey，那会出现两处口径。
          reasons: item.risk.reasons.map((reason) => ({
            code: reason.code,
            labelKey: reason.labelKey,
            text: reason.text,
            suggestion: reason.suggestion,
          })),
          due: item.due,
          owner: item.owner,
        }))
        // 分类明细说明：从计数里挑出非零项，让人一眼看出"高在哪类风险上"。
        const breakdown = [
          ['逾期', page.counts.overdue],
          ['临近到期', page.counts.dueSoon],
          ['阻塞', page.counts.blocked],
          ['进度滞后', page.counts.progressLag],
          ['节奏滞后', page.counts.paceLag],
          ['久未解决', page.counts.aging],
          ['停滞', page.counts.stalled],
          ['周期过长', page.counts.longRunning],
        ]
          .filter(([, n]) => n > 0)
          .map(([label, n]) => `${label} ${n}`)
          .join('，')
        const truncNote = page.truncated ? `，已显示前 ${page.shown} 条` : ''
        const summaryText = `中高风险 ${page.total} 条（高 ${page.counts.high}，中 ${page.counts.medium}）${breakdown ? `：${breakdown}` : ''}${truncNote}`
        return {
          total: page.total,
          shown: page.shown,
          truncated: page.truncated,
          counts: page.counts,
          risky,
          warnings: zentaoWarning ? [zentaoWarning] : [],
          summary: summaryText,
        }
      },
    })
  }

  return disposers
}

/**
 * 列出 DSH 的工作区，供「转为会话」选择目录。
 * 只读 registry 的内存投影；按默认环境的主目录探测存在性，缺失的标 missing 让前端置灰。
 *
 * ⚠️ `id` 与 `workspaceId` 是**两个不同字段**，必须都返回：
 *   - `id`          registry 记录 id，用于我自己的 /workspaces/{id} 之类
 *   - `workspaceId` DSH 客户端服务 `uiWorkspace.startSession()` / `connectWorkspace()`
 *                   匹配工作区时用的字段（`items.find(item => item.workspaceId === x)`）
 *
 * 只返回 id 会造成一个很难看的失败：前端把 id 传给 startSession，
 * find 匹配不到 → 抛 `unknown workspace <id>` → 被 catch 吞掉 →
 * 界面只显示「当前环境无法新建会话，已把上下文复制到剪贴板」。
 * 症状像是"环境不支持"，实际只是传错了字段。
 *
 * DSH 0.4.0（workspace 存储域 v3）起实体不再有 `path` / `status()`：
 * 工作区改为拥有一个环境（一组目录资源），主目录 =
 * `registry.environments.mainDirectory(workspace.defaultEnvironmentId)`
 * （即环境资源列表的第一项）。宿主侧 /workspaces 只读不写，
 * 列表里逐个工作区探测其主目录即可（与 0.3 的 status() 等价）。
 */
/** 读一个工作区默认环境的主目录；取不到（旧宿主/未知环境）返回 ''。 */
function workspaceMainDirectory(registry, workspace) {
  try {
    const id = workspace?.defaultEnvironmentId
    if (id === undefined || id === null || id === '') return ''
    const main = registry?.environments?.mainDirectory?.(id)
    return typeof main === 'string' ? main : ''
  } catch {
    // EnvironmentUnknownError 等都按"没有主目录"处理。
    return ''
  }
}
async function listWorkspaces(ctx) {
  const registry = ctx?.workspaceRegistry
  if (registry === undefined) return []
  const items = registry.list()
  const workspaces = []
  for (const workspace of items) {
    const mainDirectory = workspaceMainDirectory(registry, workspace)
    let missing = false
    if (mainDirectory !== '') {
      try {
        const { access } = await import('node:fs/promises')
        await access(mainDirectory)
      } catch {
        // 目录不存在/不可访问 → 前端置灰。
        missing = true
      }
    }
    // 探测失败不等于目录缺失：主目录读不出时按可用处理（missing=false）。
    workspaces.push({
      id: String(workspace.id),
      // DSH 客户端服务按这个字段匹配工作区；取不到时回落到 id（老版本可能没有）。
      workspaceId: String(workspace.workspaceId ?? workspace.id),
      title: String(workspace.title ?? ''),
      path: mainDirectory,
      missing,
    })
  }
  return workspaces
}

/**
 * 构建本插件注册到 webServer 的路由表。
 * @param {ZentaoClient} client - 禅道客户端。
 * @param {any} ctx - Cordis 上下文（工作区、连接信任检查）。
 * @param {WorkbenchStore} [store] - 测试工作台存储（线下任务 + 风险配置）。
 * @returns {Array<{ kind: 'exact', path: string, handler: (req: any, res: any) => Promise<void> }>} 路由。
 */
function buildRoutes(client, ctx, store) {
  /**
   * 当前登录的禅道账号（不是姓名）。线下任务按它隔离，换账号后只看得到自己的。
   * 取不到会话时回落到配置里的账号；都拿不到返回空串（store 对空串不过滤）。
   */
  const currentAccount = () => {
    const fromSession = String(client.session?.user?.account ?? '').trim()
    if (fromSession !== '') return fromSession
    return String(client.store?.read?.()?.account ?? '').trim()
  }
  /**
   * 统一包装：DSH 连接信任检查 + 回环校验 + 异常转 JSON 错误。
   * @param {(url: URL) => Promise<unknown>} run - 业务处理。
   */
  const handler = (run) => async (req, res) => {
    // DSH 自带的信任检查：Host/Origin 白名单 + 浏览器会话认证。
    // 只判断来源是不是本机不够——任意网页的请求也来自本机，会绕过 isLoopback。
    const refused = ctx?.connection?.requestRejection?.({ headers: req.headers })
    if (refused !== undefined) {
      writeJson(res, refused, { error: refused === 401 ? 'unauthorized' : 'forbidden' })
      return
    }
    if (!isLoopback(req)) {
      writeJson(res, 403, { error: 'forbidden: loopback-only' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      const result = await run(url, req)
      // 少数路由（图片代理）要自己写响应体，返回 { body, contentType } 时按二进制回吐。
      if (result && Buffer.isBuffer(result.body)) {
        res.writeHead(200, {
          'content-type': result.contentType ?? 'application/octet-stream',
          'content-length': result.body.byteLength,
          'cache-control': 'private, max-age=300',
          'content-security-policy': "sandbox; default-src 'none'",
          'x-content-type-options': 'nosniff',
        })
        res.end(result.body)
        return
      }
      writeJson(res, 200, result)
    } catch (error) {
      /*
       * `store` 为 null 时，任何 `store.xxx()` 都会抛
       * `Cannot read properties of null (reading 'xxx')` —— 信息量为零，
       * 既看不出是"工作台存储没打开"还是代码 bug，也不知道该怎么办。
       *
       * 这个 null 是有来由的：`apply()` 里 `new WorkbenchStore(...).open()` 失败时
       * 只 console.warn 后继续（设计上"打开失败只影响工作台"），于是 store 恒为 null。
       * 最常见的两个原因：
       *   - 数据库 schema 比插件代码新（装了旧版插件、库已被新版升级过）
       *   - 数据目录不可写 / 文件被占用
       *
       * 这里把它换成一条能指向原因的报错。排查一次这种事要翻日志才找得到，
       * 让错误信息自己说清楚，比留一行 TypeError 值得多。
       */
      const isNullStore = error instanceof TypeError && /Cannot read properties of null/.test(String(error.message))
      if (isNullStore && store === null) {
        writeJson(res, 503, {
          error:
            '个人工作台的本地存储未能打开，线下任务与风险配置暂不可用。' +
            '常见原因：插件版本与本地数据库不一致（数据库 schema 比插件新），或数据目录不可写。' +
            '请查看 DSH 日志里的「SQLite 初始化失败」一行以确认具体原因。',
        })
        return
      }
      // 业务错误可以自带 status（如 401 未登录、400 参数不全），默认按网关错误处理。
      const status = Number(error?.status) || 502
      writeJson(res, status, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** 读取必填数字型 query 参数。 */
  const numberParam = (url, name) => {
    const raw = url.searchParams.get(name)
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) throw new Error(`缺少或非法的参数 ${name}`)
    return value
  }

  /** 读取可选数字型 query 参数：缺失/非法时返回 undefined，由业务层决定是否必需。 */
  const optionalNumberParam = (url, name) => {
    const raw = url.searchParams.get(name)
    if (raw === null || String(raw).trim() === '') return undefined
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : undefined
  }

  return [
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/bootstrap`,
      handler: handler(async () => {
        const [session, products, executions, users, projects] = await Promise.all([
          client.ensureSession(),
          client.products(),
          client.executions(),
          client.users().catch(() => []),
          // 项目列表用于新建缺陷时选「所属项目」。
          // 取不到就退回空数组：少一个下拉项不该让整个面板打不开。
          client.projects().catch(() => []),
        ])
        return {
          user: {
            account: String(session.user?.account ?? ''),
            realname: String(session.user?.realname ?? session.user?.account ?? ''),
          },
          products,
          executions,
          users,
          projects,
        }
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/bugs`,
      handler: handler(async (url) => {
        // product 允许 'all'：聚合全部产品的缺陷（禅道没有跨产品缺陷接口）。
        const rawProduct = url.searchParams.get('product') ?? ''
        const product = rawProduct === 'all' ? 'all' : numberParam(url, 'product')
        const status = url.searchParams.get('status') ?? 'unclosed'
        const allowed = new Set(['all', 'unclosed', 'assignedtome'])
        const browseType = allowed.has(status) ? status : 'unclosed'
        const page = Number(url.searchParams.get('page') ?? '1') || 1
        // 允许前端一次取全量（禅道 recPerPage 上限 1000）。
        const limit = Math.min(Number(url.searchParams.get('limit') ?? '30') || 30, 1000)
        return client.bugs(product, browseType, page, limit)
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/bug`,
      handler: handler(async (url) => ({ bug: await client.bug(numberParam(url, 'id')) })),
    },
    {
      kind: 'exact',
      path: `${IMAGE_PREFIX}`,
      handler: handler(async (url, req) => {
        if ((req?.method ?? 'GET').toUpperCase() !== 'GET') {
          throw Object.assign(new Error('method not allowed'), { status: 405 })
        }
        // 只接受纯数字文件 ID：真正的地址由 Host 侧用 token 拼，避免这个口变成任意 URL 读取器。
        const resource = await client.fileBinary(toFileId(url.searchParams.get('file')))
        return resource
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/bug-assets`,
      handler: handler(async (url, req) => {
        if ((req?.method ?? 'GET').toUpperCase() !== 'POST') {
          throw Object.assign(new Error('method not allowed'), { status: 405 })
        }
        // 不用 numberParam：它抛裸 Error（无 status），会被统一转成 502；
        // 参数错误应如实回 400，让前端看到「参数没传对」而不是「禅道挂了」。
        const id = Number(url.searchParams.get('id'))
        if (!Number.isFinite(id) || id <= 0) {
          throw Object.assign(new Error('缺少或非法的参数 id'), { status: 400 })
        }
        const body = await readJsonBody(req)
        const dir = String(body?.dir ?? '').trim()
        const result = await exportBugAssets(client, id, dir, client.assetsDir)
        return { assets: result }
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/drives`,
      handler: handler(async () => ({ drives: await listDrives() })),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/task`,
      handler: handler(async (url) => ({ task: await client.task(numberParam(url, 'id')) })),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/story`,
      handler: handler(async (url) => ({ story: await client.story(numberParam(url, 'id')) })),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/mine`,
      // refresh=1：用户显式要求最新数据，跳过缓存同步跑一次权威扫描（约 25s）。
      handler: handler(async (url) => client.mine({ force: url.searchParams.get('refresh') === '1' })),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/tasks`,
      // execution 可选：Cookie（SSO）模式没有迭代概念，走"我的任务"；其余模式由 client.tasks 校验。
      handler: handler(async (url) => client.tasks(optionalNumberParam(url, 'execution'))),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/stories`,
      handler: handler(async (url) => {
        // 口径已收敛：只回「我参与的需求」（创建/指派/评审/我转派过），且**含已关闭**
        // （全生命周期跟踪）。产品与状态过滤交给前端做，避免为每种组合重扫禅道。
        const force = url.searchParams.get('refresh') === '1'
        return client.myStories({ force })
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/search`,
      handler: handler(async (url) =>
        client.search(url.searchParams.get('keyword') ?? '', url.searchParams.get('limit') ?? 15),
      ),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/workspaces`,
      handler: handler(async (_url, req) => {
        if ((req.method ?? 'GET') === 'GET') return { workspaces: await listWorkspaces(ctx) }
        if (req.method !== 'POST') throw Object.assign(new Error('只支持 GET 和 POST'), { status: 405 })
        const registry = ctx?.workspaceRegistry
        if (registry === undefined) throw Object.assign(new Error('当前环境没有工作区服务'), { status: 400 })
        const body = await readJsonBody(req)
        const path = String(body?.path ?? '').trim()
        if (path === '') throw Object.assign(new Error('缺少必填字段：path'), { status: 400 })
        const workspace = await registry.create(path)
        return {
          workspace: {
            id: String(workspace.id),
            // 与 listWorkspaces 同理：客户端服务按 workspaceId 匹配工作区。
            workspaceId: String(workspace.workspaceId ?? workspace.id),
            title: String(workspace.title ?? ''),
            path: workspaceMainDirectory(registry, workspace),
            missing: false,
          },
        }
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/users`,
      handler: handler(async () => ({ users: await client.users() })),
    },
    {
      /**
       * 新建缺陷表单的级联候选：某个产品下的 项目 / 执行 / 版本。
       *
       * 参数：`productID`（必填）。没有它就没法级联——返回空集合。
       *
       * 为什么合并成一个路由：
       * 这三项数据在禅道那边是**同一个响应**（`/bug-create-{id}-0.json`），
       * 拆成三个路由会让前端打三次、后端做三次相同请求。
       *
       * 为什么能直接按产品过滤：那是禅道自己给「提 Bug」页准备的候选，
       * 已按产品过滤过；而 v2 的 `/products/{id}/projects|executions|builds`
       * 对当前账号全是 `Not allowed`（实测）。
       */
      kind: 'exact',
      path: `${ROUTE_PREFIX}/create-options`,
      handler: handler(async (url) => {
        const productID = Number(url.searchParams.get('productID') ?? 0)
        const branchID = Number(url.searchParams.get('branchID') ?? 0) || 0
        if (!Number.isFinite(productID) || productID <= 0) {
          return { branches: [], projects: [], executions: [], builds: [], modules: [] }
        }
        // 分支影响 模块 与 版本 两个候选集，必须传下去。
        return client.createOptions(productID, branchID)
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/action`,
      handler: handler(async (_url, req) => {
        if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
        const input = await readJsonBody(req)
        return client.act(
          String(input.kind ?? ''),
          Number(input.id),
          String(input.action ?? ''),
          input.fields && typeof input.fields === 'object' ? input.fields : {},
        )
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/create`,
      handler: handler(async (_url, req) => {
        if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
        const input = await readJsonBody(req)
        return client.create(
          String(input.kind ?? ''),
          input.fields && typeof input.fields === 'object' ? input.fields : {},
        )
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/delete`,
      handler: handler(async (_url, req) => {
        if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
        const input = await readJsonBody(req)
        return client.remove(String(input.kind ?? ''), Number(input.id))
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/batch`,
      handler: handler(async (_url, req) => {
        if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
        const input = await readJsonBody(req)
        return client.batchAct(
          String(input.kind ?? ''),
          Array.isArray(input.ids) ? input.ids : [],
          String(input.action ?? ''),
          input.fields && typeof input.fields === 'object' ? input.fields : {},
        )
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/config`,
      handler: handler(async (_url, req) => {
        if (req.method === 'GET') return configView(client)
        if (req.method === 'POST') return saveConfig(client, await readJsonBody(req))
        throw Object.assign(new Error('method not allowed'), { status: 405 })
      }),
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/logout`,
      handler: handler(async (_url, req) => {
        if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
        client.reset()
        client.store?.clear()
        return { ok: true }
      }),
    },
    ...(store === undefined
      ? []
      : [
          // ---------- 测试工作台路由 ----------
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/workitems`,
            handler: handler(async (url) => {
              const source = url.searchParams.get('source') ?? 'all'
              const risk = url.searchParams.get('risk') ?? ''
              const statusFilter = url.searchParams.get('status') ?? ''
              const owner = url.searchParams.get('owner') ?? ''
              const keyword = url.searchParams.get('keyword') ?? ''
              // 默认不显示已完成/已关闭：总览是"还要干什么"的清单，
              // 已完成条目挤在前面既占位置又干扰判断（它们风险恒为 none，
              // 却会因截止日早而排到最前）。要看已完成就显式 includeDone=1。
              const includeDone = url.searchParams.get('includeDone') === '1'
              // refresh=1：用户显式要求最新数据，禅道侧跳过缓存重新聚合。
              const forceRefresh = url.searchParams.get('refresh') === '1'
              const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? '200') || 200))
              const config = store.getRiskConfig()
              let zentao = { bugs: [], tasks: [], stories: [] }
              let warnings = []
              if (source === 'all' || source === 'zentao') {
                try {
                  zentao = await client.mine({ force: forceRefresh })
                  // 扫描过程中的部分失败要上浮给界面：用户必须能分辨
                  // "确实没有待办"和"这次没取全"。
                  if (Array.isArray(zentao.warnings)) warnings.push(...zentao.warnings)
                } catch (failure) {
                  warnings.push(`禅道不可用：${failure instanceof Error ? failure.message : String(failure)}`)
                }
              }
              let offline = []
              if (source === 'all' || source === 'offline') offline = store.listTasks({ account: currentAccount() })
              const { items, summary } = buildWorkbench({ zentao, offline }, {
                now: new Date(),
                riskConfig: config,
              })
              let list = items
              if (!includeDone && statusFilter === '') list = list.filter((item) => !isDone(item.status))
              if (risk !== '') {
                const threshold = LEVEL_RANK[risk] ?? 0
                list = list.filter((item) => (LEVEL_RANK[item.risk?.level ?? 'none'] ?? 0) >= threshold)
              }
              if (statusFilter !== '' && statusFilter !== 'all') list = list.filter((item) => item.status === statusFilter)
              if (owner !== '') list = list.filter((item) => String(item.owner ?? '').toLowerCase().includes(owner.toLowerCase()))
              if (keyword !== '') {
                const needle = keyword.toLowerCase()
                list = list.filter((item) => String(item.title ?? '').toLowerCase().includes(needle))
              }
              list = list.slice(0, limit)
              // 把禅道侧的数据新鲜度一起回给界面：用户要能看出"这版数据是不是旧的"，
              // 否则后台静默刷新期间几乎无法察觉列表没跟上（本次"指派了还在我名下"就是这样）。
              return {
                items: list,
                summary,
                warnings,
                config,
                freshness: {
                  generatedAt: zentao.generatedAt ?? null,
                  cached: zentao.cached === true,
                  stale: zentao.stale === true,
                  partial: zentao.partial === true,
                  // 本次扫描是否有部分失败（缺数据）。界面据此提示"数据可能不全"，
                  // 而不是把缺失静默当成"没有待办"。
                  degraded: zentao.degraded === true || warnings.length > 0,
                },
              }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/risk-summary`,
            handler: handler(async () => {
              const config = store.getRiskConfig()
              const offline = store.listTasks({ account: currentAccount() })
              const zentao = { bugs: [], tasks: [], stories: [] }
              const { summary } = buildWorkbench({ zentao, offline }, { now: new Date(), riskConfig: config })
              return { counts: summary, config, generatedAt: new Date().toISOString() }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/risk-config`,
            handler: handler(async (_url, req) => {
              if ((req.method ?? 'GET') === 'GET') {
                return { config: store.getRiskConfig(), defaults: structuredClone(DEFAULT_CONFIG) }
              }
              if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
              const input = await readJsonBody(req)
              if (input?.reset === true) {
                return { ok: true, config: store.resetRiskConfig() }
              }
              const config = store.setRiskConfig(input)
              return { ok: true, config }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/write-policy`,
            handler: handler(async (_url, req) => {
              if ((req.method ?? 'GET') === 'GET') {
                return { policy: store.getWritePolicy(), defaults: structuredClone(DEFAULT_WRITE_POLICY) }
              }
              if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
              const input = await readJsonBody(req)
              return { ok: true, policy: store.setWritePolicy(input) }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/offline-tasks`,
            handler: handler(async (url) => {
              const statusFilter = url.searchParams.get('status') ?? 'all'
              const risk = url.searchParams.get('risk') ?? ''
              const keyword = url.searchParams.get('keyword') ?? ''
              const config = store.getRiskConfig()
              const tasks = store.listTasks({ status: statusFilter === 'all' ? '' : statusFilter, keyword, account: currentAccount() })
              // 每条任务的风险**就地**挂在它自己身上，不能用两个等长数组按 index 配。
              //
              // 这里曾经是：`list` 先按风险过滤变短，再用 `tasks.map((task, i) => list[i])`
              // 取风险 —— 两个数组等长时看不出问题，一旦 `risk` 筛选生效，下标就整体错位，
              // 用户看到的是"别的任务的风险等级"（确定性错误，非边界情况）。
              // 现在先算好带风险的全量，筛选只作用于输出，标注永远对应自己。
              const withRisk = tasks.map((task) => ({
                ...task,
                risk: offlineToWorkItem(task, { now: new Date(), riskConfig: config }).risk
                  ?? { level: 'none', score: 0, reasons: [] },
              }))
              let riskItems = withRisk
              if (risk !== '') {
                const threshold = LEVEL_RANK[risk] ?? 0
                riskItems = withRisk.filter((item) => (LEVEL_RANK[item.risk?.level ?? 'none'] ?? 0) >= threshold)
              }
              return { tasks: riskItems, riskItems, summary: { total: riskItems.length } }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/offline-task/create`,
            handler: handler(async (_url, req) => {
              if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
              const input = await readJsonBody(req)
              const sessionUser = client.session?.user
              const defaultOwner = String(sessionUser?.realname ?? sessionUser?.account ?? '').trim()
              const task = store.createTask(input, { defaultOwner, account: currentAccount() })
              return { ok: true, task }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/offline-task/update`,
            handler: handler(async (_url, req) => {
              if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
              const input = await readJsonBody(req)
              const id = String(input?.id ?? '').trim()
              if (id === '') throw Object.assign(new Error('缺少必填字段：id'), { status: 400 })
              const patch = input?.patch !== null && typeof input?.patch === 'object' ? input.patch : {}
              const sessionUser = client.session?.user
              const defaultOwner = String(sessionUser?.realname ?? sessionUser?.account ?? '').trim()
              const task = store.updateTask(id, patch, { defaultOwner, account: currentAccount() })
              return { ok: true, task }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/offline-task/delete`,
            handler: handler(async (_url, req) => {
              if (req.method !== 'POST') throw Object.assign(new Error('method not allowed'), { status: 405 })
              const input = await readJsonBody(req)
              const id = String(input?.id ?? '').trim()
              if (id === '') throw Object.assign(new Error('缺少必填字段：id'), { status: 400 })
              store.deleteTask(id, { account: currentAccount() })
              // 会话关联由 store.deleteTask 在同一事务里清（那里是唯一入口，
              // 免得别的调用方绕过路由删任务时留下孤儿关联）。
              return { ok: true }
            }),
          },
          {
            kind: 'exact',
            path: `${ROUTE_PREFIX}/session-links`,
            /**
             * 「工作台条目 ↔ DSH 会话」关联表（P1-3 的 Step 1）。
             *
             * GET  → 该账号的全部关联，前端直接以 WorkItem.key 查表。
             * POST → 写一条关联（前端从 connectWorkspace 拿到 sessionId 后回写）。
             *        也支持 DELETE 语义的 `{ unlink: true }`，让用户在卡片上手工解除跟踪。
             *
             * 为什么关联由**前端**回写而不是 Host 侧直接建：DSH 的会话创建入口
             * （`uiWorkspace.startSession`）是纯浏览器侧能力，Host 半边拿不到它，
             * 也拿不到它创建出来的 sessionId。所以只能前端创建成功后回写。
             */
            handler: handler(async (url, req) => {
              const method = (req?.method ?? 'GET').toUpperCase()
              if (method === 'GET') {
                return {
                  links: store.listSessionLinks(currentAccount()),
                  account: currentAccount(),
                }
              }
              if (method !== 'POST') throw Object.assign(new Error('只支持 GET 和 POST'), { status: 405 })
              const input = await readJsonBody(req)
              const kind = String(input?.kind ?? '').trim()
              const id = String(input?.id ?? '').trim()
              if (kind === '' || id === '') throw Object.assign(new Error('缺少必填字段：kind / id'), { status: 400 })
              if (input?.unlink === true) {
                const removed = store.unlinkSession(currentAccount(), kind, id)
                return { ok: true, removed, links: store.listSessionLinks(currentAccount()) }
              }
              const sessionId = String(input?.sessionId ?? '').trim()
              if (sessionId === '') throw Object.assign(new Error('缺少必填字段：sessionId'), { status: 400 })
              const written = store.linkSession(currentAccount(), {
                kind,
                id,
                sessionId,
                workspaceId: String(input?.workspaceId ?? ''),
                origin: String(input?.origin ?? 'manual'),
              })
              if (!written) {
                throw Object.assign(new Error('会话关联未能写入（缺少账号或参数不合法）'), { status: 400 })
              }
              return { ok: true, links: store.listSessionLinks(currentAccount()) }
            }),
          },
        ]),
  ]
}

/** 插件名（Loader 行名）。 */
export const name = 'personal-workbench'
/** 依赖的 Host 服务。 */
export const inject = ['webServer', 'tools', 'connection', 'workspaceRegistry']

/** 归一化与解析函数（导出供测试与本地校验脚本使用）。 */
export {
  normalizeBug,
  normalizeTask,
  normalizeStory,
  normalizeAction,
  normalizeActions,
  extractStepImages,
  toFileId,
  looksLikeImage,
  buildRoutes,
  // 「转为会话」图片落盘（导出路由测试用）。
  assetFileName,
  writeAsset,
  exportBugAssets,
  listDrives,
  ZentaoClient,
  // 凭据存储：批次 5 起它还要管网页端 cookie，测试需要直接验证
  // "cookie 读得出来但不被任何路由回传"。
  AccountStore,
  isOwnedBy,
  registerTools,
}

/**
 * 挂载禅道面板的 Host 半边。
 * @param {any} ctx - Host 插件上下文。
 * @param {any} config - Loader 传入的插件配置。
 */
export function apply(ctx, config) {
  // 数据目录：config.dataDir > DSH_WORKBENCH_DATA_DIR > DSH_HOME/dsh-zentao-panel > profile 兜底。
  const dataDir = resolveDataDir(config)
  const accountFile = join(dataDir, 'account.json')
  const workbenchDb = join(dataDir, 'workbench.db')
  const store = new AccountStore(accountFile, {
    baseUrl: String(config?.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
    account: String(config?.account ?? DEFAULT_ACCOUNT),
    password: String(config?.password ?? DEFAULT_PASSWORD),
  })
  /** 测试工作台存储：线下任务 + 风险配置 + 需求参与台账（打开失败只影响工作台，不影响禅道面板）。 */
  let workbenchStore = null
  try {
    workbenchStore = new WorkbenchStore(workbenchDb).open()
  } catch (failure) {
    /*
     * ⚠️ 这条日志是排查此类问题的**唯一线索**，所以要说清"是什么 + 怎么办"，
     * 而不是只有一句"初始化失败"。
     *
     * 实际踩过的坑：插件装的是旧版（`SCHEMA_VERSION = 5`）而本地库已被新版
     * 迁移到 v6，于是每次启动都在这里失败、store 恒为 null，界面表现为
     * 列表加载失败（底层是 `Cannot read properties of null`）。
     * 光看日志那句"SQLite 初始化失败"完全推不出是版本错位。
     */
    const why = failure instanceof Error ? failure.message : String(failure)
    const versionClash = /数据库版本 \d+ 高于插件支持的/.test(why)
    console.warn(
      `[personal-workbench] SQLite 初始化失败，个人工作台（线下任务 / 风险配置）不可用：${why}`,
      versionClash
        ? '\n  ⚠️ 这是版本错位：本地库比插件新。通常是插件装的是旧副本而库被新版升级过。' +
          '\n     处理：确认 profile 里的插件与源码一致（本机应为 junction 直读源码），然后重启 DSH。' +
          '\n     不要降级数据库 —— 那会丢掉新版本写入的线下任务。'
        : `\n     数据目录：${dataDir}（检查可写性与文件占用）`,
    )
  }
  // 必须先建 workbenchStore 再建 client：需求参与台账要写进 workbench.db，
  // 顺序颠倒会让 client 拿不到台账（参与记录静默丢失，"转派后仍能跟踪"就失效了）。
  const client = new ZentaoClient(config ?? {}, store, workbenchStore)
  ctx.effect(() => {
    const disposers = buildRoutes(client, ctx, workbenchStore).map((route) => ctx.webServer.register(route))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'personal-workbench: routes')
  ctx.effect(() => {
    // v1 -> v2 升级后，老任务的 account 是空的（未归属，所有人可见）。
    // 登录过一次、拿到禅道人员表后按处理人姓名尽力归户：只在姓名唯一命中时归户，
    // 同名多人或对不上就保持未归属，宁可共享也不要把任务划错人。
    // 失败只降级为"仍共享"，不能影响插件启动。
    if (workbenchStore === null || typeof workbenchStore.reconcileOwners !== 'function') return () => {}
    let cancelled = false
    void (async () => {
      try {
        const names = await client.names()
        if (cancelled) return
        const users = [...names.entries()].map(([account, realname]) => ({ account, realname }))
        const claimed = workbenchStore.reconcileOwners(users)
        if (claimed > 0) {
          console.log(`[personal-workbench] 已为 ${claimed} 条线下历史任务补全归属账号`)
        }
      } catch {
        /* 拿不到人员表就保持未归属，等下次启动再试 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, 'personal-workbench: 线下任务归户')
  ctx.effect(() => {
    const disposers = registerTools(ctx, client, workbenchStore)
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'personal-workbench: tools')
  ctx.effect(() => {
    return () => {
      workbenchStore?.close()
    }
  }, 'personal-workbench: store close')
}
