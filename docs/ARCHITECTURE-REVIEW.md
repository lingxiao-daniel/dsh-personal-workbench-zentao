# 架构评审与修复记录（v0.1.0 → 未发布）

> 本文记录一次完整的**架构评审 + P0–P3 修复**。
> 评审基于**实际读代码**（含可执行探针验证），修复后全量回归通过。
> 所有行号以修复**后**的文件为准；涉及"修复前"的描述会明确标注。

---

## 一、评审结论摘要

**总评：5.5 / 10**（设计意识 8 分，落地执行 4 分）

评语：**这不是"新手写的大文件"，而是"有明确工程自觉、却把自觉用错了地方"的代码。**

作者已知且做对的事（都有据可查）：

| 已有纪律 | 证据 |
|---|---|
| 单一 HTTP 出口 | `api()` 是唯一请求入口，23 处调用无散落 `fetch` |
| i18n 严格对齐 | zh/en 字典各 346 / 356 键，无缺失、en 侧零中文残留 |
| 竞态守卫**知道要写** | 10 处详情请求都写了 `alive` 守卫 |
| CSS 生命周期正确 | `ctx.effect` + `style.remove()` 清理，主题变量全走 `--dsw-alias-*` |
| 依赖方向干净 | `lib/` 各模块单向依赖，**无循环、无反向 import** |
| 缓存失效想得深 | `reset()` 覆盖 13 个字段，含 `mineGeneration` 递增作废在途刷新 |
| 注释质量高 | 大量记录**实测数据**与踩坑教训，而非臆断 |

但同一批纪律**没有推广到全部路径**——这正是所有扣分的来源：

| 作者知道 | 但没推广到 |
|---|---|
| 详情要防竞态（10 处） | **列表路径（7 个 `load()` 中 6 个裸奔）** |
| `catch(()=>[])` 会伪装故障（注释里写明了教训） | **`refreshMine` 三路扫描仍在用** |
| 要 `useMemo`（`TasksTab` 有 8 处） | **`OverviewTab`/`MineTab`（0 处）** |
| 要单一实现（tools 侧已用 `paginateWithCounts`） | **routes 侧自己重写，且写错了**（BUG-1） |

---

## 二、修复前的规模

| 文件 | 修复前行数 | 说明 |
|---|---|---|
| `client.js` | 6954 | 78 个组件挤在单文件，`OverviewTab` 单函数 723 行 |
| `index.js` | 3906 | 路由 + HTTP 客户端 + 归一化 + 工具注册全在一起 |
| `lib/*.mjs`（4 个） | 1580 | 分层正确，但只占约 15% |

`lib/` 的分层意识是对的（`risk.mjs`、`story-scope.mjs` 是**零依赖纯函数**），只是没贯彻到两个巨文件。

---

## 三、P0：正确性缺陷（用户可直接感知）

### P0-1 上游故障被伪装成"待办为空"并缓存 ⚠️ 最严重

**问题**（修复前 `refreshMine`，三路扫描同构）：

```js
mapPool(products, MINE_CONCURRENCY, async (product) => {
  try { /* 抓取 + 过滤 */ }
  catch { return [] }          // ← 禅道挂了/超时/权限不足 → 静默变成"你没有待办"
})
// 随后无条件落盘：
this.mineCache = { at: Date.now(), value }
this.writeDiskCache('mineCache', value)
```

一次禅道抖动就会产出一份"空待办"，写进内存 **60s** + 磁盘 **1 小时**。

**决定性证据**：同一文件的 `myStories` 注释**明确否决过这个写法**：

> ⚠️ 这里**不能**再 `catch(() => [])`：那会把"禅道挂了/权限不足"伪装成"你没有需求"。**上一轮断网时正是这个写法，让"全量"悄悄缩水到只剩零头。**

**修复**：统一到已被验证的 `warnings + degraded` 口径。

