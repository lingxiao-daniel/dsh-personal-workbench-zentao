/**
 * pack-check 的「包内 markdown 相对链接」规则回归测试。
 *
 * 背景（真实触发过一次）：`docs/`、`scripts/`、`test/` 是维护者内容，**故意不进包**。
 * README 重写时把"改代码前必读 docs/DESIGN-NOTES.md"写成了相对链接
 * `](./docs/DESIGN-NOTES.md)`——仓库里点得开，但**装包的用户点它就是 404**，
 * 而 README 恰恰是唯一会被用户读到的文件。
 *
 * 两种写法都"看起来对"，只有把包真正打出来才发现：
 *   ❌ `](./docs/xxx.md)`          → 包外，坏链
 *   ✅ `https://github.com/.../blob/main/docs/xxx.md` → 仓库与包内都能点
 *
 * 这里断言：
 *   ① 规则存在于 pack-check.mjs（防两处漂移 / 被误删）；
 *   ② 规则能识别坏链、放行绝对 URL 与包内链接。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const SRC = readFileSync(join(ROOT, 'scripts', 'pack-check.mjs'), 'utf8')

/** 复刻 pack-check 里的链接提取逻辑（只取相对链接）。 */
function relativeLinks(text) {
  const out = []
  for (const m of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) {
    const target = m[1].replace(/^\.\//, '').split('#')[0]
    if (target !== '') out.push(target)
  }
  return out
}

test('pack-check 里存在「包内相对链接」检查', () => {
  assert.match(SRC, /相对链接指向包外文件/, '规则被删了——它是一次真实坏链之后加的')
  assert.match(SRC, /packedSet/, '缺少包内文件集合，无法判定链接目标是否在包里')
})

test('相对链接提取：坏链能被识别', () => {
  const links = relativeLinks('见 [说明](./docs/DESIGN-NOTES.md) 和 [许可](LICENSE)')
  assert.deepEqual(links.sort(), ['LICENSE', 'docs/DESIGN-NOTES.md'])
})

test('绝对 URL / 锚点 / mailto 不该被当成相对链接', () => {
  const text = [
    '[a](https://github.com/x/y/blob/main/docs/a.md)',
    '[b](#section)',
    '[c](mailto:x@y.z)',
    '[d](http://example.com)',
  ].join('\n')
  assert.deepEqual(relativeLinks(text), [], '绝对 URL、锚点、mailto 都不是包内相对链接')
})

test('带锚点的相对链接只取路径部分', () => {
  assert.deepEqual(relativeLinks('[x](./README.en.md#install)'), ['README.en.md'])
})

test('当前仓库的 README 不得含指向包外文件的相对链接（防回归）', () => {
  // scripts/ docs/ test/ 都不进包
  const OUT_OF_PACK = /^(docs|scripts|test)\//
  for (const f of ['README.md', 'README.en.md']) {
    let txt
    try {
      txt = readFileSync(join(ROOT, f), 'utf8')
    } catch {
      continue
    }
    for (const link of relativeLinks(txt)) {
      assert.ok(
        !OUT_OF_PACK.test(link),
        `${f} 的相对链接指向包外：${link}（改用 GitHub 绝对 URL）`,
      )
    }
  }
})
