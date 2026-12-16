/**
 * 禅道「网页端作用域查询」客户端（P2-1 / 批次 5）。
 *
 * ── 为什么需要它 ──
 * 现有取数走 v2 OpenAPI：禅道没有跨产品的"我的"接口，只能**逐产品 × 逐视图**
 * 下载全量再本地筛。实测 `mine({force:true})` 约 **8.8s / 120+ 请求**。
 *
 * 禅道网页端有一套"地盘-我的XX"接口（/my-work-*.json），按**视角**直接在服务端过滤：
 *   /my-work-bug-assignedBy-0-status_asc,id_desc-0-1000-1.json
 * 每视角/每类型**一次请求**就能拿全（`size=1000`，实测 920 条一次返回）。
 *
 * ── 实测确认的关键事实（勿凭直觉改）──
 *   1. **token 打不通**这套端点（302 回登录页）。它属网页端，必须带 `za`/`zp` Cookie。
 *   2. 网页登录协议：GET /user-login.html → GET /user-refreshRandom.html 取 verifyRand
 *      → POST /user-login.html 带 `md5(md5(password)+rand)`。成功拿到 `za`/`zp`（约 30 天）。
 *   3. 响应是**双层 JSON**：外层 `{status, data, md5}`，`data` 是**字符串**，需二次 parse。
 *   4. 行数据不是数组，而是 **`{ "<id>": {…} }` 的键控对象**（个别情况是空数组）。
 *   5. `story` 的复数键是**不规则的 `stories`**（不是 `storys`）。
 *   6. 内层 `inner.recTotal` 是字符串 `"0"`（**不是**总量！）；
 *      真实总量在 `inner.pager.recTotal`。
 *   7. 行字段名与 v2 API **一致**（id/title/status/assignedTo/openedBy/pri/deadline/product…），
 *      所以可以直接复用现有的 normalize* 归一化，不必另写一套映射。
 *   8. 登录**偶发抖动**（短时间连续登录可能 result:fail），需加间隔并复用 cookie jar。
 *
 * ── 设计原则：**只做"我转出的"这一个视角的补强** ──
 * 本模块**不接管**现有 token 链路。写操作、详情、图片代理仍全部走 token。
 * 作用域端点只用来补一个现有实现覆盖不到的口径（转派后跟丢），
 * 且**失败必须降级**为"没有这份补充数据"，绝不能让主流程挂掉。
 */

import { createHash } from 'node:crypto'

/** 作用域端点支持的三个事项类型 → 行数据的键名（story 是不规则复数）。 */
export const SCOPE_KINDS = ['bug', 'task', 'story']

/**
 * kind → 行数据在响应内层里的**键名**。
 *
 * 为什么显式写表而不是 `` `${kind}s` `` 拼：`story` 拼出来是 `storys`，
 * 而服务端用的键是**不规则的 `stories`**。靠字符串拼接 + 特例回退能跑，
 * 但"先去查一个不存在的键"是没必要的绕路，也容易在下次改动时漏掉特例。
 */
export const SCOPE_ROW_KEYS = { bug: 'bugs', task: 'tasks', story: 'stories' }

/**
 * 各类型在 `my-work` 下**查询参数名**的映射。
 *
 * ⚠️ 两类名字别混：
 *   这里是 **URL 里的查询侧字段名**，不是"行里哪个字段表示我"。
 *   实测 `resolvedBy`：任务查得回数据（参数 `finishedBy` 有效），
 *   但返回行里 `finishedBy` 可能是**别人**（那是"被谁完成"的中途值），
 *   行里并没有一个稳定表示"我"的字段。
 *   → 所以这张表只用于**发请求**；要判断"这条是不是我的"必须另用行字段，
 *     不能拿这张表当行字段映射（那正是我第一版的自证测试踩的坑：
 *     用 SCOPE_FIELDS 去校验行字段，结果 `task/resolvedBy` 0/1 不匹配）。
 *
 * ⚠️ 三类各不相同，尤其 `resolvedBy`：任务叫 `finishedBy`、需求叫 `reviewedBy`。
 * 写错不会报错，只会静默返回 0 条——所以这张表必须有测试守着。
 */
export const SCOPE_FIELDS = {
  assignedTo: { task: 'assignedTo', bug: 'assignedTo', story: 'assignedTo' },
  openedBy: { task: 'openedBy', bug: 'openedBy', story: 'openedBy' },
  assignedBy: { task: 'assignedBy', bug: 'assignedBy', story: 'assignedBy' },
  resolvedBy: { task: 'finishedBy', bug: 'resolvedBy', story: 'reviewedBy' },
}

