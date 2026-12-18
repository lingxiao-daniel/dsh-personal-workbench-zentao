# 内部分发说明（个人工作台插件）

## 一、你会拿到什么

一个 `.tgz` 压缩包，例如 `workspace-dsh-personal-workbench-0.1.4.tgz`（约 245 KB）。

里面**只有插件代码**，共 16 个文件：`index.js`、`client.js`、`lib/*.mjs`（6 个）、`cordis.patch.yml`、
`locale/{en,zh}.json`、`icon.svg`、`package.json`、`README.md`、`README.en.md`、`LICENSE`。

**不含任何个人数据**：没有禅道账号密码、没有线下任务、没有缓存、没有日志。
打包前有自检脚本（`npm run pack:check`）会拦住这些文件。

## 二、安装

### 前置条件

| 项 | 要求 |
|---|---|
| Node.js | **≥ 24**（插件用内置 `node:sqlite` 存线下任务，低版本会报错） |
| DSH | **0.2.2-rc.5 ~ 0.3.x**（`engines.dsh` 已声明，不满足会被直接拒绝安装） |
| 禅道 | 支持 OpenAPI v2（一般是 16+，地址填到 `api.php/v2` 为止） |

### 安装步骤

```bash
# 1. 安装（用你实际拿到的路径）
dsh plugin --profile web add ./workspace-dsh-personal-workbench-0.1.4.tgz

# 2. 确认插件层已生效（应该能看到 # == @lingxiao-daniel/dsh-personal-workbench 这一段）
dsh --profile web --dump-config

# 3. 重启 dsh web
```

重启后在左侧栏点「**个人工作台**」，先点右上角「**设置**」填禅道地址 / 账号 / 密码，保存即可用。

> **`--profile web` 要换成你自己的 profile 名**。用 `dsh --dump-config` 或看你平时
> 怎么启动的；如果是 `dsh web` 不带 `--profile`，那就用默认 profile。

### 卸载

```bash
dsh plugin --profile web remove @lingxiao-daniel/dsh-personal-workbench
```

## 三、你的数据存在哪

**每个用户的数据只存在自己机器上，插件不会上传任何东西。**

数据目录按优先级解析：
**插件配置 `dataDir` > 环境变量 `DSH_WORKBENCH_DATA_DIR` > `DSH_HOME/dsh-zentao-panel` > profile 兜底**。

| 数据 | 默认路径 |
|---|---|
| 禅道登录凭据 | `<DSH_HOME>/dsh-zentao-panel/account.json` |
| 线下任务 + 风险配置 + 缓存 | `<DSH_HOME>/dsh-zentao-panel/workbench.db` |

- 登录信息**只写在本机**，不会写进插件配置文件，也不会进 git。
- 线下任务存在本机 SQLite 里，**与你登录的禅道账号绑定**：换账号后只看得到自己的任务。
- 想彻底清空：删掉上面那个数据目录即可（或用面板里的「退出登录」清凭据）。

## 四、升级

```bash
# 装新版本（直接覆盖）
dsh plugin --profile web add ./workspace-dsh-personal-workbench-<新版本>.tgz
# 重启 dsh web
```

数据库有版本迁移机制，升级时会**自动备份**（同目录下 `workbench.db.backup-<时间>`），
老任务不会丢。若新版库版本高于插件支持的版本，插件会明确报错而不是静默损坏数据。

## 五、常见问题

**装完左侧栏没有「个人工作台」**
→ 忘了重启。插件代码改动需要重启 `dsh web` 才加载。
→ 或 `dsh --profile web --dump-config` 里没有该层，说明装到了别的 profile。

**提示需要 Node ≥ 24**
→ 升级 Node。`node -v` 看一下版本。

**安装被拒绝，说 DSH 版本不满足**
→ 你的 DSH 太新或太旧。`engines.dsh` 限定在 `>=0.2.2-rc.5 <0.4.0-0`（0.2.x 与 0.3.x 均可）。

