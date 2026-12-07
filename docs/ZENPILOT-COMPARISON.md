# 与 ZenPilot 的架构对比 & 借鉴清单

> 对比对象：`dsh-zenpilot@1.0.3`（MIT）与之同源的 `@workspace/dsh-personal-workbench`。
> 两者**都 fork 自 `dsh-zentao-panel`**（big-li99, MIT）的不同分支，因此差异主要是**演进方向**，不是"对与错"。
> 本文所有结论均**实读代码**得出；推断项会明确标注。

---

## 一、一句话结论

**ZenPilot 在「取数策略」「通信约定」「视角模型」三处比我们先进一代；我们在「写操作能力」「本地任务/风险引擎」「测试覆盖」三处领先。**

它的代码量更大（client 10150 行 vs 我们 7133 行），但**不是靠堆功能**——核心差异是它**利用了禅道服务端的作用域查询**，而我们**下载全量再本地筛**。这直接决定了请求量、首屏耗时与可实现视角的上限。

---

## 二、逐项对比

| 维度 | ZenPilot | personal-workbench | 谁更优 |
|---|---|---|---|
| **通信通道** | `ctx.connection.rpc.call(CHANNEL, endpoint, payload)` — DSH 官方 RPC | 裸 `fetch('/zentao-panel/api/*')` + 自建 `webServer.register` 路由 | **它** |
| **信任校验** | 官方 RPC 内置；host 侧还有 `requestRejection` + loopback 兜底 | 自写 `handler` 包装：`requestRejection` + `isLoopback` | 它（少一层自研） |
| **视角实现** | **服务端作用域接口**（4 视角 × 3 类型） | 下载全量 + 本地按字段筛 | **它**（本质差异） |
| **请求量** | 每视角 3~13 个请求 | 每轮 **products×2 + products×2 + executions**（数百） | **它** |
| **所用接口** | `/my-work-{kind}-{scope}-...json`（登录态 Cookie） | `/products/{id}/bugs`、`/executions/{id}/tasks` | 分场景 |
| **认证** | Cookie 会话（MD5+rand 登录 + v1 Token） | 账号密码换 token | 各有所长 |
| **超时/取消** | `AbortController` + **可配** `timeoutMs` | `AbortSignal.timeout(60000)`（**固定值**，3 处） | **它**（可配） |
| **前端断连中止** | host 侧 `httpBridge` 用 `AbortController`，客户端断开即 abort 上游 | 无（请求会跑完） | **它** |
| **缓存淘汰** | 图片缓存有 32MB 容量淘汰；**数据缓存仅 TTL** | 已加 `BoundedMap`（LRU + 上限）+ 单飞 | **我们** |
| **并发去重** | 无（`inflight` = 0） | 已加 `singleFlight`（7 个取数点） | **我们** |
| **写操作** | **严格只读**（全代码仅 2 处 POST，均为登录） | 支持解决/关闭/编辑/指派 + **写保护策略** | **我们** |
| **线下任务/风险引擎** | 无 | 有（SQLite + 可配置风险规则） | **我们** |
| **测试** | ❌ `npm test` 指向不存在的 `tests/` | ✅ 236 项，全绿 | **我们** |
| **分层** | `index.js` 35 行，业务全在 `lib/` | `index.js` 3822 行（`ZentaoClient` 仍约 1500 行） | **它** |
| **跨平台分发** | 三平台安装/卸载脚本 + 同事套件 | 仅 `pnpm pack` | 它（若需分发） |
| 前端规模 | 10150 行单文件 | 7133 行单文件 | 都不理想 |

---

## 三、三个核心借鉴点（按价值排序）

### 🥇 借鉴 1：改用官方 RPC 通道，而非自建 HTTP 路由

**它怎么做**（`client.js:2890-2895`）：

```js
function rpcCall(endpoint, payload) {
  if (!appCtx?.connection?.rpc?.call) return Promise.reject(new Error('RPC unavailable'));
  return appCtx.connection.rpc.call(CHANNEL, endpoint, payload || {});
}
```

host 侧（`rpc.mjs`）优先挂 `webServer`，**没有时回退官方 RPC**：

```js
const directMount = mountWebRoute(ctx, { handler, service, log });
if (directMount) return directMount;
if (!ctx?.connection?.rpc?.handle) { /* 面板禁用 */ }
return ctx.connection.rpc.handle(CHANNEL, handler, { authority: 'loopback' });
```

**我们目前**（`client.js:815-826`）：

```js
async function api(path, options) {
  const response = await fetch(`/zentao-panel/api${path}`, init)   // ← 裸 fetch
  ...
}
```

**为什么值得换**：

