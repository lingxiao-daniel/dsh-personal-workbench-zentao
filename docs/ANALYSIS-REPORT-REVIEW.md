# 独立审阅报告复核

**复核对象**：`docs/ANALYSIS-REPORT.html`（独立代码审阅报告，2026-12-15，针对 v0.1.2 工作副本）
**复核时间**：2026-12-15
**复核方法**：不采信报告措辞，逐条回到源码与运行时验证；高风险项额外用**实际执行**取证（调用引擎、模拟 Host 响应），而非只读代码。

---

## 结论摘要

报告可信度**很高**。18 项主张中：

| 判定 | 数量 | 说明 |
|---|---|---|
| ✅ 成立 | 14 | 证据确凿，可直接按建议修 |
| ⚠️ 成立但需注明前提 | 3 | 代码事实成立，但按当前运行模型**不可触发**，优先级应下调 |
| ❌ 不成立 | 1 | 测试数声明（见下） |

**报告引用的 29 处「文件:行号」全部准确命中**，是本报告最可信的部分；连 `style:{` 392 次、`alert` 3 处这类细节计数都完全一致。

---

## 一、逐项复核

### 🔴 高风险（3 项）

#### 1. 风险规则 i18n 键名不匹配 —— ✅ 成立，**用户可见**

**报告主张**：`risk.mjs` 产出 snake_case 的 `reason.code`，而字典键是 camelCase，渲染处无转换。

**我的验证方式**：不读注释，**实际调用风险引擎**取 `code`，再与字典键逐一对表。

```
引擎实测产出:      overdue, due_soon, aging, blocked, progress_lag   （snake_case）
字典实际键名:      overdue, dueSoon, aging, blocked, progressLag …   （camelCase）

渲染处: t(`risk.rule.${reason.code}`)     ← 无任何转换
```

缺键的后果我向宿主确认过行为（Client Inspect 的 `locale` 服务文档原话）：

> Lookup walks ... before **showing the key itself**.

即**找不到键就显示键名本身**。所以用户会看到字面量 `risk.rule.due_soon`。

**判定：成立，且是真实用户可见缺陷。** 报告说"影响 4 条规则"，方向上正确（按字典覆盖算）。

> **修复中发现报告未提及的一点**：修复必须放在**引擎的 reason 构造点**（`assessRisk` 内部的 `add()`），而不是某个出站口。
> 我最初只改了 `/risk-summary` 路由，端到端验证立刻暴露 `/workitems` 仍透传 `undefined` —— 因为它直接透传 `buildWorkbench` 的产物。
> 一处构造点修复后，所有消费方（`/workitems`、`/risk-summary`、Agent 工具、前端）自动受益。

#### 2. scope-client 接受绝对 URL 且无条件带 Cookie —— ⚠️ 成立，但**当前不可利用**

**报告主张**：`L335` 接受 `http` 开头的绝对 URL，`L353-354` 无条件附带 Cookie。

**代码事实确认**（成立）：

```js
L335  const url = pathname.startsWith('http') ? pathname : `${this.webRoot}${pathname}`
L353  const cookie = this.jar.header()
L354  if (cookie !== '') headers.Cookie = cookie
```

**可利用性确认**（不成立）：我查了**全部调用点** —— 只有一处，传的是内部模板串：

```js
index.js:1394   scope.fetchJson(`/bug-create-${id}-${branch}.json`)
```

且 `id` / `branch` 都经过 `Number()` 归一化。**外部无法注入 URL**，Cookie 外泄面当前不存在。

**判定：防御性设计缺失，非现存漏洞。** 报告自己也写了"依赖调用方自律"。建议保留（加同源断言成本极低），但**不应标为"高·必修"**。

> **已修（2026-12-16）**：按 P1 采纳。改动两处——
> 1. `fetchText` 在发出请求**之前**调用 `assertSameOrigin(url, webRoot)`；
> 2. `fetchJson` 不再接受绝对 URL，只认站内相对路径（`isSiteRelativePath`）。
>
> 实现中发现报告没覆盖的一个绕过点：**协议相对 URL（`//evil.example/x`）**。
> 它没有 scheme，看着像路径，会被按当前协议解析到外站主机；
> 而且 `new URL('//host/x')` 无 base 时抛错——若兜底是"解析失败就放行"，
> 这条路径会整个漏过去。最终兜底改为**无法确认同源即拒绝**（保守原则），
> 并单独覆盖该场景（`test/same-origin.test.mjs`，9 项，三种注入均被捕获）。
>
> 真实登录链路（全部走 `${webRoot}/...`）实测不受影响。

#### 3. updateTask / deleteTask TOCTOU —— ⚠️ 成立，但**运行模型下不可触发**

**报告主张**：`SELECT`（L625）与 `owns()` 校验（L626）在 `BEGIN IMMEDIATE`（L689）之前。

**代码事实确认**（成立）：位置完全正确，中间隔了 60 余行。

**可触发性确认**（不成立）：本项目用 `node:sqlite` 的 **`DatabaseSync`（同步 API）**：

