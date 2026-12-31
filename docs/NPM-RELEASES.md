# npm 发布记录

每次 `npm publish` 在这里追加一行。**版本号一经发布不可覆盖**，改动必须升号。

| 版本 | 发布时间（本地） | 包名 | shasum | 备注 |
|---|---|---|---|---|
| 0.1.7 | 2026-12-31 17:02 | `@lingxiao-daniel/dsh-personal-workbench` | `ed4a75c084d931d5db5c922c980cc38d07ee12e7` | 适配 DSH 0.4 存储域 v3 |
| 0.1.6 | 2026-12-31 10:10 | `@lingxiao-daniel/dsh-personal-workbench` | `d1543cea2fa7e7319da5423f1d2d33a834afa1c6` | 转会话图片落盘 + 目录浏览器跨盘 |
| 0.1.5 | 2026-12-30 17:06 | `@lingxiao-daniel/dsh-personal-workbench` | `1b045aa1d4651cbb445f84f03a14fd1c1db42642` | 缺陷详情截图可点开放大 |
| 0.1.4 | 2026-12-18 约 10:46 | `@lingxiao-daniel/dsh-personal-workbench` | `6ef9b7a76c0c866c0075b43c76e0a8774318b18c` | 首次公开发布 |

## 0.1.7（适配 DSH 0.4 工作区存储域 v3）

- **触发**：DSH Desktop 升 0.4.0-rc.1 后插件被 `incompatible-version` 拒载，
  左侧栏「个人工作台」入口整块消失。
- **根因 1**：`engines.dsh` 旧上界 `<0.4.0-0` 挡住 0.4 线。
  → 改 `^0.4.0-rc.1`（下界精确拷运行版本含 prerelease，includePrerelease
  参与匹配：放行 0.4.0-rc.1/0.4.0/0.4.x，挡住 0.3 与 0.5）。
- **根因 2**：0.4 workspace 存储域 v3 移除 `Workspace.path` 与 `Workspace.status()`。
  → 新增 `workspaceMainDirectory()`：主目录 =
  `registry.environments.mainDirectory(defaultEnvironmentId)`；
  `missing` 改为 fs `access` 探测该主目录；POST /workspaces 同步。
- **回归测试**：新增两条（禁 `workspace.status()`/`workspace.path` 回流；
  engines 范围放行 0.4 挡 0.3/0.5）。
- **scripts/verify-engines.mjs**：支持 `--runtime` / `--desktop` /
  `DSH_RUNTIME_VERSION`，打印版本来源；npm 全局残留旧版会显式提示。
- **测试**：594 项全绿 + 1 项环境性跳过（tgz 解析器，仓库无 tgz）。
- **发布方式**：先 `npm pack` 出 tgz → `pack-audit` 审**同一个 tgz**（16 文件、
  254 kB、9 条本机指纹反查通过）→ `npm publish <tgz>`，审过的即发出的。


## 0.1.6（转会话图片落盘 + 目录浏览器跨盘）

- **内容 1**：「转为会话」创建会话前，Host 把缺陷图片/附件用禅道 token
  下载写到**所选工作区** `.dsh-zentao/bug-<id>/`，提示词末尾追加
  `![截图](<路径>)` 清单；导出失败**不阻断创建**。