| 收益 | 说明 |
|---|---|
| 少写一整层安全代码 | 信任栅栏、Host/Origin 白名单、方法校验都由 DSH 承担，不必自己维护 |
| 免 upcall 协议细节 | 官方 `rpc.call` 已处理 `rpcId` 信封、`server-response` 形状 |
| 兼容未来宿主 | 自建 `webServer.register({kind:'prefix'})` 依赖内部形状；官方 RPC 是稳定契约 |
| 少一个攻击面 | 我们自建的 `/zentao-panel/api/*` 是自己要守的门 |

**代价 / 风险**（必须诚实说）：
- 我们的路由已**上线可用**且测试覆盖（`test/image-proxy.test.mjs`、`host-smoke` 等直接调 handler）。迁移要同步改测试。
- 我们的**图片代理**（`/zentao-panel/api/image?file=`）返回二进制，官方 RPC 是 JSON 信封——**这部分不能直接搬**，需保留一条专门的二进制通道（ZenPilot 也是这么做的：它在 `rpc.mjs:195-224` 单独挂了 `GET /dsh-zenpilot/file` 走 `node:http`，不走 RPC）。

**建议**（渐进式，不推翻现有实现）：

1. **新增** `ctx.connection.rpc` 通道作为**首选**，保留现有 `webServer` 路由作为**回退**——即照抄 ZenPilot 的 `directMount` 双路结构，只是把优先级反过来（先官方 RPC，后自建）。
2. 图片/附件代理继续走 `node:http` 二进制路由（不变）。
3. 逐个把 `api()` 的调用点迁到 `rpcCall()`；`api()` 保留作为回退实现。

> **这条我建议放最后做**——收益是"长期少维护"，但当前实现**没有已知缺陷**，迁移风险大于前两条。

---

### 🥇 借鉴 2：用服务端作用域查询替代"下载全量再本地筛"

**这是两者最大的架构差异，也是性能差距的根源。**

**它怎么做**（`zentao-client.mjs:358-368`）：

```js
const scopeMap = {
  assignedTo: { task: 'assignedTo', bug: 'assignedTo', story: 'assignedTo' },
  openedBy:   { task: 'openedBy',   bug: 'openedBy',   story: 'openedBy'   },
  assignedBy: { task: 'assignedBy', bug: 'assignedBy', story: 'assignedBy' },
  resolvedBy: { task: 'finishedBy', bug: 'resolvedBy', story: 'reviewedBy' },  // ← 注意类型不同名
};
const effectiveScope = scopeMap[scope]?.[kind] ?? 'assignedTo';
// 非 assignedTo 用带 scope 的路径：
`/my-work-${kind}-${effectiveScope}-0-status_asc,id_desc-0-${maxItems}-1.json`
```

**我们怎么做**（`index.js`）：`refreshMine` 对每个 product 调
`/products/{id}/bugs?browseType=unclosed` 等，**再本地 `isOwnedBy()` 筛**。项目注释自述这是"29 产品 + 173 迭代、实测约 49s、150+ 次请求"。

**它额外解决的难题**（`zentao-client.mjs:408-469`）——这段很值得学：

禅道没有"我的未关闭"直接视图，于是它**从两端拉**：`status_asc` 与 `status_desc` 各拉到出现已关闭记录为止，因为禅道的 `status` 是**字典序**（如 Bug: `active < closed < resolved`），两端夹逼即可**零漏**覆盖全部未关闭，且尾部天然带回少量已关闭供"含已关闭"回看：

```js
// 注释原文：两端同时拉取即可 100% 零漏拉取全部未关闭单据…
await Promise.all([
  pullEnd('status_asc,id_desc', first.rows),
  pullEnd('status_desc,id_desc', null),
]);
```

**如果我们借鉴**，收益：

| 项 | 现在 | 借鉴后（估计） |
|---|---|---|
| 缺陷取数 | 29 产品 × 2 视图 ≈ 58 请求 | **1~13 请求** |
| 需求取数 | 29 产品 × 2 视图 ≈ 58 请求 | 同上 |
| 任务取数 | 173 迭代 | 同上 |
| 每轮总请求 | **150+** | **约 3~13** |
| 全量扫描耗时 | 自述约 49s | 应可降到秒级 |

**⚠️ 但必须验证三件事**（我**没有**实测，不能替你下结论）：

