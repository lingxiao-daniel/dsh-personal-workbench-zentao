/**
 * 共享工具：为「大产品」类只读探针**动态解析**目标产品，不硬编码任何真实 id。
 *
 * 为什么需要它（不是洁癖）：
 * ---------------------------------------------------------------------------
 * 本仓库是**公开**的。探针脚本会进版本库，所以脚本里出现 `const BIG = 63`
 * 等于把一个真实禅道产品编号写进公开仓库——和文档里写真实产品名是同一种泄漏。
 * 已有的 22 个探针脚本全部只从 `loadSavedAccount()` 动态取账号、不写死业务 id，
 * 这是一条**既有约定**，新脚本必须遵守。
 *
 * 按"最大作用域"自动挑选，还有额外好处：探针在**任何**实例上都能跑，
 * 而不只在作者机器上有意义（否则换个人跑就是查了个不存在的产品）。
 *
 * 全是只读请求。
 */

/**
 * 选出一个"够大"的产品用于分页/性能验证。
 *
 * 选择依据是 `pager.recTotal`（缺陷总数），而不是产品 id 或名字——
 * 后者都是真实业务标识，前者只是个计数。
 *
 * @param {object} client - ZentaoClient 实例（已 ensureSession + products 可用）。
 * @param {{status?: string, minTotal?: number}} [options] - 筛选条件。
 * @returns {Promise<{id: number, name: string, recTotal: number}>}
 */
export async function pickLargestProduct(client, options = {}) {
  const status = options.status ?? 'all'
  const minTotal = Number(options.minTotal ?? 1)
  const products = await client.products()

  let best = null
  for (const product of products) {
    // 只读一次分页元信息：limit=1 就够拿到 recTotal，不必下载全部条目。
    let recTotal = 0
    try {
      const res = await client.bugs(product.id, status, 1, 1)
      recTotal = Number(res?.pager?.recTotal ?? 0)
    } catch {
      continue
    }
    if (best === null || recTotal > best.recTotal) {
      best = { id: Number(product.id), name: String(product.name ?? ''), recTotal }
    }
  }
  if (best === null) throw new Error('没有可用的产品（产品或缺陷接口都取不到）')
  if (best.recTotal < minTotal) {
    // 如实报告：实例里没有达到预期规模的产品，探针的结论会不成立。
    // 这种情况下**不该静默继续**——否则"没验成"会被读成"验过了没问题"。
    throw new Error(
      `最大的产品作用域内只有 ${best.recTotal} 条，低于探针需要的 ${minTotal} 条；`
      + '本实例无法复现该规模，结论不成立。',
    )
  }
  return best
}

/**
 * 允许用环境变量覆盖目标产品，便于在特定实例上复现。
 * 默认不设时走自动挑选。
 *
 * @returns {number|null} 显式指定的产品 id，或 null。
 */
export function targetProductFromEnv() {
  const raw = process.env.ZT_PROBE_PRODUCT_ID
  if (raw === undefined || String(raw).trim() === '') return null
  const id = Number(raw)
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error(`ZT_PROBE_PRODUCT_ID 不是合法产品编号：${raw}`)
  }
  return id
}