/**
 * 行里**表示"我"**的字段（自证用：检查返回行是否真的属于当前账号）。
 *
 * 与 `SCOPE_FIELDS` 分开，因为二者语义不同（见上面的说明）。
 * `resolvedBy` / `assignedBy` 没有可靠的行字段，故为 null——
 * 这表明"该视角无法用行内容自证"，而不是"它一定错了"。
 */
export const SCOPE_ROW_OWNER_FIELD = {
  assignedTo: { task: 'assignedTo', bug: 'assignedTo', story: 'assignedTo' },
  openedBy: { task: 'openedBy', bug: 'openedBy', story: 'openedBy' },
  resolvedBy: { task: null, bug: 'resolvedBy', story: 'reviewedBy' },
  assignedBy: { task: null, bug: null, story: null },
}

/** 浏览器指纹头：缺任一都会被登录接口忽略（直接回登录页 HTML）。 */
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'zh-CN,zh;q=0.9',
}

/** 单次请求超时（毫秒）。作用域端点比 v2 快，不需要 60s。 */
const SCOPE_TIMEOUT_MS = 30000
/** 单页条数：实测 1000 可一次拿回 920 条，能省掉翻页。 */
const SCOPE_PAGE_SIZE = 1000
/**
 * 最多翻多少页。
 *
 * 实测本实例最大视角是 openedBy 缺陷 2930 条，1000/页 → 3 页。
 * 给到 20 页（2 万条）是"远超正常使用规模"的硬上限：
 * 它防的是服务端 `pager.pageTotal` 返回异常大值时把请求量放大成漏斗。
 */
const SCOPE_MAX_PAGES = 20
/** 登录前的间隔：实测同一秒内连续登录会 result:fail（本探针与探针脚本都遇到过）。 */
const LOGIN_SETTLE_MS = 300

const md5 = (text) => createHash('md5').update(String(text), 'utf8').digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 是否是**站内相对路径**（`/foo`、`/foo/bar.json`）。
 *
 * 排除两种会逃出站点的写法：
 * - 绝对 URL：`http://other/x`、`https://other/x`
 * - 协议相对 URL：`//other/x`（浏览器与 fetch 都会按当前协议解析成外部主机的绝对地址，
 *   是最容易被漏掉的一种"看着像路径、实际是外站"的写法）
 *
 * @param {unknown} pathname - 待检查的路径。
 * @returns {boolean} 是站内相对路径时为 true。
 */
export function isSiteRelativePath(pathname) {
  const text = String(pathname ?? '')
  // 必须以单个 `/` 开头（`//` 是协议相对 URL，不算站内）。
  if (!text.startsWith('/') || text.startsWith('//')) return false
  // 含反斜杠或换行的路径按不可信处理（部分解析器会归一化它们）。
  if (/[\\\r\n]/.test(text)) return false
  return true
}

/**
 * 断言请求 URL 与网页根同源；跨域直接抛错。
 *
 * 为什么需要：`fetchText` 会**无条件附带登录 Cookie**，而它接受的是任意 URL 字符串。
 * 只要有一个调用方（现在或将来）传进外部地址，Cookie 就会静默发出去——
 * 请求还会"成功"，没有任何信号。这属于凭据外泄面，值得用一行断言堵死。
 *
 * 宽松处（**刻意为之，避免误伤**）：
 * - 相对路径（`/foo.json`）：直接放行。它只能解析到本站，没有外泄可能。
 *
 * 严格处（**保守拒绝**）：
 * - `//host/path` 这类协议相对 URL：**拒绝**。它没有 scheme，看着像路径，
 *   实际会按当前协议解析到 external 主机——是最容易被漏掉的一种外站写法。
 * - URL 解析失败（含 `webRoot` 配置异常）：**拒绝**。本函数的意义是
 *   "只有确认同源才允许带 Cookie 出去"，无法确认时必须保守，否则
 *   "解析失败"本身就成了绕过路径。
 *
 * @param {string} url - 待请求的 URL（绝对或相对）。
 * @param {string} webRoot - 禅道网页根，如 `http://host/biz`。
 * @throws {Error} 当 URL 会逃出站点、或无法确认同源时。
 */