**页面能开但列表空、报 401**
→ 禅道凭据没填或已失效，点右上角「设置」重填并保存。

**禅道地址怎么填**
→ 填到 `api.php/v2` 为止，例如 `http://zentao.example.com/biz/api.php/v2`。
   只填到主机名也行，插件会自己探测补全。

## 六、给维护者：如何打这个包

```bash
cd <插件仓库>

npm test              # 557 项单测必须全绿
npm run pack:check    # 形状自检：凭据 / 文件清单 / 路径 / 任务 ID 形态
npm run pack:audit    # 内容反查：拿本机真实数据搜包（只有作者机器上有数据）
pnpm pack             # 产出 workspace-dsh-personal-workbench-<version>.tgz
```

> ⚠️ **顺序很重要**：`pack:audit` 审计的是**磁盘上已有的 tgz**。
> 所以要么在 `pnpm pack` **之后**再跑一次 `pack:audit`，
> 要么先 `pnpm pack` 一次、再改代码、再打包——两种情况下都必须
> **对最终要发出去的那个 tgz 跑过 `pack:audit`**。

### 两道检查的分工（互补，都不能省）

| 命令 | 检查什么 | 能发现 | 发现不了 |
|---|---|---|---|
| `pack:check` | **形状**：文件清单、凭据形态、本机路径、任务 ID 形态 | 任何机器上都可复现，无需个人数据 | 形态未知的泄漏（如一句真实需求标题） |
| `pack:audit` | **内容**：拿本机真实数据当指纹逐条搜包 | 自由文本/身份/凭据等**实际存在**的泄漏 | 在没有你数据的机器上跑不出结果（正常） |

`npm run pack:check` 会做两件事：

1. 读 `npm pack --dry-run --json` 的**真实**文件清单 + 扫描包目录本身，
   发现 `account.json` / `*.db` / `.env` / `tmp-zt/` / `node_modules` 等直接报错；
2. 检查将进包的文件内容里有没有 `zentaosid=` / `za=`/`zp=`（真实会话 Cookie）、
   密码字面量、作者本机绝对路径（含 `C:\Users\<真实用户名>` 这类用户目录），
   以及**真实线下任务 ID**（`off_<base36>_<4位>`）。

> ⚠️ 自从插件引入网页端 Cookie（作用域端点用，见 README「作用域取数」），
> `za`/`zp` 与密码同存 `account.json`，所以第 2 条的内容扫描是**必需**的，
> 不是可选加固。

### `npm run pack:audit` 怎么工作

它把**你本机**的数据当作"绝不允许出现在包里"的指纹，逐条去搜 tgz：

- 凭据：密码、`baseUrl`、主机名、`zentaosid` / `za` / `zp`
- 业务数据：线下任务的 `id`/标题/描述/负责人、任务历史备注、
  需求台账的 `story_id`/`dimensions`、任务关联的 `ref_id`、
  以及 DSH 会话关联的 `session_id` / `workspace_id`

**两级扫描**：不只扫 tgz，也扫**整个工作副本**。
因为"不进包 ≠ 可以写"——`docs/` 和 `scripts/` 都不进包，但它们会进版本库、
会被 clone、会被分享。写这一节时修复动作本身就两次把真实值写进了
`docs/` 和脚本样例，只扫包的检查完全发现不了。

**检查什么不会误报：**

- **按列分类，不按值猜**。`status`/`action`/`reason` 这类列存的是领域枚举
  （`create`/`closed`/`active`…），插件自己源码里当然也有这些词——
  上一版把 6 字符以上的值全当指纹，结果 213 条命中**全是噪声**，
  真实命中会被淹掉。所以只有承载自由文本/身份的列才当指纹。
- **纯日期不算指纹**。`2026-11-26` 这种既无区分度，又和文档/测试夹具里的
  示例日期天然重合。