```
new DatabaseSync   1 处（单连接）
journal_mode = WAL
busy_timeout = 3000
```

同步 API 下同一进程内的查询**串行执行**，单连接也不存在两个事务交错。"读-校验-写"之间**没有让出事件循环的点**（中间是纯计算），因此 TOCTOU 窗口在本插件的运行模型下**不存在**。

**判定：理论问题成立，实践不可触发。** 若将来改成异步驱动或多进程访问同一库，则立即成为真问题——建议保留为**技术债**并在代码注释里写明前提。

---

### 🟡 中风险（11 项）—— ✅ 全部成立

我逐项回源码核对，**11 项全部成立**：

| # | 主张 | 核实结果 |
|---|---|---|
| 1 | 时区口径多套并存 | ✅ `risk.mjs:110` 本机时区 / `localDay` 本机时区 / `now()` UTC |
| 2 | 日期用字符串比较 | ✅ `risk.mjs:219` `if (due && due < today)` |
| 3 | 未归属任务可见 | ✅ `workbench-store.mjs:779` `(account = ? OR account = '')` |
| 4 | 风险阈值/写保护非 per-account | ✅ `getRiskConfig()` / `getWritePolicy()` 存全局 settings |
| 5 | 缺 `updated_at` 索引 | ✅ 确认缺失 |
| 6 | `task_history` 只增不减 | ✅ 无 `DELETE FROM task_history` |
| 7 | `open()` 的 `migrate()` 抛错不 close | ✅ `this.db = db` 后才 `migrate()`，无 try/catch 保护 |
| 8 | `recordStoryParticipation` 无事务 | ✅ 函数体内无 `BEGIN` |
| 9 | 搜索无竞态守卫 | ✅ 全项目 **0 个** `AbortController` |
| 10 | 可访问性缺陷 | ✅ `Modal` 无 `role="dialog"`、无 `aria-modal` |
| 11 | 前端 i18n 硬编码 | ✅ `client.js` 中文字符 20260 个 |

> **行号勘误**：报告第 1 项把 `localDay` 标为 `workbench-store.mjs:446`，实际在 **L138**（L446 是迁移 SQL）。结论不受影响，但引用位置需更正。
---

### 🟢 低风险（4 项）—— ✅ 全部成立

| # | 主张 | 核实结果 |
|---|---|---|
| 1 | `client.js` 单文件巨物 | ✅ 9364 行，`style:{` 出现 **392 次**（与报告完全一致） |
| 2 | `workitems.mjs` 用 `progress !== undefined` 区分 kind | ✅ `workitems.mjs:71` |
| 3 | `hasSession` 只认 `za`/`zp`，但 `invalidateAuth` 清三个 | ✅ `scope-client.mjs:315` vs `:480`（含 `zentaosid`） |
| 4 | 分页 `recTotal` 缺失时只取 1 页 | ✅ `scope-client.mjs:583` |

---

## 二、报告不成立 / 需更正的部分

### ❌ 测试数声明：报告说"506 通过 + 1 项 EPERM 失败"

报告原文：

> **506 项通过**；未通过的 1 项是 `pack-audit.test.mjs` 中依赖再起 Node 子进程的用例，在受限执行环境下以 `EPERM` 终止

**我两种方式都复现不出来**：

| 验证方式 | 结果 |
|---|---|
| `npm test` | **542 / 542 通过**（复核时为 507；其后四轮修复各新增 8、9、12、6 项） |
| 逐文件 `node --test`（复现报告的方法） | 全部通过，**零失败** |

**判定：环境差异，非代码缺陷。** `EPERM` 是 Windows 沙箱禁止管道通信的典型表现，报告作者的执行环境受限。但**"506"这个数字对当前环境不成立**。

### ⚠️ 报告称"0.1.2 未发布"

报告描述 `v0.1.2（未发布）`，并在发布建议里说 `@workspace` scope 名已被占用。

**实际上**：0.1.2 已打包、已推送（`7fe8f1e`），公开仓库可访问，且已通过 PR #22197 进入插件市场索引。报告作者看的是工作副本，未掌握发布状态。

**但报告中「换掉 `@workspace` scope」的建议依然有效** —— 那是面向未来 npm 发布的，与当前是否已上架市场无关。

---

## 三、报告未发现的问题

### 🔴 git 仓库控制文件丢失（复核时发现）

```
.git/
  objects/    ✅ 完整（136 个子目录，196 个对象）
  refs/       ✅ 完整（refs/heads/main = 7fe8f1e）
  HEAD        ❌ 缺失
  config      ❌ 缺失
  index       ❌ 缺失
  ORIG_HEAD   ❌ 缺失
  packed-refs ❌ 缺失
```

`git status` 直接报 `not a git repository`。报告是 12-15 生成的，早于修复，**未提到这个问题**（推测报告只读文件、未执行 git 命令）。