- 三路扫描的 `catch` 改为 `noteFailure(label, failure)` 记账（**最多记 20 条**，避免上百产品失败时撑爆）
- `myStories` 自己的 `warnings` 一并上浮
- **只要有失败就不写缓存**（内存与磁盘都不写），让下次读取重新扫描
- 新增字段 `warnings[]` / `degraded`，经 `/workitems` 的 `freshness.degraded` 透出界面

**界面**：`FreshnessNote` 新增 `degraded` 状态，优先级最高（高于"旧/快"），用 `C.danger` 红点 + 文案「本次取数有部分失败，列表可能不全」。新增 i18n 键 `fresh.degraded`。

### P0-2 `/offline-tasks` 风险标注**下标错位**（已用代码实测）

**问题**（修复前）：

```js
let list = tasks.map(task => offlineToWorkItem(task, {...}))
if (risk !== '') list = list.filter(...)              // list 变短了
const withRisk = tasks.map((task, index) => ({        // tasks 没过滤
  ...task, risk: list[index]?.risk ?? {...}            // ← 用 tasks 的下标索引 list
}))
```

**实测验证**（写探针跑真实逻辑，请求 `risk=high`）：

```
过滤后 list 长度 = 1 （应只含 t2）
  t1 "低风险任务"  -> 标注风险 = high   ← 拿到了别人的风险
  t2 "高风险任务"  -> 标注风险 = none   ← 自己反而不是
  t3 "低风险任务2" -> 标注风险 = none
❌ 确认存在下标错位 bug
```

**影响面**：是**潜伏缺陷**——前端当前只传 `status`/`keyword`（不传 `risk`），所以线上未触发。但正确数据恰好在 `riskItems` 里，而前端用的是 `body.tasks`。

**修复**：风险**就地**挂在各自 task 上，筛选只作用于输出：

```js
const withRisk = tasks.map(task => ({ ...task, risk: offlineToWorkItem(...).risk ?? {...} }))
let riskItems = withRisk
if (risk !== '') riskItems = withRisk.filter(item => (LEVEL_RANK[...] ?? 0) >= threshold)
return { tasks: riskItems, riskItems, summary: { total: riskItems.length } }
```

**顺带修掉**：4 份手抄的 `rank = { high: 3, medium: 2, low: 1, none: 0 }`（`risk.mjs` 早就导出了权威的 `LEVEL_RANK`，却从未被 `index.js` 使用）。

### P0-3 i18n 缺键（用户会看到字面量）

**问题**：`t()` 调用了字典里不存在的键。DSH 的 `translate()` 缺键回退链最终返回**key 原文**，于是用户直接看到 `"panel.close"`。

用脚本比对 346 个字典键 vs 302 个调用键，实测缺 2 个：

| 键 | 调用点 | 渲染结果 |
|---|---|---|
| `panel.close` | `BatchModal` 批量结果页的「关闭」按钮 | 字面量 `panel.close` |
| `common.loading` | `SessionModal` 工作区列表加载中 | 字面量 `common.loading` |

**修复**：补上这两个键（zh/en 各一份）+ 新增 `fresh.degraded`。

> 注：评审中曾误判"zh/en 键数不一致（343 vs 353）"，实为提取脚本把 `'data-active'`、`'aria-label'` 等 **DOM 属性名**误当字典键。已核实字典**本来就完全对齐**。

---

## 四、P1：稳定性

### P1-1 列表请求竞态（7 处全部补齐）

**问题**：`api()` **0 个 `AbortController`**；7 个列表 `load()` 中 **6 个完全没有守卫**，而 **10 处详情请求都用了 `alive` 模式**——反差刺眼。

```js
// 修复前 BugsTab（无任何守卫）
const load = useCallback(async () => {
  setState({ kind: 'loading' })
  const body = await api(`/bugs?...`)   // ← 旧响应会覆盖新结果
  setState({ kind: 'ready', bugs: body.bugs })
}, [product, serverView])
```