- **排除产物与数据文件**（`*.tgz`、`*.db`）。故意保留的那个坏包本来就含泄漏内容，
  它不该让检查失败。
- **输出强制脱敏**。`--verbose` 只打印长度、不打印内容；
  第一版明文打印了密码和 `zp`，**审计工具自己成了泄漏源**。
- **纯 Node 解析 tgz**（`node:zlib` + 自带 tar 解析），不依赖外部 `tar` 命令，
  也不靠 `npm pack --dry-run` 推断——审计的必须是**真包**。
- **数据目录解析与 `index.js` 一致**（`DSH_WORKBENCH_DATA_DIR` >
  `DSH_HOME/dsh-zentao-panel` > profile 兜底），避免两处漂移。
- 在没有你数据的机器上跑，它会明说"无数据可查"并**以 0 退出**——
  "查不了"和"查过没问题"必须能区分开。

> 📌 「真实线下任务 ID」这条规则是**一次实际泄漏之后补的**，不是预防性加固：
> 交付前审计发现 `lib/workbench-store.mjs` 的一句注释里写着作者本机某条真实任务的
> 具体 id，而当时的自检**只认凭据与路径形状，不认识业务数据**，因此完全没反应——
> 包已打好，等于把一条真实任务 id 分发了出去。
> 修复后该规则在 `test/pack-check-data.test.mjs` 里固化：正例必拦、占位/模板写法不误伤。
>
> 教训：**"自检通过"只等于"自检覆盖到的部分没问题"**。文件清单、凭据、路径都能自动查，
> 但"这段注释里有没有我自己的业务数据"当时没有任何机制在管——
> 那次是**人工**拿数据库里的 id 去反查才发现的。
>
> 「人工」不是机制：下次换成一条真实需求标题、一个同事姓名，同样的漏检会重演。
> 所以已经把它固化成命令（`npm run pack:audit`）——**别再依赖"想起来查一下"**。

**改版本号的地方**：`package.json` 的 `version`。tgz 文件名由它决定。

### 公网发布（npm）

包名已改为 **`@lingxiao-daniel/dsh-personal-workbench`**（`@lingxiao-daniel` 是
本仓库作者在 npm 上的用户名，scope 随账号自动拥有，无需额外申请）。

包名必须与下面几处**完全一致**，否则 Client 半边会**静默不加载**（不报错、
只是面板不出来）：

| 位置 | 内容 |
|---|---|
| `package.json` | `"name"` |
| `client.js` 顶部 | `window.__ModuleLoader__.load({ id: ... })` |
| `cordis.patch.yml` | `name:` |
| `test/client-smoke.test.mjs` | 对该 id 的断言 |

#### 发布步骤

```bash
# 1. 登录（镜像不能发布，必须显式指定官方源）
npm login --registry=https://registry.npmjs.org
npm whoami --registry=https://registry.npmjs.org   # 应打印你的用户名

# 2. 发布（package.json 的 publishConfig 已写死 access=public 与官方源，
#    所以无需 --access public，也不会因默认镜像而失败）
npm publish

# 3. 验证
npm view @lingxiao-daniel/dsh-personal-workbench version --registry=https://registry.npmjs.org
```

> ⚠️ **版本号发布后不可覆盖**：已发布的 `0.1.4` 不能再发，改动必须升号。
> ⚠️ 本机默认 registry 是 npmmirror（**只读镜像**），不显式指定官方源会发布失败。
> `package.json` 已声明 `publishConfig.registry`，所以 `npm publish` 会自动走官方源。
>
> `package.json` 里**没有** `private: true`（本包从一开始就没有这个字段）。

#### 市场索引会自动跟随

`dsh-plugin-market` 的上游探测脚本会读仓库 `package.json` 的 `name`，去 registry
查该包是否存在、`repository` 是否指向本仓库；匹配就写入 `npm` / `version` 字段。
**无需手写或提 PR 补 `npm` 字段**，发布后等下一个 nightly 即可。
