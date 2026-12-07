/**
 * 只读探针：验证「会话状态联动」所依赖的 DSH 客户端服务是否存在、形状是否一致。
 *
 * 背景（见 docs/OPTIMIZATION-PLAN.md 的 V1/V2）：
 *   我们计划借鉴 ZenPilot 的「AI 会话实时联动」——把 DSH 会话的运行态
 *   （处理中 / 等你决策 / 待你验收…）映射到禅道卡片上。
 *   ZenPilot 的实现依赖 `ctx.get('sessions')` 与 `ctx.get('workspaces')`。
 *
 *   但那两个服务的形状是**从 ZenPilot 源码读到的**，未必与本机 DSH 一致。
 *   本探针在**真实浏览器里**读活对象，给出确定答案。
 *
 * 用法：
 *   在 DSH Web 页面的控制台（或经 bsk evaluate）执行本文件内容。
 *   也可作为说明文档，供手工核对。
 *
 * ⚠️ 只有在**已认证的 DSH 页面**上才有效。裸打开 http://127.0.0.1:3080
 *    会返回 "dsh web authentication required"。
 */

// ---------- V1: sessions / workspaces 服务是否存在 ----------

/** 尽力从模块加载器或 React 树里取服务。这里用 DSH 客户端暴露的查找入口。 */
function probeServices() {
  const out = { sessions: null, workspaces: null, notes: [] }

  // DSH 客户端插件通过 ctx.get(name) 取服务；页面里没有全局 ctx，
  // 但已装载的插件实例通常可从模块加载器或调试入口拿到。
  // 这里只报告"能否拿到"，不猜具体持有者。
  try {
    if (typeof window.__ModuleLoader__?.getService === 'function') {
      out.sessions = window.__ModuleLoader__.getService('sessions')
      out.workspaces = window.__ModuleLoader__.getService('workspaces')
    } else {
      out.notes.push('window.__ModuleLoader__.getService 不存在 → 需从插件 ctx 内取')
    }
  } catch (e) {
    out.notes.push('取服务失败: ' + e.message)
  }
  return out
}

// ---------- 在插件 ctx 内应跑的检查（真正的验证代码） ----------

/**
 * 把这段放进我们插件的 apply(ctx)（或任意 ctx.effect 内）执行一次，
 * 即可回答 V1/V2 的全部问题。**只读**，不修改任何状态。
 */
export function inspectSessionServices(ctx) {
  const report = {}

  // --- V1: 服务是否存在 ---
  const sessions = (() => { try { return ctx.get('sessions') } catch { return undefined } })()
  const workspaces = (() => { try { return ctx.get('workspaces') } catch { return undefined } })()
  report.sessionsExists = sessions !== undefined
  report.workspacesExists = workspaces !== undefined

  // --- V1: 快照入口是否可用（ZenPilot 用的是 list.getSnapshot） ---
  if (sessions) {
    report.sessionsKeys = Object.keys(sessions)
    report.hasList = typeof sessions.list === 'object' && sessions.list !== null
    report.hasListGetSnapshot = typeof sessions.list?.getSnapshot === 'function'
    report.hasSubscribe = typeof sessions.list?.subscribe === 'function'

    if (report.hasListGetSnapshot) {
      const snap = sessions.list.getSnapshot()
      report.snapshotKeys = snap ? Object.keys(snap) : null
      report.hasById = Boolean(snap?.byId)
      report.hasIds = Array.isArray(snap?.ids)
      report.sessionCount = snap?.byId ? Object.keys(snap.byId).length : 0

      // --- V2: 当前会话判定（ZenPilot 用 retainedBy.mainView） ---
      const first = snap?.byId ? Object.values(snap.byId)[0] : null
      report.rowKeys = first ? Object.keys(first) : null
      report.hasRetainedBy = Boolean(first && first.retainedBy)
      report.retainedByShape = first?.retainedBy ?? null
      report.hasMainView = Object.values(snap?.byId ?? {}).some(
        (r) => (r?.retainedBy?.mainView ?? 0) > 0,
      )
      // 当前会话：ZenPilot 优先 st.current
      report.hasCurrent = Object.hasOwn(snap ?? {}, 'current')
      report.current = snap?.current ?? null
    }
  }

  // --- 工作区形状 ---
  if (workspaces) {
    report.workspacesKeys = Object.keys(workspaces)
    report.workspacesHasList = typeof workspaces.list === 'object'
    if (typeof workspaces.list?.getSnapshot === 'function') {
      const ws = workspaces.list.getSnapshot()
      report.workspacesSnapshotKeys = ws ? Object.keys(ws) : null
      const items = ws?.items ?? []
      report.workspaceCount = Array.isArray(items) ? items.length : 0
      const w0 = Array.isArray(items) ? items[0] : null
      report.workspaceRowKeys = w0 ? Object.keys(w0) : null
      report.hasSessionIds = Array.isArray(w0?.sessionIds)
    }
  }

  return report
}

// 浏览器控制台直接可用时：
if (typeof globalThis !== 'undefined' && typeof document !== 'undefined') {
  globalThis.__zenpilotProbe = { probeServices, inspectSessionServices }
}
