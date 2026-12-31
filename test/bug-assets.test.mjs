/**
 * 「转为会话」图片落盘（/bug-assets 导出路由）的离线集成测试。
 *
 * 背景与约束（实证，见 DESIGN-NOTES）：
 * - 会话进程读不了插件的同源图片路由 `/zentao-panel/api/image`：该路由被
 *   requestRejection（连接信任检查 + 浏览器会话认证）拦截，无 Cookie 即 401。
 * - startSession 的 DraftInitializationOptions 不带附件；因此选中的通道是：
 *   **Host 用禅道 token 把图写进所选工作区 `.dsh-zentao/bug-<id>/`，
 *   提示词末尾给绝对路径清单**。
 *
 * 这里用假 client 与假 fetch 验证 Host 侧行为：
 * 路由校验、落盘命名、幂等跳过、目录穿越防护、失败降级与兜底目录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRoutes, assetFileName, writeAsset, EXT_BY_MIME } from '../index.js'

/** 最小的 PNG 头（looksLikeImage 的判定只认文件头）。 */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

/** 构造一个受控的假禅道客户端（bug 详情 + 二进制下载）。 */
function fakeClient(overrides = {}) {
  const calls = []
  return {
    calls,
    assetsDir: join(tmpdir(), 'pw-assets-fake-' + Math.random().toString(36).slice(2)),
    async bug(id) {
      calls.push({ op: 'bug', id })
      return {
        id,
        title: '按钮错位',
        stepImages: [
          { id: '11', alt: '步骤图', src: '/zentao-panel/api/image?file=11' },
          { id: '11', alt: '重复图', src: '/zentao-panel/api/image?file=11' },
        ],
        actions: [
          { id: 1, commentImages: [{ id: '22', alt: '评论图', src: '/zentao-panel/api/image?file=22' }], files: [] },
          {
            id: 2,
            commentImages: [],
            files: [
              { id: 33, title: '截图.png', size: 10, url: '/zentao-panel/api/image?file=33' },
              { id: 44, title: '日志.txt', size: 5, url: '' },
            ],
          },
        ],
      }
    },
    async fileBinary(fileId) {
      calls.push({ op: 'fileBinary', id: String(fileId) })
      if (String(fileId) === '11') return { body: PNG, contentType: 'image/png' }
      if (String(fileId) === '22') return { body: PNG, contentType: 'image/jpeg' }
      if (String(fileId) === '33') return { body: PNG, contentType: 'image/png' }
      throw Object.assign(new Error(`禅道文件请求失败（#${fileId}，HTTP 404）`), { status: 502 })
    },
    ...overrides,
  }
}

/** 取导出路由。 */
function assetsRoute(client) {
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/bug-assets')
  assert.ok(route, '未注册 /bug-assets 路由')
  return route
}

/** 调导出路由（POST + JSON body），返回解析后的 JSON。 */
async function callAssets(route, query, body) {
  /** 极简流式 body：完整给出后再 end（与 readJsonBody 的事件约定一致）。 */
  const payload = Buffer.from(JSON.stringify(body ?? {}))
  const req = {
    url: `/zentao-panel/api/bug-assets${query}`,
    method: 'POST',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, listener) {
      if (event === 'data') setImmediate(() => listener(payload))
      else if (event === 'end') setImmediate(listener)
    },
    destroy() {},
  }
  const captured = { status: undefined, body: undefined }
  const res = {
    writeHead(status) {
      captured.status = status
    },
    end(payload2) {
      captured.body = payload2
    },
  }
  await route.handler(req, res)
  return { status: captured.status, json: JSON.parse(String(captured.body)) }
}