- **内容 2**：目录浏览器新增盘符行 + 手动路径跳转（Host `GET /api/drives`
  探测 `A:\`..`Z:\`），修掉只能从宿主 home 起步的跨盘限制；盘符高亮改
  盘根前缀判断；错误提示本地化（`dirBadPath`）；`truncated` 不再静默。
- **最关键的坑**：图片路径里的反斜杠会被 CommonMark 转义吃掉
  （`.dsh-zentao` 的 `\.` 恰好是合法转义，**100% 命中**，micromark 实证）。
  修法 `markdownImageTarget()`：反斜杠转正斜杠 + `<…>` 尖括号包裹
  （含空格路径的裸目标整条语法失效，也是实证）。
- **发布自查新增拦截面**：本次新增的注释/测试夹具/文档里带了作者本机
  真实用户名与绝对路径（17 处），`pack:check` 与 `presubmit-scan` 均拦下；
  全部改为占位写法，测试里 profile 路径改**运行时推导**不硬编码。
  测试里用 DSH 同源 micromark 实证解析的能力保留（环境变量 + 家目录拼接）。
- **测试**：593 项全绿（较 0.1.5 新增 25 项：`test/bug-assets.test.mjs` 8 项、
  `test/session-assets.test.mjs` 17 项）。

## 0.1.5（详情截图放大）

- **内容**：缺陷/任务/需求详情弹框里的截图（重现步骤、动态评论、图片附件）
  点击后全屏放大预览（`ImageLightbox` 浮层），Esc / 点遮罩 / ✕ 关闭。
- **根因**：面板跑在 DSH 内嵌 webview 里，原来截图包在 `<a target="_blank">`
  中没有去处，点击毫无反应。
- **细节**：浮层 Esc 走捕获阶段（否则一次按键连详情一起关）；✕ 按钮避开
  DSH 窗口关闭钮的角落条带（`top:52`）。
- 另：**profile 安装方式曾退化为 npm 副本**（覆盖了 Junction），导致改源码
  不生效——已重建 Junction 直读源码。这与包本身无关，但排查时花了一轮。

## 0.1.4（首次发布）

- **内容**：16 个文件 / 247.7 kB（`index.js`、`client.js`、`lib/*.mjs` 6 个、
  `cordis.patch.yml`、`locale/{en,zh}.json`、`icon.svg`、`package.json`、
  `README.md`、`README.en.md`、`LICENSE`）
- **engines.dsh**：`>=0.2.2-rc.5 <0.4.0-0`（放行 0.2.x 与 0.3.x，挡住 0.4 线）
- **包含的修复**（此前都压在 0.1.3 一个版本号下）：
  - `1a5d207` DSH 0.3.0 升级后面板白屏（服务属性访问未防 inject 拒绝）
  - `da67906` 「转为会话」工作区标识字段传错（`id` ≠ `workspaceId`）
  - `8085158` 「转为会话」永久失效（服务句柄取用时机 + 双重静默）
- **`publishConfig`**：`{ "access": "public", "registry": "https://registry.npmjs.org" }`
  —— 前者免去每次带 `--access public`（scoped 包默认私有会报 402），
  后者防止发到本机默认的 `registry.npmmirror.com` 只读镜像。
- **安装**：`npm i @lingxiao-daniel/dsh-personal-workbench`

## 发布的坑（0.1.4 实录）

1. **默认 registry 是 npmmirror 镜像**，只读，发不出去 →
   已在 `publishConfig.registry` 写死官方源。
2. **账号开了 2FA，`npm publish` 报
   `E403 ... Two-factor authentication or granular access token with bypass 2fa enabled is required`**
   → 两条路：`npm publish --otp=<6位码>`，或用带 `Bypass 2FA` 的 Granular Access Token。
3. **`dry-run` 通过不代表能发**：dry-run 不写 registry，2FA 拒绝只在真实发布时暴露。
4. **发布成功后 `npm view` 可能仍返回 404**（CDN 传播延迟）。判定是否成功看两点：
   - 重复 publish 报 `E409 Cannot publish over previously staged version`
     （这条消息来自服务端，不是 npm CLI 文案 —— CLI 的对应文案是
     `You cannot publish over the previously published versions`）；
   - 用认证请求直查 packument 能拿到 `dist-tags.latest`。
5. **`cd` 到仓库目录要先确认真的切过去了**：在家目录下直接 `npm publish`
   会报 `ENOENT ... <家目录>\package.json`（找不到 package.json）。

## 发布 checklist（下次照做）

```powershell
cd <本仓库根目录>
npm test                 # 全绿
npm run pack:check       # 16 文件、无个人数据
npm run pack:audit       # 本机指纹反查（只有作者机器上有数据）
npm publish              # publishConfig 已写死官方源与 public
npm view @lingxiao-daniel/dsh-personal-workbench version --registry=https://registry.npmjs.org
```

> ⚠️ **凭据纪律**：`_authToken` 只放本机 `~/.npmrc`，绝不粘进聊天、文档、提交。
> 一旦外泄，必须去 https://www.npmjs.com/settings/lingxiao-daniel/tokens 删除该 token
> —— **只清本机文件不够**，token 字符串本身仍是有效凭据。