export function assertSameOrigin(url, webRoot) {
  const target = String(url ?? '')
  // 相对路径不可能跨域。
  if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    // ⚠️ 例外：协议相对 URL（`//host/path`）**不是**相对路径。
    // 它没有 scheme，但会被按当前协议解析成 external 主机的绝对地址。
    // 早先这里只看"有没有 scheme"，于是 `//evil.example/x` 被当相对路径放行了——
    // 而 `new URL('//evil.example/x')` 无 base 时会抛错，连兜底都拦不住它。
    if (target.startsWith('//')) {
      throw new Error(`拒绝外站请求：${target} 是协议相对 URL，会解析到站外主机（该请求会携带登录 Cookie）`)
    }
    return
  }
  let targetOrigin
  let rootOrigin
  try {
    targetOrigin = new URL(target).origin
    rootOrigin = new URL(String(webRoot ?? '')).origin
  } catch {
    // 解析不了就**不放行**：这个函数的意义就是"只有确认同源才允许带 Cookie 出去"。
    // 无法确认时必须保守拒绝，否则"解析失败"会变成一条绕过路径。
    throw new Error(`拒绝无法确认同源的请求：${target}`)
  }
  if (targetOrigin !== rootOrigin) {
    throw new Error(`拒绝跨域请求：${targetOrigin} 与禅道站点 ${rootOrigin} 不同源（该请求会携带登录 Cookie）`)
  }
}

/**
 * 极简 cookie jar：只保存 `键=值`，够覆盖禅道用到的字段。
 *
 * 为什么要自己写：Node 的 fetch 不维护 cookie（没有浏览器那套 jar），
 * 而禅道的作用域端点**完全依赖 Cookie** 认证。
 */
export function makeCookieJar(initial = {}) {
  const jar = new Map(Object.entries(initial))
  return {
    /** 拼成 Cookie 请求头；空 jar 返回空串。 */
    header() {
      return [...jar].map(([key, value]) => `${key}=${value}`).join('; ')
    },
    has: (name) => jar.has(name),
    get: (name) => jar.get(name),
    names: () => [...jar.keys()],
    /**
     * 删掉一个 cookie。
     *
     * 为什么必须有（这是"cookie 过期后永不恢复"缺陷的根因）：
     * 禅道用 302 回登录页表示"未认证"，但**响应里不会带清除 `za`/`zp` 的 Set-Cookie**
     * （Set-Cookie 只能设值、不能表达"这个键已作废"）。所以光靠 `absorb()` 是不够的——
     * 过期的 `za`/`zp` 会一直留在 jar 里，导致 `hasSession` 恒为 true、
     * `ensureSession()` 永远跳过登录，于是**每次请求都 302，永远自愈不了**。
     */
    delete: (name) => jar.delete(name),
    /** 清空全部 cookie（换账号、确认认证失效时用）。 */
    clear: () => jar.clear(),
    /** 吸收响应里的 Set-Cookie。 */
    absorb(response) {
      const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
      for (const raw of list) {
        const [pair] = String(raw).split(';')
        const index = pair.indexOf('=')
        if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim())
      }
    },
    /** 导出为普通对象（用于持久化）。 */
    toJSON() {
      return Object.fromEntries(jar)
    },
  }
}

/**
 * 解开作用域端点的**双层 JSON**。
 *
 * 外层 `{status:'success', data:'<json 字符串>', md5}` → 内层 `{bugs|tasks|stories: {...}, pager, users}`。
 *
 * @param {string} text - 响应体文本。
 * @returns {{ok: true, inner: object} | {ok: false, why: string}} 解析结果。
 */
export function unwrapScopeResponse(text) {
  let outer
  try {
    outer = JSON.parse(text)
  } catch {
    // 拿不到 JSON 最常见的两种原因：被重定向到登录页（回了 HTML），或凭据失效。
    return { ok: false, why: '响应非 JSON（可能是登录页 HTML，即 Cookie 已失效）' }
  }
  if (outer?.result === false || outer?.result === 'fail') {
    return { ok: false, why: `result=fail：${String(outer.message ?? '').slice(0, 60)}` }
  }
  if (outer?.status !== 'success') return { ok: false, why: `status=${JSON.stringify(outer?.status)}` }
  let inner = outer.data
  // 双层 JSON：data 是字符串，必须再解析一次（第 3 条实测事实）。
  if (typeof inner === 'string') {
    try {
      inner = JSON.parse(inner)
    } catch {
      return { ok: false, why: 'data 字符串二次解析失败' }
    }
  }
  if (!inner || typeof inner !== 'object') return { ok: false, why: 'data 不是对象' }
  return { ok: true, inner }
}