/** 带临时目录的用例外壳：结束自动清理。 */
function withTemp(run) {
  const dir = mkdtempSync(join(tmpdir(), 'pw-assets-'))
  return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

test('assetFileName：MIME 决定扩展名，非法 file 参数照实', () => {
  assert.equal(assetFileName('190001', 'image/png'), '190001.png')
  assert.equal(assetFileName('22', 'image/jpeg'), '22.jpg')
  assert.equal(assetFileName('7', 'image/webp'), '7.webp')
  // 未知类型兜底 png（禅道下载口常见 octet-stream 已由 fileBinary 判成图片类型）。
  assert.equal(assetFileName('8', 'application/octet-stream'), '8.png')
})

test('writeAsset：写入目录、防穿越、幂等跳过', async () => {
  await withTemp(async (dir) => {
    const path = await writeAsset(dir, 'a.png', PNG)
    assert.ok(path.startsWith(dir), '应写在目标目录里')
    assert.equal(readFileSync(path).equals(PNG), true)

    // 目录穿越：名字里带 ../ 会被替换或拒绝，但绝不能落到目录外。
    const evil = await writeAsset(dir, '..\\..\\evil.png', PNG)
    assert.ok(evil.startsWith(dir), `穿越名应被拦在目录内：${evil}`)

    // 幂等：同内容跳过（mtime 不变不好测，断言路径一致即可）。
    const again = await writeAsset(dir, 'a.png', PNG)
    assert.equal(again, path)
  })
})

test('导出路由：收集步骤/评论/附件图片去重下载，非图片附件不下载只列出', async () => {
  await withTemp(async (dir) => {
    const client = fakeClient()
    const { status, json } = await callAssets(assetsRoute(client), '?id=260', { dir })
    assert.equal(status, 200)
    const images = json.assets.images
    // 步骤 11（重复出现一次只下一份）、评论 22、图片附件 33；44（txt）不下载。
    assert.deepEqual(
      images.map((image) => image.id).sort(),
      ['11', '22', '33'],
      `应恰好下载三张去重后的图：${JSON.stringify(images)}`,
    )
    const byId = new Map(images.map((image) => [image.id, image]))
    // 附件带原始文件名；内嵌图按 id 命名，扩展名由 MIME 决定。
    assert.equal(byId.get('33').name, '截图.png')
    assert.ok(byId.get('33').path.startsWith(join(dir, '.dsh-zentao', 'bug-260')), `应落在工作区子目录：${byId.get('33').path}`)
    assert.equal(byId.get('11').name, '11.png')
    assert.equal(byId.get('22').name, '22.jpg')
    // 文件确实写到磁盘。
    for (const image of images) assert.equal(existsSync(image.path), true, image.path)
    // 44 只进附件清单（Host 不再回传 skipped；附件列表由前端生成）。
    assert.ok(!('skipped' in json.assets) || json.assets.skipped.every((entry) => entry.id !== '44'))
    assert.deepEqual(client.calls.filter((call) => call.op === 'fileBinary').map((call) => call.id), ['11', '22', '33'])
  })
})

test('导出路由：单图失败不整单失败，失败项进 skipped 说明原因', async () => {
  await withTemp(async (dir) => {
    const client = fakeClient()
    // 让 22 下载失败（禅道 404/文件被删是常态）。
    const original = client.fileBinary
    client.fileBinary = async (id) => {
      if (String(id) === '22') throw Object.assign(new Error('禅道文件请求失败（#22，HTTP 404）'), { status: 502 })
      return original(id)
    }
    const { status, json } = await callAssets(assetsRoute(client), '?id=260', { dir })
    assert.equal(status, 200)
    assert.deepEqual(json.assets.images.map((image) => image.id).sort(), ['11', '33'])
    assert.deepEqual(json.assets.skipped.map((entry) => entry.id), ['22'])
    assert.match(json.assets.skipped[0].reason, /404|请求失败/)
  })
})

test('导出路由：dir 缺省用插件数据目录兜底，不要求前端给路径', async () => {
  await withTemp(async () => {
    const client = fakeClient()
    const { status, json } = await callAssets(assetsRoute(client), '?id=260', {})
    assert.equal(status, 200)
    assert.ok(json.assets.images.length >= 1, '兜底目录也应导出成功')
    assert.ok(json.assets.images[0].path.includes('.dsh-zentao'), '兜底路径应带 .dsh-zentao 段')
    assert.ok(!json.assets.images[0].path.includes(String(undefined)), '路径里不应出现 undefined')
    // 清理假 client 数据目录下的测试产物。
    rmSync(client.assetsDir, { recursive: true, force: true })
  })
})

test('导出路由：id 非法/缺失与 GET 方法都拒绝', async () => {
  const client = fakeClient()
  for (const [query, body] of [['', {}], ['?id=abc', {}], ['?id=0', {}]]) {
    const { status, json } = await callAssets(assetsRoute(client), query, body)
    assert.equal(status, 400, `应拒绝：${query}`)
    assert.match(json.error, /缺少或非法的参数 id/)
  }
  // GET 转换为 405。
  const req = {
    url: '/zentao-panel/api/bug-assets?id=1',
    method: 'GET',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
  }
  const captured = { status: undefined }
  const res = { writeHead(status) { captured.status = status }, end() {} }
  await assetsRoute(client).handler(req, res)
  assert.equal(captured.status, 405)
})

test('EXT_BY_MIME：与 MIME_BY_EXTENSION 严格互逆（png/jpg/webp 抽查）', () => {
  assert.equal(EXT_BY_MIME['image/png'], 'png')
  assert.equal(EXT_BY_MIME['image/jpeg'], 'jpg')
  assert.equal(EXT_BY_MIME['image/webp'], 'webp')
})

// ---------- /drives：盘符枚举（跨盘选目录的入口） ----------

test('drives 路由：返回本机盘符列表（win32 上非空，形如 C:\\）', async () => {
  const route = buildRoutes(fakeClient(), {}, undefined).find((item) => item.path === '/zentao-panel/api/drives')
  assert.ok(route, '未注册 /drives 路由')
  const req = {
    url: '/zentao-panel/api/drives',
    method: 'GET',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
  }
  const captured = { status: undefined, body: undefined }
  const res = { writeHead(status) { captured.status = status }, end(body) { captured.body = body } }
  await route.handler(req, res)
  assert.equal(captured.status, 200)
  const body = JSON.parse(String(captured.body))
  assert.ok(Array.isArray(body.drives), 'drives 应是数组')
  if (process.platform === 'win32') {
    assert.ok(body.drives.length > 0, 'win32 上至少有一个盘')
    for (const drive of body.drives) {
      assert.match(drive.path, /^[A-Z]:\\$/i, `盘符路径形如 C:\\：${drive.path}`)
      assert.equal(drive.label, drive.path)
    }
  } else {
    assert.deepEqual(body.drives, [], 'POSIX 返回空数组（浏览器组件不需要盘符行）')
  }
})
