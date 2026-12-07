# 面板遮挡对话窗口：成因分析与方案评估

> 用户现象：**打开「个人工作台」后，其他任务（对话）窗口就不可见了。**
> 期望：要么同一窗口内同时展示，要么让工作台以独立窗口打开。
>
> 本文只做**分析评估**，未改动任何代码。

---

## 一、结论先行

**这不是我们插件的 bug，而是 DSH 的 `main` 槽位设计如此。**

`main` 是 **keyed（键控）槽位**——同一时刻**只渲染一个** entry；选中某个面板，就等于把对话视图**整个替换掉**。所有面板类插件（插件管理、定时任务、上下文、看板……）行为完全一致。

**因此"同窗口并存"在当前插槽体系下做不到**（除非改 DSH 本身），但有**两条可行路线**，且都有官方插件先例：

| 方案 | 可行性 | 改动量 | 效果 |
|---|---|---|---|
| **A. 浮层窗口**（`shell.overlay`） | ✅ 高 | 中 | 工作台以可拖动/可关闭的浮层打开，**对话仍然可见** |
| **B. 右侧栏**（`rightbar`） | ⚠️ 低 | 大 | 该槽位是文件/编辑器侧栏，非通用面板宿主 |
| **C. 真·独立窗口** | ❌ 不可行 | — | Web 端无多窗口 API；Desktop 端无插件级开窗接口 |

**推荐 A**，理由见第五节。

---

## 二、成因：DSH 的 main 槽位机制（实测）

### 2.1 `main` 是 keyed 槽位

layout 插件注册根插槽时明确声明：

```js
// dsh-client-ui-layout/lib/client.js
children: {
  "sidebar":        { kind: "single", scope: "root" },
  "main":           { kind: "keyed",  scope: "root" },   // ← 键控：只渲染一个
  "rightbar":       { kind: "single", scope: "root" },
  "shell.bottom":   { kind: "single", scope: "root" },
  "shell.overlay":  { kind: "list",   scope: "root" },   // ← 列表：可多个并存
  "shell.leading":  { kind: "single", scope: "root" },
}
```

### 2.2 渲染时用 `entryKey` 二选一

```js
function MainPanel({ usePanelInfo, renderSlot }) {
  const panelId = usePanelInfo(info => info.activePanelId)
  return renderSlot("main", {}, { entryKey: panelId ?? "conversation" })  // ← 关键
}
```

- `activePanelId === null` → `entryKey = "conversation"` → 显示对话
- `activePanelId = "personal-workbench"` → `entryKey = "personal-workbench"` → **显示工作台，对话被替换**

### 2.3 对话面板的 key 就是 `conversation`

实测 conversation 插件的注册：

```js
slots.register({ name: "main.conversation", children: {...} }, ConversationRoot)
```

**所以 `main` 里永远只有"一个"面板可见**——这正是用户看到的现象。

### 2.4 我们插件的注册（符合规范，无错）

```js
// client.js:7122-7123
ctx.slots.inject('main', () =>
  ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(ZentaoPanel, { t })))
```

`PANEL_ID = 'personal-workbench'` 作为 key 注册进 `main` —— **用法完全正确**，是 DSH 的既定交互。

---

## 三、方案 A：浮层窗口（`shell.overlay`）

### 3.1 机制（实测）

```js
const overlays = useMemo(() => renderSlot("shell.overlay", {}), [renderSlot])
// 与 main 各自独立渲染，互不替换
```

CSS（实测）：

```css
.pI_x6G_overlayLayer { z-index: 20; pointer-events: none; position: absolute; inset: 0 }
.pI_x6G_overlayLayer > * { pointer-events: auto }
```

- `position: absolute; inset: 0` → 覆盖整个应用区域，可自由定位子元素
- `pointer-events: none` + 子元素 `auto` → **空白处点击穿透**（不会挡住对话操作）
- `z-index: 20` → 在主体之上

**这正好是一个"浮动窗口层"的语义。**

### 3.2 官方先例：schedule 与 plugin-manager 同时用三者

实测两个官方插件：

| 插件 | main | shell.overlay | sidebar.panellist |
|---|---|---|---|
| `dsh-client-ui-schedule` | ✅ | ✅ | ✅ |
| `dsh-client-ui-plugin-manager` | ✅ | ✅ | ✅ |

它们的用法（schedule 为例）：

```js
yield ctx.slots.inject(`shell.overlay`, () => ctx.slots.register(
  { name: 'shell.overlay', id: 'schedule.delete-toast', locale: MANAGER_NS,
    inject: () => ({ hooks: deleteToast.hooks, dismiss: deleteToast.dismiss }) },
  ScheduleDeleteToast))
```

**说明"保留 main 面板 + 叠加浮层"是被官方实践认可的组合。** 不过要注意：它们用 overlay 做的是**轻量 toast**，而我们要做的是**大尺寸可交互面板**——机制相同，但对布局与生命周期的要求更高。

### 3.3 可用的布局服务

layout 作为服务暴露，插件可取用：

```js
ctx.reflect.provide('layout', layout)          // 提供方
ctx.layout.panelInfo                            // 消费方（实测有插件在用）
ctx.layout.toggleSidebar()                      // 实测有插件在用
```