/**
 * 从内层对象取某个 kind 的行数组。
 *
 * 必须同时处理三件事（都是实测踩过的坑）：
 *   ① 行数据是**键控对象** `{ "<id>": {…} }` 而非数组；
 *   ② `story` 的复数键是**不规则的 `stories`**；
 *   ③ 有时它就是空数组。
 *
 * @param {object} inner - 内层对象。
 * @param {string} kind - bug / task / story。
 * @returns {object[]} 行数组。
 */
export function scopeRows(inner, kind) {
  // 用显式映射而不是 `${kind}s`：story 的键是不规则的 stories（见 SCOPE_ROW_KEYS）。
  const key = SCOPE_ROW_KEYS[kind]
  if (key === undefined) return []
  const bag = inner?.[key]
  if (Array.isArray(bag)) return bag
  if (bag && typeof bag === 'object') return Object.values(bag)
  return []
}

/**
 * 真实总量。
 *
 * ⚠️ 实测陷阱：内层 `inner.recTotal` 是字符串 `"0"`，**不是总量**。
 * 真总量在 `inner.pager.recTotal`。用错字段会把"命中 920 条"误读成"总共 0 条"，
 * 于是分页逻辑完全失效（只取第一页还以为是全部）。
 *
 * @param {object} inner - 内层对象。
 * @returns {number} 总量（拿不到时返回 0）。
 */
export function scopeTotal(inner) {
  const fromPager = Number(inner?.pager?.recTotal)
  if (Number.isFinite(fromPager) && fromPager > 0) return fromPager
  const fromInner = Number(inner?.recTotal)
  return Number.isFinite(fromInner) && fromInner > 0 ? fromInner : 0
}

/**
 * 已验证的"指派给我"查询（缺陷 / 任务）。
 *
 * ── 为什么必须带**自证**（这是本模块最重要的一层防护）──
 * 实测发现一个危险特性：**查询参数若不被服务端识别，端点会忽略过滤并返回全量**，
 * 而不是返回空。对照实验（本实例）：
 *   - `story/assignedTo`  → 1 条（只是我的）
 *   - `story/reviewer`    → 1000 条 / 总 12712，其中只有 2 条属于我
 *   - `story/zzzNotAField`→ **同样** 1000 条 / 总 12712，2 条属于我
 * 也就是说参数写错时，界面会显示**别人的工作项、并声称是我的**。
 * 这比"返回 0 条"危险得多：0 条一眼就不对，一大堆数据则很像正常。
 *
 * 因此凡是用作用域端点替代现有取数，都必须**逐行自证归属**：
 * 每行的 owner 字段必须等于当前账号（或它是禅道关闭时写下的哨兵值 `closed`）。
 * 只要出现一个"别人的"行，就判定该视角不可信并**放弃**，
 * 由调用方回退到现有的全量扫描——**宁可慢，不可错**。
 *
 * @param {object} client - ZentaoWebScope 实例。
 * @param {string} kind - bug / task。
 * @param {string} account - 当前账号。
 * @returns {Promise<{ok: true, rows: object[], total: number} | {ok: false, why: string}>}
 */
export async function fetchVerifiedAssignedTo(client, kind, account) {
  const field = SCOPE_ROW_OWNER_FIELD.assignedTo?.[kind]
  if (field === undefined || field === null) {
    return { ok: false, why: `没有可自证的 owner 字段（${kind}）` }
  }
  const result = await client.fetchScopeAll(kind, 'assignedTo')
  // `unauthenticated` 必须透传：调用方据此区分"登录态有问题（去检查账号密码）"
  // 与"这次就是查不到（网络/权限）"。丢掉它会让上层只能给一句无从下手的通用提示。
  if (!result.ok) return { ok: false, why: result.why, unauthenticated: result.unauthenticated === true }
  // 空集是**合法**结果（该账号确实没有指派给它的条目），
  // 但它也无法自证视角是否正确——这一点由调用方的"空集不算成功"策略处理。
  if (result.rows.length === 0) return { ok: true, rows: [], total: result.total, healed: result.healed === true }
  const who = String(account ?? '')
  const foreign = result.rows.filter((row) => {
    const value = String(row?.[field] ?? '')
    // `closed` 是禅道关闭缺陷时把处理人改写成的哨兵值（不是真人账号）。
    return value !== who && value !== 'closed'
  })
  if (foreign.length > 0) {
    // 空值也要显式呈现：它同样是"这行不属于我"的证据，
    // 但直接插值会打印成 `首个：`（看起来像 bug，其实是有意为之）。
    const first = foreign[0]?.[field]
    const shown = String(first ?? '') === '' ? '(空)' : String(first)
    return {
      ok: false,
      why: `自证失败：${foreign.length}/${result.rows.length} 行的 ${field} 不是 ${who}`
        + `（首个：${shown}）—— 说明过滤条件未生效，结果含他人数据`,
    }
  }
  // `healed` 一路上浮：本次发生过"cookie 过期 → 自动重登"。
  return { ok: true, rows: result.rows, total: result.total, healed: result.healed === true }
}