**用户可见后果**：快速切换产品/迭代/状态时，先发后到的旧请求覆盖新结果，**列表与筛选器不符**。`SettingsDrawer` 保存账号后 `REFRESH.emit()` 会**同时触发多个页签**并发请求，把该缺陷放到最大规模。

**修复**：新增 `useLatest()` hook（请求序号守卫），7 个 `load()` 全部接入，共 **15 个丢弃点**：

```js
function useLatest() {
  const seq = useRef(0)
  return useCallback(() => {
    seq.current += 1
    const mine = seq.current
    return () => seq.current === mine   // isCurrent()
  }, [])
}
// 用法：isCurrent 必须在 await **之前**取，否则拿到自增后的序号，永远不相等
const isCurrent = latest()
const body = await api(...)
if (!isCurrent()) return
```

### P1-2 缓存：无上限、无单飞、漏失效

| 问题 | 修复前 | 修复 |
|---|---|---|
| **无界增长** | `searchCache` 的 key 是**用户敲的每个关键词**，只写不淘汰（`delete/clear` 零命中） | 新增 `BoundedMap`（**真 LRU**，上限 200；命中即刷新新鲜度） |
| **无单飞** | 并发 miss 各自打禅道；`/bugs?product=all` 一次要扫 29 产品 × 2 视图 ≈ 58 请求 | 新增 `singleFlight()`，接入 `products`/`executions`/`names`/`users`/`bugs`/`myStories`/`search` |
| **漏失效** | `invalidateMine` 清了 mine/bugs/myStories + 磁盘，**漏了 `searchCache`**（搜索结果同样含归属字段） | 补清 `searchCache` + 作废在途 Promise |
| **TTL 语义混用** | `MINE_TTL_MS`（"我的待办"的 TTL）被 `bugsCache`/`searchCache`/`myStoriesCache` 共用 | 拆为 `BUGS_TTL_MS`/`STORIES_TTL_MS`/`SEARCH_TTL_MS`，`MINE_TTL_MS` 只服务 mine |

另外两处顺带加固：

- `userNames` / `usersCache`：**空名单不缓存**（此前一次瞬时失败会让"指派给我"长期没有候选人）
- `bugs()` 的缓存读取重构为 `pageOf(list)` 辅助，分页逻辑不再重复

### P1 实测验证

LRU 语义用代码验证（确认是**真 LRU 而非 FIFO**）：

```
插入3条 size=3
插第4条后 size=3  最久的 a 是否被淘汰=true
访问 b 后插 e：b 保留=true  c 淘汰=true     ← 命中会刷新新鲜度
prune 清过期: 前=1 后=0
```

---

## 五、P2：架构

### P2-1 消除三个模块级可变全局

**问题**：`USER_LIST` / `PRODUCT_LIST` / `EXECUTION_LIST` 是**模块级 `let`**，在 `ZentaoPanel` 的**渲染体内**被赋值：

```js
// 修复前：渲染期副作用
USER_LIST = bootstrap.kind === 'ready' ? bootstrap.users ?? [] : []
PRODUCT_LIST = products
EXECUTION_LIST = executions
```

三重危害：
1. **渲染期副作用**——React 可能在提交前丢弃/重放渲染；
2. 改这些变量**不触发重渲染**；
3. 内容变了但长度没变时，界面**静默过期**。

`useOwnerOptions` 被迫用这个 hack 硬逼一次渲染：

```js
// 修复前：派生 state 驱动 effect 的循环
const [version, setVersion] = useState(USER_LIST.length)
useEffect(() => {
  ...
  USER_LIST = users
  setVersion(v => v + 1)      // 只为触发一次渲染而存在
}, [version, enabled])
```

**修复**：改为 `WorkbenchDataContext`（写入方 `ZentaoPanel` 用 `useMemo` + `Provider`，消费方 `useWorkbenchData()`）。`useOwnerOptions` 改为普通 `useState`，同时把 `.catch(() => {})` 换成**带日志**的失败处理。