1. **`/my-work-*.json` 是否需要 Cookie 登录态**：ZenPilot 用 Cookie（`referer: my.html`）。我们用的是 **token** 认证。这些端点是否接受 token 是**未知数**——如果不接受，这条借鉴就需要先支持 Cookie 模式（工作量大）。
2. **`assignedBy`（我转出的）我们是否要**：这正是我们注释里说"用任何字段筛选都会跟丢"的场景。**如果这个端点真能按 `assignedBy` 查，我们那个"本地台账"就可以退休**——这是**远超性能的收益**。
3. **分页语义**：`-0-status_asc,id_desc-{total}-{perPage}-{page}.json` 这套路径含 `total`，需确认它对 `total` 是否敏感。

**建议**：**先写一个只读探针**验证这三件事（你的项目已有 11 个 `live-*.mjs` 探针，加一个即可），验证通过再改造。**不要直接重构。**

---

### 🥈 借鉴 3：五视角模型 + 视角信息并入卡片

**它的五视角**（严格隔离）：

| 视角 | 语义 | 服务端字段 |
|---|---|---|
| `assignedTo` | 指派给我 | `assignedTo` |
| `openedBy` | 我创建的 | `openedBy` |
| `assignedBy` | **我转出的** | `assignedBy` |
| `resolvedBy` | 我解决/评审 | task:`finishedBy` / bug:`resolvedBy` / story:`reviewedBy` |
| `全部` | 权限内产品浏览 | 走 `fetchProductItems` |

**我们的口径**：收敛为"我创建的 ∪ 指派给我的"，并在注释里**明确记录**为什么放弃转出跟踪（`assignedBy` 本地筛会跟丢）。

**它的两个可借鉴细节**：

1. **视角隔离靠"缓存键 + 服务端参数"双保险**：`scopeCaches` 的 key 就是 scope，天然不复用（`service.mjs:766,841`）。我们的 `bugsCache` 键含账号但**不含视角**——我们只有两种视图，暂无 bug，但若扩视角就会串。
2. **卡片自带归属字段**（`service.mjs:415-422`）：`openedByAccount` / `assignedToAccount` / `resolvedByAccount` 都带出来，前端才能做"转出在外"这类派生筛选（`client.js:1647-1654`）。

**建议**：视角数量**不必追平**（我们要写操作、要风险引擎，复杂度预算不同）。但**若借鉴点 2 验证成功**，应把 `assignedBy` 加为第四视角——它直接解决我们注释里承认的那个缺陷。

---

## 四、明确**不建议**借鉴的

| 项 | 原因 |
|---|---|
| client.js 做成 10150 行 | 它比我们还大；我们已在 7133 行，应**反向拆**而不是学它 |
| 数据缓存只靠 TTL 无上限 | 我们已用 `BoundedMap` 做得更好，**别退回去** |
| 放弃写操作 | 我们的写保护策略 + 风险引擎是核心价值 |
| 无测试就发布 | 它 `npm test` 是坏的；我们 236 项全绿是资产 |

---

## 五、行动清单（按性价比排序）

| 优先级 | 事项 | 成本 | 收益 | 风险 |
|---|---|---|---|---|
| **P0** | 写只读探针验证：① `/my-work-*.json` 是否吃 token ② `assignedBy` 是否可查 ③ 分页语义 | 小 | 决策依据（可能带来数量级性能提升 + 修掉已知缺陷） | 无（只读） |
| **P1** | 若验证通过：把 `refreshMine` 改为作用域端点取数 | 中 | 请求 150+ → 约 10；49s → 秒级 | 中（需保留回退） |
| **P1** | 若 `assignedBy` 可用：新增"我转出的"视角，退休本地台账 | 中 | 修掉已承认的跟踪缺陷 | 中 |
| **P2** | 卡片补 `*Account` 归属字段，支撑派生筛选 | 小 | 前端能力 | 低 |
| **P2** | 超时改为可配（`config.requestTimeoutMs`） | 极小 | 慢禅道下可调 | 低 |
| **P3** | RPC 通道改用官方 `connection.rpc`（保留现有路由回退） | 中大 | 长期少维护 | 中（需改测试） |
| **P3** | 拆 `index.js` 的 `ZentaoClient`（学它 `index.js` 只 35 行） | 大 | 可维护性 | 中 |

---

## 六、待确认的推断（我没有实测的部分）

诚实标注，避免被当成结论：

1. `assignedBy` 端点是否真能查到"我转出的"——**未验证**。它代码里是这么映射的（`zentao-client.mjs:365`），但注释也说 `assignedBy=由我指派/转出`，实际语义（是否等于"转派"）需实测。
2. 请求量对比中的"约 3~13"是**基于代码结构的估算**，未在真实禅道实例上计数。
3. 我**没有**逐函数审它 10150 行的 client，因此"它前端也可能有竞态"只是**推断**（host 侧 `AbortSignal: 0` 是实证，但 host 的取消与前端列表竞态是两件事）。

