/**
 * 提交前敏感数据自检。
 *
 * 为什么需要它（而 pack:audit 不够）：
 *   `pack:audit` 只拿**本机 workbench.db** 当指纹，抓不到**禅道侧**的真实单号/人名，
 *   而本次改动恰恰大量涉及禅道侧实测（指派端点、真实对象）。
 *
 * ⚠️ 设计原则（来自 pack-audit 的教训："噪声会淹掉真信号"）：
 *   只列**高信号**模式——凭据值形态、本机绝对路径、内网 IP、主机名。
 *   **不**把"任意 5~6 位数字"当指纹：业务单据号（12712/12002/90002…）在源码与
 *   文档里本来就大量存在，当指纹只会制造噪声，把真正的泄漏埋掉。
 *
 * 只读；命中时只打印文件与行号 + 标签，**不回显命中内容**（避免二次泄漏）。
 *
 * 用法：node scripts/presubmit-scan.mjs
 */
import { execSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'

const status = execSync('git status --porcelain', { encoding: 'utf8' })
const files = status
  .split('\n')
  .filter(Boolean)
  .map((line) => line.replace(/^..\s+/, '').trim())
  .filter((file) => existsSync(file) && !file.endsWith('.tgz'))

/**
 * 高信号模式表：每条都必须"一旦命中就基本确定有问题"。
 * 逐条说明为什么它够精确：
 */
const patterns = [
  // 作者本机绝对路径。写法上排除占位示例（`C:\Users\<用户名>` 带尖括号不会命中）。
  ['本机绝对路径', /\b[A-Za-z]:\\{1,2}(Users\\[^\\<>]|SoftInstall|works\\|DeepseekHermes)/i],
  // 本机 Windows 域账号（数字工号形态）
  ['本机账号名', /\b10115\b/],
  // 内网 IP：公开文档里不该出现
  ['内网 IP', /\b(192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}\b/],
  // 会话 cookie 的真实值（带等号且后面有内容，`zentaosid=` 这种说明性写法不会命中）
  ['真实会话 Cookie', /(zentaosid|za|zp)=[A-Za-z0-9]{8,}/],
  // 明文密码赋值（排除文档里的说明性写法）：password: "...."
  ['明文密码', /password\s*[:=]\s*["'][^"'<>]{6,}["']/i],
  // 抓包/探针里出现过的真实主机名
  ['真实主机名', /192\.168\.106\.185/],
]

console.log(`检查待提交文件 ${files.length} 个（仅高信号模式）\n`)
let bad = 0
for (const file of files) {
  let text
  try { text = readFileSync(file, 'utf8') } catch { continue }
  text.split('\n').forEach((line, index) => {
    for (const [label, re] of patterns) {
      if (re.test(line)) {
        console.log(`  ✖ ${file}:${index + 1}  [${label}]`)
        bad += 1
      }
    }
  })
}

console.log()
if (bad === 0) {
  console.log('✅ 未发现高信号敏感数据')
} else {
  console.log(`❌ ${bad} 处命中，需处理`)
}
process.exit(bad === 0 ? 0 : 1)