**验证**：写探针**真实执行渲染**，确认结构为 `Provider(value) > div > ...`，`value = {users, products, executions}`。

### P2-1b `VIEW` 加约束与卸载复位

`VIEW` 是跨页签筛选记忆（模块级单例，57 处 `VIEW.` 引用）。它的问题不是"存在"，而是**无约束**：key 是手工维护的字符串，拼错就静默失效；且**卸载后不重置**，换账号/重开面板会看到上一个人的筛选残留。

**修复**：
- 抽出 `INITIAL_VIEW` 作为**唯一事实来源**（28 个 key）
- `resetView()` 在面板卸载时调用
- 用脚本校验：**代码写入的 28 个 key 与 `INITIAL_VIEW` 登记 28 个完全一致，无遗漏**

> 决策说明：没有把 `VIEW` 改成 `useReducer`/Context。62 处引用 + 各 Tab 依赖"初始化时读一次"的语义，改造风险高于收益；当前方案已消除"拼错"与"跨账号残留"两个真实问题。

### P2-2 SQLite 迁移与回滚加固

**问题 1：`migrate()` 无事务包裹**

迁移是"一串 ALTER/CREATE/UPDATE 回填 + 最后写 `user_version`"。没有事务时中途崩溃会留下**部分迁移 + 旧版本号**，下次启动重放——而 v3→v4 的回填 `UPDATE ... WHERE started_at = ''` 在重放时**语义已经变了**。

**修复**：整段包进 `BEGIN IMMEDIATE` / `COMMIT`，失败时回滚。迁移语句抽成 `runMigrations(db, current)`（SQLite 的 DDL 同样在事务保护内）。

**问题 2：`ROLLBACK` 裸调用会掩盖原始错误**

```js
// 修复前（3 处）
} catch (error) {
  db.exec('ROLLBACK')      // 若已自动回滚/连接失效，这里会**再抛一次**
  throw error              // 真正的业务错误被 "cannot rollback - no transaction is active" 顶掉
}
```

**修复**：新增 `rollbackQuietly(db)`——尽力回滚，**绝不把回滚自身的错误抛出去**。

---

## 六、P3：可维护性

### P3-1 抽取 `lib/http-util.mjs`

把 6 个**无状态纯函数**从 `index.js` 搬到独立模块：

`isLoopback`、`writeJson`、`stripHtml`、`looksLikeImage`、`toFileId`、`textOf`（另含常量 `LOOPBACK_HOSTS`）

**为什么是这些**：它们不依赖插件上下文、不读配置、不碰数据库。`extractStepImages` **没有**搬走——它要拼 `IMAGE_PREFIX`（插件路由前缀），属于"知道本插件路由布局"的逻辑。

**行为验证**：搬迁后写了 7 项抽检，确认语义未变（去标签、拒绝非数字 fileId、认 PNG、拒 HTML、对象聚合、回环判定）。

**范围说明（重要）**：**没有**拆 `ZentaoClient`（约 1500 行）与 `buildRoutes`（约 420 行）。原因：这两者是**闭包耦合**结构——`buildRoutes` 整体依赖 `client`/`ctx`/`store` 且大量路由共享 `handler`/`param` 辅助；`ZentaoClient` 的方法间共享 13 个缓存字段。机械搬迁会**破坏封装**且风险远高于收益。这属于"有意不做"，不是遗漏。

### P3-2 `OverviewTab` 性能与拆分

**问题 1：render 体内 O(n×k)**

```js
// 修复前：sectionKinds 循环里每个类型都重扫一遍全表
const orderedItems = [...filteredItems].sort(...)
const sections = sectionKinds.map((kind) => {
  const sectionItems = orderedItems.filter((item) => item.kind === kind)   // k × n
  ...
})
```

且 `OverviewTab` 的 `useMemo` 计数 = **0**，所以 `openOffline`/`deleteTarget`/`showCharts` 等**与本计算无关**的 state 变化都会让它整体重跑。

**修复**：一次 groupBy 建索引（O(n)）+ 整体 `useMemo`：

