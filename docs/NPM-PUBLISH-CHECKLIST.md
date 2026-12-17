# 发布到 npm 的改动清单

**目的**：让市场索引能自动跟随新版本。
**背景**：git 源条目受解析缓存冻结（详见 [issue #2](https://github.com/realguan/dsh-plugin-market/issues/2)）；npm 源由 packument 决定版本，**不走这个缓存**。

**结论先行**：全部机制已查证（下面每条都有代码出处）。改动量不大，但包含**一次会中断本机现有安装的变更**。

---

## 前置：包名选择（已核实 registry）

| 候选 | npm registry 状态 | 结论 |
|---|---|---|
| `dsh-personal-workbench` | ❌ 已被 `xuanqing` 占用（0.8.3） | 不可用 |
| `dsh-test-workbench` | ❌ 已被 `lucifer123` 占用（0.1.0） | 不可用 |
| **`dsh-personal-workbench-zentao`** | ✅ **未被占用** | **推荐**（与仓库名一致） |
| `@lingxiao-daniel/dsh-personal-workbench` | `@lingxiao-daniel` scope 已存在 | 备选（scoped，更不易被抢注） |

> 无 scope 的名字更容易被他人抢注；若在意长期归属，选 scoped 版本。

---

## ✅ 好消息：上游会自动发现（已查证）

**不需要手写或提 PR 补 `npm` 字段。** 上游 `scripts/probe-npm.mjs` 会：

```js
// L123-127
const pkg = await fetchJson(`https://raw.githubusercontent.com/${repo}/HEAD/package.json`)
const declaredName = pkg.name                                    // ← 读你仓库的 package.json
const name = publishedNpmName(repoPath, declaredName)
const meta = await fetchJson(`https://registry.npmjs.org/${name}`)  // ← 去 registry 查
// L134-142：验证 registry 里的 repository 字段指向本仓库后，写入 npm + version
```

而且对 `npm: null` 的条目有**每日复查**：

```js
// L45 + L70
const RECHECK_DAYS = Number(process.env.PROBE_RECHECK_DAYS ?? 1)
const needsFullProbe = (entry) =>
  ... || (entry.npm === null && ageDays(entry) > RECHECK_DAYS)
```

**所以：`npm publish` 之后，上游下一个 nightly 就会自动写入 `npm`/`version` → 缓存 key 变化 → 索引更新。** 无需人工干预。

**一个必须满足的条件**（L134）：registry 里该包的 `repository` 字段必须指向你的仓库。你的 `package.json` 已有 `repository`，但**要确认它是 `https://github.com/lingxiao-daniel/dsh-personal-workbench-zentao` 形式**（当前是 `git+https://...git`，需确认 registry 归一化后能匹配）。

---

## 一、代码与配置改动

### 1. `package.json`

```jsonc
{
  "name": "dsh-personal-workbench-zentao",   // ← 改
  "version": "0.1.4",                        // ← 改（npm 不允许覆盖已发布版本）
  "repository": {                             // ← 确认能被 registry 归一化为仓库链接
    "type": "git",
    "url": "git+https://github.com/lingxiao-daniel/dsh-personal-workbench-zentao.git"
  },
  "files": [ ... ]                            // ✅ 已正确（16 文件，不含 test/scripts/docs）
}
```

**若用 scoped 包名**，需加 `"publishConfig": { "access": "public" }`。
**确认没有** `"private": true`（当前无此字段，OK）。

### 2. `client.js:8` —— **硬约束，最易漏**

```js
id: '@workspace/dsh-personal-workbench',   // ← 必须与 package.json 的 name 完全一致
```

不一致 → DSH 找不到模块 → **插件静默不加载**。

### 3. `cordis.patch.yml:6`

```yaml
name: '@workspace/dsh-personal-workbench'   # ← 改
```

### 4. `test/client-smoke.test.mjs:32`

```js
assert.equal(loaded.id, '@workspace/dsh-personal-workbench')   // ← 改，否则测试失败
```

### 5. 文档中的用户命令（4 处）

```
README.md:239        dsh plugin --profile web remove @workspace/...
README.en.md:261     （同上）
DISTRIBUTION.md:29   （安装验证说明）
DISTRIBUTION.md:43   （卸载命令）
DISTRIBUTION.md:177  "本包名...不适合发布到公网 npm" —— 删除或改写
```

### 6. `DISTRIBUTION.md` —— 新增 npm 发布章节

补充：`npm publish` 步骤、版本号不可覆盖的约束、以及"市场自动发现"的说明。

> **不改**：`docs/` 下引用旧包名的历史文档（`ANALYSIS-REPORT.html`、`ARCHITECTURE-REVIEW.md` 等）——那是当时状态的记录。
> `docs/REMAINING-ITEMS-ASSESSMENT.md:132-143` 那节应标注"已完成"。

---

## 二、npm 侧动作（需你操作）

```bash
npm login                 # 你的凭据
npm publish               # files 白名单已配好，只打包 16 个文件
```

scoped 包首次发布需 `--access public`。

> ⚠️ **版本号从此不可覆盖**。之前"0.1.2 内容变 5 次"的做法必须停止——每次改动都要升号。

---

## 三、会中断现有安装（提前知晓）

profile 当前依赖是 `file:E:/works/DSH/demo/personal-workbench`，包名一变：

| 影响 | 说明 |
|---|---|
| 旧包名从 `node_modules` 消失 | DSH 找不到插件 |
| **junction 可能又变回实体拷贝** | **正是今天故障的根因** |
| 需清理 3 处本机引用 | profile 的 `package.json`、`cordis.patch.yml`、`node_modules/@workspace/` |

**重装时务必用 junction**（别用 `pnpm install`，它会拷贝）：

```powershell
Remove-Item "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@workspace\dsh-personal-workbench" -Recurse -Force
New-Item -ItemType Junction `
  -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\<新scope>\<新包名>" `
  -Target "<本仓库检出的绝对路径>"
# 再同步 profile 的 package.json 依赖项与 cordis.patch.yml
```

---

## 四、执行顺序

```
1. 决定包名
2. 改代码 6 处 + 升版本 0.1.4
3. npm test（547 项应全绿）+ pack:check
4. npm login && npm publish
5. 重装本机 profile（用 junction）
6. 等上游 nightly（每天 02:23 UTC / 北京 10:23）探测到 → 写 npm 字段 → 索引更新
```

**不需要提 PR 补 `npm` 字段**（上游自动发现）。

---

## 五、仍需你确认的 2 点

1. **registry 归一化后的 repository 是否匹配**：`probe-npm.mjs` L134 用
   `repoField.toLowerCase().includes(repo.toLowerCase())` 判断链接。你当前的
   `git+https://github.com/...git` 归一化后应包含 `lingxiao-daniel/dsh-personal-workbench-zentao`，
   但**我没有实际发布后验证过**。
2. **profile 重装后的 junction 是否会被 DSH 自身改动**：今天它从 junction 变成了实体拷贝，
   **我没查清是什么操作导致的**（可能是某次 `pnpm install`）。重装后需留意。

---

## 六、成本与收益

| | |
|---|---|
| **改动量** | 6 个文件、约 10 处文本 + 1 次发布 |
| **风险** | 中（中断本机安装；版本号从此不可覆盖） |
| **收益** | 市场索引自动跟随新版本，彻底绕开缓存冻结 |
| **替代** | 等 issue #2 被采纳，或接受现状（用户装到 0.1.1，功能可用） |