---

## 七、最该做的一件事

如果只能做一件：**写那个只读探针**。

因为它同时决定了两件大事——
- 性能上能否从"150+ 请求 / 49s"降到"约 10 请求 / 秒级"
- 功能上能否修掉我们**注释里自己承认**的"转派后跟丢"缺陷

而且它是**只读**的，零风险、可随时丢弃。验证结果无论正负，都让后续决策从"猜"变成"知道"。

---

## 八、探针实测结果（已完成）

脚本：[`scripts/live-scope-probe.mjs`](../scripts/live-scope-probe.mjs)（只读；仅 POST 一次登录做认证）

**结论：可行，但前提是把认证从 token 换成 Cookie。**

| 问题 | 结果 |
|---|---|
| Q1 token 能否打该端点 | ❌ **不能**。无凭据/仅 token 均 302 回登录页；带 XHR 头则 `result=fail：登录已超时` |
| Q1b Cookie 网页登录 | ✅ 协议跑通，拿到 `za`/`zp` 长期 cookie（约 30 天免密） |
| Q2 作用域端点可用性 | ✅ **12/12 组合返回数据** |
| Q3 `assignedBy`（我转出的） | ✅ **可查**，服务端总量达数百条 |
| Q4 分页 `{total}` 参数 | ✅ 不敏感，可传 `0` |

### 实测到的三个关键细节（写进脚本注释，勿踩）

1. **响应是双层 JSON**：外层 `{status, data, md5}`，其中 `data` 是**字符串**，需再 `JSON.parse` 一次才是真数据（含 `bugs`/`tasks`/`stories`、`todoCount`、`users` 映射 634 人）。
2. **`inner.recTotal` 恒为 0，不是总量！** 真总量在 `inner.pager.recTotal`。
   这个坑最初让我把"命中 200 条"误读成"总共 0 条"——**修正后才看到真实规模**（如 `openedBy bug` 服务端共 2930 条）。
3. **登录偶发抖动**：同一秒内连续登录可能返回 `result:fail`，步骤间需加间隔并复用同一 cookie jar。

### 实测数据对照（同一账号、同一次运行）

| 视角 | task | bug | story |
|---|---|---|---|
| `assignedTo`（指派给我） | 0 | 0 | 1 |
| `openedBy`（我创建的） | 1 | **200 / 总 2930** | 0 |
| `assignedBy`（我转出的） | 0 | **200 / 总 920** | **57** |
| `resolvedBy`（我解决/评审） | 1 | 82 | 0 |

对照现有方案：`mine({force:true})` **耗时约 8.8s**，返回 缺陷=0 需求=1 任务=0；结构估算请求数 **≈120+**（30 产品 × 4 + 迭代数）。

> **两点重要解读**：
> 1. **两套口径在 `assignedTo` 上一致**（都是 0/1 条）——说明端点数据可信，不是"端点没数据"。
> 2. 但**视角之间存在巨大落差**：该账号 `openedBy bug` 有 2930 条、`assignedBy bug` 920 条，而 `assignedTo` 近乎为空。**这恰恰解释了为什么"下载全量再本地筛"会慢**——现有方案为拿这 1 条待办，要扫 120+ 个请求。

### 因此，决策建议

**值得做，但不是"照搬 ZenPilot"。** 分两步：

| 步骤 | 内容 | 说明 |
|---|---|---|
| **第一步（推荐先做）** | **只把"我转出的"视角**用 Cookie 端点实现 | 收益最明确：修掉已承认的跟踪缺陷；改动面小（新增一个视角，不动现有链路） |
| **第二步（再评估）** | 把 `refreshMine` 整体迁到 Cookie 端点 | 收益最大（120+ 请求 → 约 10），但**要新增 Cookie 会话管理**（登录协议 + za/zp 持久化 + 30 天过期处理），改动面大 |

**为什么不建议一步到位**：现方案的 token 链路是**全站认证基础**（详情、写操作、图片代理都靠它）。Cookie 只解决"批量取数"，两者要**并存**。先在一个视角上验证 Cookie 会话的长期稳定性（za/zp 是否真能扛 30 天、失效如何降级），再决定是否扩大。

### 仍需注意（未验证）

- **Cookie 与写操作的关系**：我们的写操作走 token（v2 API）。若引入 Cookie 会话，两套会话的失效策略需协调——**这点本探针未覆盖**。
- **`za`/`zp` 的真实有效期**：官方宣称 30 天，但**未实测**。
- **多账号**：ZenPilot 的 store 支持多账号 Cookie。我们目前是单账号 token；若引入 Cookie 需同步考虑多账号隔离。