```js
const board = useMemo(() => {
  const byKind = new Map()
  for (const item of ordered) { /* 一次分桶 */ }
  const sections = sectionKinds.map(kind => { const sectionItems = byKind.get(kind) ?? [] ... })
  ...
  return { ordered, groupCounts, sections, pageCount, safePage, pageItems }
}, [filteredItems, sectionPages, page, t])
```

**问题 2：`OverviewTab` 单函数 723 行**（16 个 `useState`、4 个 `useEffect`、4 个内联渲染闭包）。

**修复**：把 `renderColumnCard` 的闭包提取为独立组件 `BoardCard`（78 行，**纯 props 驱动**，同样输入 → 同样输出）。`OverviewTab` 降到约 670 行。

> **未做**：没有进一步拆 `OverviewTab` 为 5 个子组件。它内部有 ~14 个 state 与 6 个相互引用的闭包，全面拆分需要重新设计状态边界——那是独立一轮重构的工作量，不应混在本次修复里。

---

## 七、修复后规模

| 文件 | 修复前 | 修复后 | 变化 |
|---|---|---|---|
| `index.js` | 3906 | **3822** | −84（抽出 http-util，新增缓存/事务代码与注释） |
| `client.js` | 6954 | **7133** | +179（新增 `useLatest`/Context/`BoardCard` 与大量解释性注释） |
| `lib/workbench-store.mjs` | 947 | **993** | +46（事务包裹 + `rollbackQuietly`） |
| `lib/http-util.mjs` | — | **108** | 新增 |
| `lib/risk.mjs` | 412 | 412 | — |
| `lib/story-scope.mjs` | 243 | 243 | — |
| `lib/workitems.mjs` | 237 | 237 | — |

**行数不是本次目标**：`client.js` 反而变长了，因为新增的守卫/Context/拆分都带完整注释。真实收益在**缺陷消除**与**结构清晰度**，不在行数。

---

## 八、验证结果

```
单元测试         236 / 236 通过
pack:check       通过（14 个文件，无凭据 / 数据 / 缓存）
engines          判定 = PASS（可安装）
语法检查         index.js / client.js / lib/*.mjs / scripts/*.mjs / test/*.mjs 全部通过
Host 加载        导出完整，13 个必需函数齐全，name/inject 正确
Client 加载      Provider 结构正确，value = {users, products, executions}
http-util 行为   7 / 7 抽检通过（确认搬迁未改语义）
脱敏             全仓库零残留
i18n 缺键        无
```

新增的回归测试：

- `test/pack-check-path.test.mjs`（3 项）—— `pack-check` 的路径规则双向验证（真泄漏必须抓到 + 合法占位符不能误杀）
- 更新 2 项文本切片断言，从锚定旧内联实现改为锚定 `BoardCard`，**保留原回归意图**

---

## 九、本次修复中犯过并修正的错误（如实记录）

| # | 错误 | 后果 | 如何发现 |
|---|---|---|---|
| 1 | 改 `reset()` 时误以为改的是构造函数 | **42 项测试失败**（`bugsCache` 仍是裸 Map，无 `prune`） | 跑测试 |
| 2 | `invalidateMine` 残留裸 `new Map()`，丢掉 `BoundedMap` 类型 | 1 项测试失败 | 跑测试 |
| 3 | 自写 React 桩漏了 `.Provider` 属性 | 两次误报"Provider 未包裹"，**代码本身没问题** | 加打印后定位到桩的缺陷 |
| 4 | PowerShell `Get-Content` 漏行（报 3167，实为 3707） | 早期结论基于错误行号，已全部修正 | 用换行符切分复核 |
| 5 | 假设文件是 CRLF，实际是 LF | 批量替换静默失手 | 打印字节视图 |

**教训**：测试是本项目最有价值的资产——第 1、2 项都是**测试先发现**的，不是我审出来的。

---

## 十、明确未做的事