`LayoutController` 方法：`selectPanel(panelId)`、`beginNavigation()`、`dispose()`，以及 `hasMainPanel(id)`。

**这意味着浮层方案可以主动 `selectPanel(null)` 回到对话**，或读取 `panelInfo.activePanelId` 决定是否显示浮层。

### 3.4 实现要点（若采纳）

| 项 | 做法 |
|---|---|
| 入口 | 侧栏图标点击时**不再 `selectPanel`**，而是切换浮层可见性 |
| 尺寸/位置 | 自行用 `position: fixed` + 可拖动标题栏（overlay 已 `inset:0`，子元素可自由定位） |
| 关闭 | 显式关闭按钮 + Esc；关闭后不改变 `activePanelId`（对话状态完好） |
| 点击穿透 | 外层保持 `pointer-events:none`，只在"窗口"本体上设 `auto` |
| 状态 | 现有 `ZentaoPanel` 组件几乎可原样复用（它已是自包含的） |
| 响应式 | 窄屏（<768px）建议退化为全屏浮层，避免"窗口比屏幕大" |

---

## 四、方案 B / C 为何不推荐

### B. 右侧栏（`rightbar`）

- 它是 **`single` 槽位**，且已被 `@deepseek-ai/dsh-client-ui-sidebar-right` 占用（实测）
- 从该插件实测特征看（`tabs` 82 次、`close` 165 次、`sidebarPersistence` 5 次），它是**面向文件/编辑器视图的专用侧栏**，不是通用面板宿主
- 要复用它需要**替换或协作**该插件，属于侵入式改动，且会与用户已有的编辑器侧栏冲突

**结论：不可行。**

### C. 真·独立窗口

- **Web 端**：插件运行在页面内，没有创建独立浏览器窗口的 API（`window.open` 会脱离 DSH 的 React 上下文与主题/locale 体系，且槽位机制无法跨窗口）
- **Desktop 端**：DSH 的客户端插件同样运行在渲染进程内，**没有提供插件级开窗接口**（实测 `main/rightbar/shell.*` 全部是页内槽位）
- 文档 `references/practices.md` 也明确：**不要把页面渲染到 iframe**（会丢失主题与 locale）

**结论：不可行。**

---

## 五、推荐与取舍

### 推荐：方案 A（浮层窗口），且保留现有 main 面板

**理由**：

1. **直接解决用户痛点**——工作台打开时对话仍可见、可操作
2. **有官方先例**（schedule / plugin-manager 同时用 main + overlay）
3. **复用成本低**——`ZentaoPanel` 是自包含组件，浮层里可直接挂载
4. **可渐进**——先加浮层入口，`main` 面板保留不动；用户可自行选择用哪种

### 需要权衡的三点（诚实说明）

| 取舍 | 说明 |
|---|---|
| **浮层会遮挡部分内容** | 与"完全并存"不同，浮层是**覆盖**在对话之上。用户可拖动/调整大小，但小屏下仍会挡住不少内容 |
| **两套入口的状态一致性** | 若 main 与浮层都渲染 `ZentaoPanel`，需确保同一时刻只有一个实例在跑数据（否则重复请求）。建议：**浮层打开时禁用 main 入口**，或共享同一份数据源 |
| **拖动/缩放要自己写** | DSH 没有为 overlay 提供窗口管理器，标题栏拖动、边界约束、位置持久化都需自行实现（约 100~200 行） |

### 建议的落地顺序

1. **第一步**：把工作台改为**浮层**（替代 main 注册），验证交互是否满意
2. **第二步**：若满意，加"固定到主区域"开关，保留两种模式
3. **第三步**（可选）：位置/尺寸持久化到 localStorage（与现有 `VIEW` 记忆同机制）

---

## 六、待确认项

以下我**未能确定**，动手前需先验证：

1. **`shell.overlay` 里能否正常使用 DSH 的主题变量与 locale** —— 从机制看应该可以（同一 React 树），但**未实测**。
2. **浮层与 `main` 面板同时挂载 `ZentaoPanel` 是否会造成重复轮询** —— 取决于是否共用数据源，需设计时处理。
3. **窗口缩放/移动端行为** —— overlay 是 `inset:0` 的绝对定位层，窄屏需要额外适配，**未实测**。
4. **Esc/焦点管理** —— overlay 层的键盘事件与对话输入框可能冲突，需处理。

---

## 附录：实测方法

全部结论来自读取本机 DSH 安装源码：

- `@deepseek-ai/dsh-client-ui-layout`：根插槽声明、`MainPanel` 渲染、overlay CSS、`LayoutController` API
- `@deepseek-ai/dsh-client-ui-conversation`：`main.conversation` 注册
- `@deepseek-ai/dsh-client-ui-schedule`、`-plugin-manager`：main + overlay 并用的官方先例
- `@deepseek-ai/dsh-client-ui-sidebar-right`：rightbar 的实际用途

未使用浏览器实测渲染效果——**上述机制结论基于源码，视觉/交互表现仍需在页面上验证**。
