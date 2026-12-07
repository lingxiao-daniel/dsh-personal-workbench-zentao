/**
 * HTTP 与文本处理的小工具。
 *
 * 这些函数原先散落在 index.js 里（与路由、客户端、归一化混在一个 3900 行的文件）。
 * 它们都是**无状态纯函数**，不依赖插件上下文、不读配置、不碰数据库，
 * 所以搬到 lib/ 下既不会改变行为，也让 index.js 少一层噪音。
 *
 * `extractStepImages` 没搬过来：它要拼 `IMAGE_PREFIX`（插件路由前缀），
 * 属于"知道本插件路由布局"的逻辑，留在 index.js 更合适。
 */

/** 本机回环地址集合（图片代理与本地接口只允许本机访问）。 */
export const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost'])

/**
 * 判断请求是否来自本机回环。
 *
 * ⚠️ 优先信任 socket 的真实远端地址；只有在拿不到时才回退到 `Host` 头。
 * `Host` 是**客户端可伪造**的，所以这一层只是纵深防御的一环——
 * 真正的门是调用方的 `connection.requestRejection`（Host/Origin 白名单 + 会话认证）。
 *
 * @param {any} req - Node 请求对象。
 * @returns {boolean} 允许访问时为 true。
 */
export function isLoopback(req) {
  const remote = req.socket?.remoteAddress ?? ''
  if (LOOPBACK_HOSTS.has(remote)) return true
  const host = String(req.headers.host ?? '').replace(/:\d+$/, '')
  return LOOPBACK_HOSTS.has(host)
}

/**
 * 写一个 JSON 响应。
 * @param {import('node:http').ServerResponse} res - HTTP 响应。
 * @param {number} status - 状态码。
 * @param {unknown} payload - 响应体。
 */
export function writeJson(res, status, payload) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify(payload))
}

/** 去掉 HTML 标签，把禅道富文本步骤转成纯文本（前端只渲染文本，不解析 HTML）。 */
export function stripHtml(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 用文件头判断是不是真的位图。
 * 只放行允许列表里的这几种，避免禅道返回登录页 HTML 或别的内容时被当成图片发给浏览器。
 * @param {Buffer} body - 响应体。
 * @returns {boolean} 是已知位图时为 true。
 */
export function looksLikeImage(body) {
  if (!Buffer.isBuffer(body) || body.byteLength < 12) return false
  const b = body
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true // JPEG
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true // GIF8
  if (b[0] === 0x42 && b[1] === 0x4d) return true // BMP
  // RIFF....WEBP
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return true
  // ....ftypavif（ISO-BMFF box）
  if (b.subarray(4, 8).toString('latin1') === 'ftyp' && b.subarray(8, 12).toString('latin1').startsWith('avif')) return true
  return false
}

/**
 * 校验图片代理的 file 参数。
 * 前端只传禅道文件 ID，真正的地址由 Host 侧用 token 拼，
 * 这样这个口子不会变成"任意 URL 读取器"。
 * @param {string|null} raw - URL 上的 file 参数。
 * @returns {string} 纯数字的文件 ID。
 */
export function toFileId(raw) {
  const id = String(raw ?? '').trim()
  if (!/^\d+$/.test(id)) {
    throw Object.assign(new Error('缺少或非法的 file 参数'), { status: 400 })
  }
  return id
}

/** 把禅道返回的时间值收敛成字符串。 */
export function textOf(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    const parts = Object.values(value)
      .flat()
      .map((item) => String(item ?? '').trim())
      .filter((item) => item !== '')
    return parts.join('；')
  }
  return String(value)
}