/**
 * 作用域查询客户端。
 *
 * 生命周期：`login()` 一次 → 之后复用 `za`/`zp`（约 30 天）。
 * Cookie 失效时 `fetchScope` 会返回 `ok:false`，由上层决定是否重登。
 */
export class ZentaoWebScope {
  /**
   * @param {object} options - 配置。
   * @param {string} options.baseUrl - v2 API 地址（内部会推导出网页根）。
   * @param {string} options.account - 账号。
   * @param {string} options.password - 密码。
   * @param {object} [options.cookies] - 已持久化的 cookie（跳过登录）。
   * @param {(cookies: object) => void} [options.onCookies] - cookie 变化时的落盘回调。
   */
  constructor({ baseUrl, account, password, cookies, onCookies }) {
    // v2 地址形如 http://host/biz/api.php/v2 → 网页根是 http://host/biz
    this.webRoot = String(baseUrl ?? '')
      .replace(/\/+$/, '')
      .replace(/\/api\.php\/v[12]\/?$/, '')
      .replace(/\/+$/, '')
    this.account = String(account ?? '')
    this.password = String(password ?? '')
    this.jar = makeCookieJar(cookies ?? {})
    this.onCookies = onCookies
    /** 登录互斥：并发调用只登一次。 */
    this.loginPromise = undefined
    /** 上次登录时刻：用于判断 cookie 是否还值得复用。 */
    this.loggedInAt = this.jar.has('za') && this.jar.has('zp') ? Date.now() : 0
  }

  /** 配置是否够用（缺地址/账号/密码就无法登录）。 */
  get configured() {
    return this.webRoot !== '' && this.account !== '' && this.password !== ''
  }

  /** 是否已持有可用于作用域端点的长期 cookie。 */
  get hasSession() {
    return this.jar.has('za') || this.jar.has('zp')
  }

  /**
   * 取任意一个禅道网页端的 JSON 端点并解包。
   *
   * 用途：`/bug-create-{productID}-0.json` 这类**禅道自己用的**数据接口。
   * 它们和 `my-work-*.json` 一样是双层 JSON，所以复用 `unwrapScopeResponse`。
   *
   * 与 `fetchScope` 的区别：那条专门查"作用域视角"（kind + scope 两个参数），
   * 这里要的是任意路径，语义不同，不该硬塞进同一个函数。
   *
   * 认证失效（302）时不在这里重登——重登策略属于 `fetchScope`，
   * 这里如实返回空对象让调用方降级（没有候选数据，前端会给明确提示）。
   *
   * 只接受**站内相对路径**（以 `/` 开头）。早先这里允许传绝对 URL
   * （`pathname.startsWith('http') ? pathname : ...`），而它最终会带着登录 Cookie
   * 发出——等于给凭据外泄留了个口子。现在既不接受绝对 URL，
   * 底层 `fetchText` 另有一道同源断言兜底。
   *
   * @param {string} pathname - 站内路径，如 `/bug-create-63-0.json`。
   * @returns {Promise<object>} 解包后的内层对象；失败时是 `{}`。
   */
  async fetchJson(pathname) {
    // 只认站内相对路径；绝对 URL（含 `//host/x` 这种协议相对写法）一律拒绝。
    if (!isSiteRelativePath(pathname)) return {}
    const url = `${this.webRoot}${pathname}`
    try {
      const response = await this.fetchText(url, {
        headers: { Referer: `${this.webRoot}/bug-create.html`, 'X-Requested-With': 'XMLHttpRequest' },
      })
      if (response.status === 302) return {}
      const unwrapped = unwrapScopeResponse(response.text)
      if (!unwrapped.ok) return {}
      // 键名是 `inner`（不是 value）——见 unwrapScopeResponse 的返回值。
      return unwrapped.inner && typeof unwrapped.inner === 'object' ? unwrapped.inner : {}
    } catch {
      return {}
    }
  }