| 项 | 原因 |
|---|---|
| 拆 `ZentaoClient` / `buildRoutes` 到独立文件 | 闭包耦合，机械搬迁破坏封装，风险 > 收益 |
| 把 `VIEW` 改为 `useReducer` / Context | 57 处引用，改造风险高于收益；已用 `INITIAL_VIEW` + 卸载复位解决真实问题 |
| 彻底拆分 `OverviewTab`（723 行 → 5 个组件） | 需重新设计 ~14 个 state 的边界，属独立一轮重构 |
| 密码明文存储改为 DSH 凭据服务 | 涉及凭据服务集成，需单独评估 |
| `sessionPrompt` 中约 53 行硬编码中文 | 属 i18n 完整性，非本次架构范围 |
| 若干 `window.alert` 替换为统一 `State` 组件 | 同上 |

---

## 十一、发布前状态

**已完成**：脱敏、`private` 字段移除、`engines.node` 补齐、`description` 规范化、`repository` 补 `git+`、`tmp-zt` 移出、`pack-check` 修复并通过。

**脱敏补充（第二轮，写本文档时发现）**：第一轮脱敏漏掉了**真实的禅道对象 ID 与需求标题**——真实的缺陷/需求编号及其标题、若干真实账号名，散落在 `index.js`、`README.md` 与测试夹具中。这类内部业务标识同样不该公开发布。已用**带数字边界**的替换脚本清除（避免短编号误伤更长数字里的子串），并保持同一 ID 处处一致以维持测试断言。

**教训**：按"已知模式"扫描会漏——**数字型标识需要独立一轮排查**。本文档因此**不记录被替换的真实值**（记录它们等于换个地方泄漏）。

**仍待处理**（发布到公网 npm 所需）：

1. **npm scope** —— `package.json` 的 `name` 仍是本地约定名 `@workspace/dsh-personal-workbench`，需换成你有发布权限的 scope（如 `@yourname/...`）。注意无 scope 的 `dsh-personal-workbench` 与 `dsh-test-workbench` **均已被他人占用**。
2. **改 scope 时需同步 7 处**：`package.json` name、`client.js` 加载器 id（**必须与包名完全一致**）、`cordis.patch.yml` name、`test/client-smoke.test.mjs` 断言、`DISTRIBUTION.md` 3 处命令、设计文档。
3. **GitHub 仓库地址** —— `repository.url` 目前是 `your-org` 占位。
4. **npm 登录** —— 本机 npm 未登录，且 registry 指向 npmmirror 镜像（**镜像不能发布**），需 `npm login --registry=https://registry.npmjs.org/`。

---

## 附：关键新增符号索引

| 符号 | 文件 | 作用 |
|---|---|---|
| `useLatest` | `client.js` | 请求序号守卫，`isCurrent()` 判断本次请求是否仍是最新 |
| `BoardCard` | `client.js` | 看板紧凑卡片组件（从 `OverviewTab` 闭包提取） |
| `WorkbenchDataContext` | `client.js` | 下发表格共享数据（人员/产品/迭代），取代三个模块级全局 |
| `INITIAL_VIEW` / `resetView` | `client.js` | 跨页签筛选状态的唯一事实来源与复位 |
| `BoundedMap` | `index.js` | 带上限的真 LRU Map（含 `prune(ttl)`） |
| `singleFlight` | `index.js` | 同 key 并发只跑一次取数 |
| `noteFailure` | `index.js` | `refreshMine` 的失败记账（上限 20 条） |
| `rollbackQuietly` | `lib/workbench-store.mjs` | 尽力回滚且不掩盖原始错误 |
| `runMigrations` | `lib/workbench-store.mjs` | 事务内的迁移语句体 |
| `BUGS_TTL_MS` / `STORIES_TTL_MS` / `SEARCH_TTL_MS` | `index.js` | 拆分后的语义化 TTL |
| `CACHE_MAX_ENTRIES` | `index.js` | Map 缓存条数上限（200） |