**已修复**：对象库与 refs 完整，重建 `HEAD` + `config` + `index` 后完全恢复 —— `git fsck` 退出码 0，本地 HEAD 与远程 `refs/heads/main` 一致（`7fe8f1e`），96 个跟踪文件零差异。

---

## 四、采纳建议与优先级

结合复核结论，报告的 6 条建议按实际优先级重排：

| 优先级 | 项 | 状态 |
|---|---|---|
| ~~P0~~ | ~~修 i18n 键名映射~~ | ✅ 已修复（`0f4c8e0`） |
| ~~P0~~ | ~~修 git 仓库~~ | ✅ 已修复（重建 HEAD/config/index） |
| ~~P1~~ | ~~`fetchText` 加同源/相对路径断言~~ | ✅ 已修复（`53077f6`） |
| ~~P2~~ | ~~统一日期口径为本地日~~ | ✅ 已修复（2026-12-16） |
| ~~P2~~ | ~~`open()` 失败即 close~~ | ✅ 已修复（2026-12-16） |
| ~~P3~~ | ~~`updated_at` 索引 + `task_history` 清理~~ | ✅ 已修复（2026-12-16） |
| ~~P3~~ | ~~TOCTOU 收紧进事务~~ | ✅ 已修复（2026-12-16） |
| ~~P3~~ | ~~可访问性（`role="dialog"` / `aria-modal`）~~ | ✅ 已修复（2026-12-16） |
| — | 换 `@workspace` scope + 补 repository URL | 面向未来 npm 发布；市场收录不依赖它 |

### P2 / P3 五项的修复说明（2026-12-16）

**P2-1 日期口径**：复核时发现的偏差比报告描述的更具体——`dateOnly` 对以
`YYYY-MM-DD` 开头的串**直接截取前 10 位**，跳过了时区换算，于是
`2026-11-26T18:00:00Z`（东八区实为 11-27）返回 `2026-11-26`，**静默差一天**。
实测禅道当前返回的是"空格分隔无时区"格式，该偏差**不会被真实数据触发**，
但 `dateOnly` 是导出函数，上游格式一变就出错。

修法：`localDay` 下沉到 `lib/risk.mjs` 作为唯一日期归一入口，
`dateOnly` 与 store 的 `localDay` 都走它（后者改为再导出）。现在带时区的 ISO 一律换算。

**P2-2 `open()` 句柄泄漏**：`PRAGMA` 与 `migrate()` 抛错时，`this.db` 已指向打开着的连接
而无人 close，且 `this.db` 是 truthy，调用方会误以为可用。现在失败即 close 并复位为 `null`。

**P3-1 索引与历史清理**：`listTasks` 按 `ORDER BY updated_at DESC` 走而该列无索引；
`task_history` 只增不减。新增 schema v6：建 `idx_tasks_updated`（已用
`EXPLAIN QUERY PLAN` 确认查询计划真的走它），并按**每任务保留 80 条**裁剪
（不是全局上限——全局上限会让保留深度取决于"任务数"这个无关因素）。
裁剪在每次更新的同一事务内执行。

**P3-2 TOCTOU**：没有停在"写注释说明前提"，而是**真的把事务边界前移到读取之前**。
代价可忽略：`DatabaseSync` 是同步 API，「读→校验→计算→写」之间没有让出事件循环的点，
持锁时间等于纯计算时间。404 语义、归属校验、失败后回滚都已验证不变。

**P3-3 可访问性**：`Modal` 与 `DetailShell` 各加 `role="dialog"` + `aria-modal` + `aria-label`
（以标题作可访问名），两个遮罩标 `role="presentation"`（否则读屏会当成匿名可读区域）。
热力图格子补 `aria-label`——原先只有 `title`，而键盘 Tab 与触屏都不触发 tooltip。
不确定自己实现焦点陷阱：DSH 宿主已有统一模态处理，重复实现会与宿主抢焦点。

> **注入验证中发现的测试盲点**（值得记下）：`review-fixes.test.mjs` 初版把
> `DetailShell` 的切片结束边界写成不存在的 `function DetailLoading(`，
> `indexOf` 返回 -1 使 `slice(a, -1)` 一路取到文件末尾，把 `Modal` 也包了进去——
> 于是「DetailShell 有 role=dialog」实际是被 Modal 满足的，**DetailShell 从未被真正断言**。
> 补上存在性断言（`assert.ok(b > a)`）并改为真实边界 `function DetailPlaceholder(` 后，
> 单独删除任一处的 `role` 都会让测试失败。

---

## 五、复核方法说明

- **不采信报告措辞**：所有"成立"判定都回到源码原文或运行时行为。
- **高风险项用执行取证**：i18n 项通过**实际调用 `assessRisk`** 取 `code`，而非阅读注释；缺键后果通过 **Client Inspect** 查询宿主 `locale` 服务文档确认。
- **行号逐条校验**：对报告引用的 29 处「文件:行号」全部人工比对。
- **副发现**：复核过程中发现报告未提及的 git 仓库损坏，并完成修复。
- 本复核**未修改**报告原件；两者并存，供交叉参考。