  /** 底层请求：自动带 Cookie 与浏览器头。 */
  async fetchText(url, options = {}) {
    // ⚠️ 同源断言：本函数会**无条件附带登录 Cookie**（za/zp/zentaosid），
    // 所以绝不能把 Cookie 发到站外。一旦有调用方传入外部 URL，
    // 那就是一次静默的凭据外泄——而且不会报错，请求"成功"了。
    //
    // 这条断言是防御性的：当前全部调用点传的都是 `${this.webRoot}/...`，
    // 外部无法注入 URL（`fetchJson` 的入参来自内部的模板串，其变量均已
    // `Number()` 归一化）。但"目前没有"不等于"将来不会有"——加防护的成本
    // 是一行比较，收益是彻底堵死这个面。
    assertSameOrigin(url, this.webRoot)

    const headers = { ...BROWSER_HEADERS, ...(options.headers ?? {}) }
    const cookie = this.jar.header()
    if (cookie !== '') headers.Cookie = cookie
    if (options.body !== undefined && options.body !== null) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    }
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body ?? null,
      // redirect:'manual'：禅道用 302 回登录页表示"没认证"，
      // 跟随后我们只会拿到一张 HTML 登录页，反而丢失了"这是认证失败"这个信号。
      redirect: 'manual',
      signal: AbortSignal.timeout(SCOPE_TIMEOUT_MS),
    })
    this.jar.absorb(response)
    if (this.onCookies !== undefined) {
      try {
        this.onCookies(this.jar.toJSON())
      } catch {
        // 落盘失败不影响本次请求（下次重新登录即可）。
      }
    }
    return { status: response.status, location: response.headers.get('location') ?? '', text: await response.text() }
  }

  /**
   * 走完整的网页登录协议换取 `za`/`zp`。
   *
   * ⚠️ 密码算法是 `md5(md5(password) + verifyRand)`——**双层 md5**，
   * 不是直接 md5。写错只会得到 result:fail，不会有更明确的提示。
   *
   * @returns {Promise<{ok: boolean, why?: string}>} 登录结果。
   */
  async login() {
    if (!this.configured) return { ok: false, why: '缺少地址/账号/密码' }
    try {
      // 1) 先 GET 登录页：种下 zentaosid 等基础 cookie（缺了后续会被判无会话）。
      await this.fetchText(`${this.webRoot}/user-login.html`)
      await sleep(LOGIN_SETTLE_MS)
      // 2) 取一次性随机数。
      const randomResponse = await this.fetchText(`${this.webRoot}/user-refreshRandom.html`, {
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      })
      const verifyRand = String(randomResponse.text ?? '').trim()
      if (!/^\d+$/.test(verifyRand)) {
        return { ok: false, why: '拿不到 verifyRand（不是纯数字）' }
      }
      await sleep(LOGIN_SETTLE_MS)
      // 3) POST 登录。referer/keepLogin 都要带，否则服务端可能按"未勾选保持登录"处理，
      //    那就拿不到 za/zp（只有会话级 zentaosid），下次进程重启又要重登。
      const body = new URLSearchParams({
        account: this.account,
        password: md5(md5(this.password) + verifyRand),
        passwordStrength: '1',
        referer: '/',
        verifyRand,
        keepLogin: '1',
        captcha: '',
      })
      const loginResponse = await this.fetchText(`${this.webRoot}/user-login.html`, {
        method: 'POST',
        body: body.toString(),
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Origin: this.webRoot,
          Referer: `${this.webRoot}/user-login.html`,
        },
      })
      let payload
      try {
        payload = JSON.parse(loginResponse.text)
      } catch {
        return { ok: false, why: '登录响应非 JSON' }
      }
      if (payload?.result !== 'success') {
        return { ok: false, why: `登录 result=${String(payload?.result ?? '(无)')}` }
      }
      this.loggedInAt = Date.now()
      return { ok: true }
    } catch (error) {
      return { ok: false, why: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 确保已登录（并发调用只登一次）。 */
  async ensureSession() {
    if (this.hasSession) return { ok: true }
    if (this.loginPromise === undefined) {
      this.loginPromise = this.login().finally(() => {
        this.loginPromise = undefined
      })
    }
    return this.loginPromise
  }

  /**
   * 判定"认证已失效"并**作废本地 cookie**，让下一次 `ensureSession()` 重新登录。
   *
   * ── 为什么需要它（这是一个真实缺陷的修复）──
   * 禅道用 302 回登录页表示未认证，但**响应里不会带清除 `za`/`zp` 的 Set-Cookie**，
   * 所以过期 cookie 会一直留在 jar 里 → `hasSession` 恒为 true →
   * `ensureSession()` 永远跳过登录 → 每次请求都 302，**永不恢复**。
   *
   * 更糟的是那份过期 cookie 已经落盘，所以连"重启进程"也救不回来；
   * 而"同账号重填密码"也保留了 cookie（有意为之：同账号的 cookie 通常仍有效）。
   * 唯一出口本来是用户手动"退出登录"——但用户没有任何线索知道要这么做。
   *
   * 现在改为：一旦确认认证失效，就地清掉 `za`/`zp`（并通过 onCookies 落盘），
   * 于是下一次取数会自动重登，**自愈**。
   *
   * ── 并发保护（`seenZa`）──
   * 多个请求可能**同时**拿到 302（例如 mineViaScope 里缺陷与任务并行取）。
   * 若不做保护，先到的那个重登成功、写入新 cookie 之后，
   * 后到的那个再清一次，会把**刚拿到的新 cookie 删掉** → 触发第二次无谓登录。
   * 所以这里比对"发起该请求时用过的 za"：若 jar 里的 za 已经变了，
   * 说明期间已有别的请求完成重登，本次**不要**再清。
   *
   * @param {string} [seenZa] - 该次失败请求实际发出的 `za` 值（未发送过则传 undefined）。
   * @returns {boolean} 是否确实作废了本地会话（false 表示无需或已被别人刷新）。
   */
  invalidateAuth(seenZa) {
    const had = this.jar.has('za') || this.jar.has('zp') || this.jar.has('zentaosid')
    if (!had) return false
    // 期间已有别的请求完成重登（za 变了）→ 不要清掉新的有效 cookie。
    if (seenZa !== undefined && this.jar.get('za') !== seenZa) return false
    // 只清会话相关键，保留 lang/theme 这类无害的偏好 cookie
    // （清掉它们没有坏处，但会让每次重登都多带一份不必要的 Set-Cookie）。
    for (const name of ['za', 'zp', 'zentaosid']) this.jar.delete(name)
    this.loggedInAt = 0
    // 立刻落盘：否则磁盘上那份过期 cookie 会在下次进程启动时被读回来，
    // 让"刚修好的自愈"重新退化成"永不恢复"。
    this.onCookies?.(this.jar.toJSON())
    return true
  }

  /**
   * 查一个视角的一次请求。
   *
   * @param {string} kind - bug / task / story。
   * @param {string} scope - assignedTo / openedBy / assignedBy / resolvedBy。
   * @param {{page?: number, size?: number, retryOnAuthFail?: boolean}} [options] - 分页参数。
   *   `retryOnAuthFail` 默认为 true：认证失效时清 cookie、重登一次再试。
   *   用一次性的方式实现（重试时传 false），避免密码错时反复打转。
   * @returns {Promise<{ok: true, rows: object[], total: number} | {ok: false, why: string}>}
   */
  async fetchScope(kind, scope, options = {}) {
    const result = await this.requestScope(kind, scope, options)
    if (result.ok || result.unauthenticated !== true) return result
    // 认证失效：清掉本地会话并重登一次。
    // 只重试**一次**（retryOnAuthFail:false），因为若密码本身是错的，
    // 反复重登只会让每次取数都多打 4 个请求（实测登录是"登录页→随机数→POST"三步）。
    if (options.retryOnAuthFail === false) return result
    // 把"该次请求实际用过的 za"传下去做并发保护（见 invalidateAuth 的说明）。
    this.invalidateAuth(result.sentZa)
    const ready = await this.ensureSession()
    if (!ready.ok) {
      return { ok: false, why: `重新登录失败：${ready.why}`, unauthenticated: true }
    }
    const retried = await this.requestScope(kind, scope, { ...options, retryOnAuthFail: false })
    // `healed` 让上层能把"这次发生过自动重登"记进 notes——
    // 否则自愈是**静默**的，出问题时无从判断"到底是慢路径本来就是慢，
    // 还是它其实一直在重登"。
    return retried.ok ? { ...retried, healed: true } : retried
  }

  /**
   * `fetchScope` 的实际请求部分（不含自愈重试）。
   *
   * 拆出来是为了让自愈逻辑只有一个入口：重试时走同一个函数，
   * 不必把"带重试"和"不带重试"两套请求代码各写一遍（那样迟早漂移）。
   *
   * @param {string} kind - bug / task / story。
   * @param {string} scope - 视角。
   * @param {{page?: number, size?: number}} [options] - 分页参数。
   * @returns {Promise<object>} 与 `fetchScope` 同形状的结果。
   */
  async requestScope(kind, scope, options = {}) {
    if (!SCOPE_KINDS.includes(kind)) return { ok: false, why: `未知 kind：${kind}` }
    const field = SCOPE_FIELDS[scope]?.[kind]
    if (field === undefined) return { ok: false, why: `未知视角：${scope}` }
    const size = Math.max(1, Number(options.size) || SCOPE_PAGE_SIZE)
    const page = Math.max(1, Number(options.page) || 1)
    const url =
      `${this.webRoot}/my-work-${kind}-${field}-0-status_asc,id_desc-0-${size}-${page}.json`
    try {
      // 记下本次请求实际带出去的 za：认证失败时用它判断
      // "期间是否已有别的请求完成重登"（并发保护，见 invalidateAuth）。
      const sentZa = this.jar.get('za')
      const response = await this.fetchText(url, {
        headers: { Referer: `${this.webRoot}/my.html`, 'X-Requested-With': 'XMLHttpRequest' },
      })
      // 302 = 未认证。**不在这一层重登**：本函数只负责如实上报，
      // 自愈由 fetchScope 统一处理（那里才知道"是否已经重试过"）。
      if (response.status === 302) {
        return { ok: false, why: 'unauthenticated（302 回登录页）', unauthenticated: true, sentZa }
      }
      const unwrapped = unwrapScopeResponse(response.text)
      if (!unwrapped.ok) {
        return { ok: false, why: unwrapped.why, unauthenticated: /登录|超时/.test(unwrapped.why), sentZa }
      }
      return { ok: true, rows: scopeRows(unwrapped.inner, kind), total: scopeTotal(unwrapped.inner) }
    } catch (error) {
      return { ok: false, why: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * 取一个视角的**全量**（按 `pager.recTotal` 自动翻页）。
   *
   * 为什么必须翻页：实测 `assignedBy` 缺陷 920 条、`openedBy` 2930 条，
   * 而单页上限虽然是 1000，但**不能假设永远够**。若只看第一页就当成全量，
   * 超过 1000 的视角会被**静默截断**——界面看起来正常，实际少了数据，
   * 这正是最难发现的一类错。
   *
   * @param {string} kind - bug / task / story。
   * @param {string} scope - 视角。
   * @returns {Promise<{ok: true, rows: object[], total: number, pages: number, truncated: boolean} | {ok: false, why: string}>}
   */
  async fetchScopeAll(kind, scope) {
    const first = await this.fetchScope(kind, scope, { page: 1 })
    if (!first.ok) return first
    // 合并去重：按 id 建索引（翻页之间理论上不重复，但不依赖这一点）。
    const byId = new Map()
    for (const row of first.rows) {
      const id = Number(row?.id ?? 0)
      if (id > 0) byId.set(id, row)
    }
    // 页数由服务端 recTotal 决定；没有总量信息时按"第一页是否满页"保守续取。
    const total = first.total
    const pageSize = SCOPE_PAGE_SIZE
    const wanted = total > 0 ? Math.min(SCOPE_MAX_PAGES, Math.ceil(total / pageSize)) : 1
    let pages = 1
    // 第一页若发生过自愈重登，要一路上浮（否则上层看不到"这次重登过"）。
    let healed = first.healed === true
    for (let page = 2; page <= wanted; page += 1) {
      const next = await this.fetchScope(kind, scope, { page })
      pages = page
      if (next.healed === true) healed = true
      if (!next.ok) {
        // 中途失败：**不能**把半份数据当全量返回（那会静默漏条目）。
        // `unauthenticated` 一并透传，让上层能给出可操作的提示。
        return {
          ok: false,
          why: `第 ${page} 页失败：${next.why}`,
          unauthenticated: next.unauthenticated === true,
        }
      }
      for (const row of next.rows) {
        const id = Number(row?.id ?? 0)
        if (id > 0) byId.set(id, row)
      }
      // 服务端已给不满一页：说明到底了。
      if (next.rows.length < pageSize) break
      // 防御：连续取到空页也停（避免服务端 pageTotal 异常时死循环）。
      if (next.rows.length === 0) break
    }
    return {
      ok: true,
      rows: [...byId.values()],
      total: total || byId.size,
      pages,
      // 命中上限说明**可能仍有未取到的数据**，必须如实上报，不能装作完整。
      truncated: total > byId.size && pages >= SCOPE_MAX_PAGES,
      healed,
    }
  }
}
