# 开发指南

> 面向**维护者与贡献者**。用户请看 [README](../README.md)。
>
> 本文件收录原先放在 README 里的开发相关内容：开发命令、架构总览、
> HTTP 接口清单、上游同步方式。设计取舍与实测数据见
> [DESIGN-NOTES.md](./DESIGN-NOTES.md)。

## 目录

- [开发命令](#开发命令)
- [架构](#架构)
- [HTTP API](#http-api)
- [上游同步](#上游同步)

---

## 开发命令

```bash
npm test              # 444 项单元测试（node:test，零第三方依赖）
npm run pack:check    # 打包自检：凭据 / 文件清单 / 路径 / 任务 ID 形态 / 包内相对链接
npm run pack:audit    # 内容反查：拿本机真实数据搜包与整个工作副本
pnpm pack             # 产出 tgz
```

### 测试

用 Node 内置 `node:test`，**零第三方依赖**——不需要安装任何东西即可跑。

改代码前请先读 [DESIGN-NOTES.md](./DESIGN-NOTES.md)，那里记录了禅道接口的实测行为、
踩过的坑和被权衡掉的取舍。例如：

- 为什么"指派给我"在缺陷上只能本地筛（服务端视图实测失效）
- 为什么需求必须有本地台账（转派后所有字段都会跟丢）
- 为什么网页端作用域端点必须**逐行自证归属**（参数写错会**静默返回全量**）
- 为什么三种对象的指派要走不同端点（统一改会把任务打挂）

### 发包前

两道检查缺一不可，分工不同：

| 命令 | 检查什么 | 能发现 | 发现不了 |
|---|---|---|---|
| `pack:check` | **形状**：文件清单、凭据形态、本机路径、任务 ID 形态、包内相对链接 | 任何机器上可复现 | 形态未知的泄漏（如一句真实需求标题） |
| `pack:audit` | **内容**：拿本机真实数据当指纹逐条搜包与仓库 | 自由文本/身份/凭据等**实际存在**的泄漏 | 在没有你数据的机器上跑不出结果（正常） |

> ⚠️ **顺序**：`pack:audit` 审计的是**磁盘上已有的 tgz**，
> 所以必须对**最终要发出去的那个包**跑过它。

> ⚠️ **图片是盲区**：`pack:audit` 只扫文本，**看不见截图里的内容**。
> 含真实数据的截图只能靠人眼把关，`.gitignore` 的逐个文件白名单就是那个关口。

---

## 架构

```
index.js                Host：ZentaoClient（禅道 v2 + 网页端作用域）+ WorkbenchStore + 路由/工具
client.js               Client：面板（总览/线下/我的待办/缺陷/任务/需求）+ 浮层
lib/workbench-store.mjs SQLite 存储（node:sqlite，零依赖；含需求参与台账、会话关联）
lib/story-scope.mjs     需求参与口径（纯函数：维度判定 / 动作识别 / 台账合并 / 生命周期阶段）
lib/scope-client.mjs    网页端作用域查询（Cookie 登录 + 双层 JSON 解析 + 自证防护 + 过期自愈）
lib/risk.mjs            风险引擎（纯函数 + 可配置阈值）
lib/workitems.mjs       工作项归一化与合并
lib/http-util.mjs       HTTP/文本小工具（纯函数）
test/*.test.mjs         node:test 单元测试
```

### 两个 Store 不是一回事

> ⚠️ `ZentaoClient` 有两个存储参数：第 2 个是凭据 `AccountStore`（`account.json`），
> 第 3 个是工作台 `WorkbenchStore`（`workbench.db`，需求参与台账）。
>
> 台账必须走第 3 个——写到第 2 个上会因为可选链**静默失效**，参与记录直接丢失。
> `apply()` 里也因此**先建 workbenchStore 再建 client**。

### 打包白名单

`package.json` 的 `files` 决定什么进包：**只有插件运行时需要的文件**
（`index.js`、`client.js`、`lib/`、`cordis.patch.yml`、`locale/`、`icon.svg`、
`LICENSE`、两份 README）。

`docs/`、`scripts/`、`test/` **都不进包**——它们是维护者内容。
因此 README 里凡引用 `docs/` 的链接**必须写 GitHub 绝对 URL**，
写相对链接会在包内变成坏链（`pack:check` 已能拦住这种情况）。

---

## HTTP API

> 这些接口**主要供面板自身使用**（`client.js` 调用），并非稳定的对外契约。
> 它们没有版本号保证，可能随内部重构调整。若要用于第三方集成，
> 请先提 issue 讨论，不要直接依赖。

前缀 `/personal-workbench/api`：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workitems` | 总览。参数：`source` / `risk` / `status` / `owner` / `keyword` / `limit` / `includeDone` / `refresh`。默认排除已完成/已关闭；`includeDone=1` 才返回；显式传 `status=done` 时不受默认过滤影响。`refresh=1` 跳过禅道侧聚合缓存重新扫描；响应带 `freshness`（`generatedAt` / `cached` / `stale` / `partial`）。 |
| GET | `/mine` | 禅道「我的待办」聚合；`refresh=1` 强制重新扫描。响应带 `scopeNotes`：**作用域快路径实际走没走、没走的原因**。这样"还是慢"时能立刻分清是**回退**还是**失效**。 |
| GET | `/bugs` | 缺陷列表（`product` / `status` / `page` / `limit`）。**只返回我创建的或指派给我的**，响应带 `scope: { account, onlyMine, unavailable }`。单页上限 1000，**客户端负责循环翻页取满**（`pager.recTotal`）；`truncated` 标记用于"万一仍被截断"时显式提示。 |
| GET | `/stories` | **我参与的需求**（全生命周期，含已关闭）。归属与范围由业务层统一决定，不再接受 `product`/`status` 透传；`refresh=1` 强制重扫。每条带 `needsAction`；响应带 `scope: { account, onlyMine, unavailable, degraded, notices, counts }`。 |
| GET | `/bootstrap` | 启动数据（当前账号、产品、迭代、人员）。 |
| GET | `/bug` / `/task` / `/story` | 按 `id` 取详情。 |
| GET | `/tasks` | 任务列表（`execution` 可选；不传走"我的任务"）。 |
| GET | `/search` | 全局搜索（`keyword` / `limit`）。 |
| GET/POST | `/workspaces` | 工作区列表 / 新建（`{ path }`）。供「转为会话」用。 |
| GET | `/users` | 禅道人员（账号 → 姓名映射）。 |
| GET/POST | `/config` | 读/保存凭据。**读只回白名单字段**（`baseUrl` / `account` / `hasPassword` / `mode` / `stored` / `loggedIn` / `user` / `error`）——**绝不回密码或 Cookie**（有专项测试断言，并故意塞入"未来的敏感字段"验证不是整份回传）。 |
| POST | `/logout` | 退出登录（**同时作废 Cookie 与密码**）。 |
| GET/POST | `/session-links` | **工作台条目 ↔ DSH 会话**的关联表（会话状态联动用）。`GET` → `{ links, account }`；`POST { kind, id, sessionId, workspaceId?, origin? }` 写一条（同账号同工作项重复即覆盖）；`POST { kind, id, unlink: true }` 解除跟踪。关联按账号隔离；删除线下任务会在**同一事务里**连带清掉它的关联（防孤儿记录）。 |
| GET/POST | `/write-policy` | 读/保存写保护策略（`{ allowAgentWriteBug, allowAgentWriteStory }`），默认全 `false`。 |
| POST | `/action` | 执行流转动作（**assign** / resolve / close / activate / edit / change / start / finish）。`action=delete` 一律 **403**。**assign** 额外接受 `comment`（需求/缺陷会写进禅道的指派历史；任务不支持备注，带了会被拒绝）。 |
| POST | `/delete`、`POST /batch { action:'delete' }` | **一律 403**，不再转发给禅道。 |
| GET | `/risk-summary` | 风险计数。 |
| GET/POST | `/risk-config` | 读/保存风险配置（`POST { reset:true }` 恢复默认）。 |
| GET | `/offline-tasks` | 线下列表。 |
| POST | `/offline-task/create` `update` `delete` | 线下任务 CRUD。 |

### 两个响应字段必须分开

- `degraded=true`：**现有扫描**有请求失败、结果可能不全，界面显式提示
  （**绝不把失败伪装成"没有"**）。
- `notices`：**增强通道**不可用（如 Cookie 失效且重登失败），用中性色弱提示。

合并会让"cookie 过期"这种小事把界面染成"数据可能不全"，真正缺失时的警告就没人信了。

---

## 上游同步

本仓库是 [`dsh-zentao-dashboard-x`](https://github.com/qq304379685/dsh-zentao-dashboard-x) 的 fork。

新增代码集中在三个地方：

- `lib/`（全新模块）
- `client.js` 尾部扩展区
- `index.js` 的新路由 / 工具块

升级上游时**优先合并** `ZentaoClient` / `normalize*` 相关修复，
避免覆盖 `personal-workbench` 专属代码。

### 许可注意

底座是 MIT，本仓库也是 MIT。
上游生态里另有一个 `dsh-qa` 项目使用 PolyForm 许可，**与本仓库无关**——
本仓库不含它的任何代码。
