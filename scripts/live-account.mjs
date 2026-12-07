/**
 * live-*.mjs 探针共用的凭据定位。
 *
 * 这些脚本要连**真实**禅道做只读验证，因此需要本机已保存的登录凭据。
 * 凭据文件不进仓库、也不该把作者的本机路径写死在脚本里，故按下面的顺序解析：
 *
 *   1. 环境变量 `DSH_ZENTAO_ACCOUNT`（显式指定，最优先）
 *   2. 环境变量 `DSH_WORKBENCH_DATA_DIR` + `/account.json`（与插件运行时的数据目录约定一致）
 *   3. `DSH_HOME` + `/dsh-zentao-panel/account.json`（插件默认落盘位置）
 *   4. `~/.dsh/profiles/<profile>/data/dsh-zentao-panel/account.json` 兜底探测
 *
 * 都找不到时抛出明确的错误，提示用 DSH_ZENTAO_ACCOUNT 指定——
 * 而不是静默去读一个作者本机的路径。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 候选凭据文件路径（按优先级）。 */
export function accountFileCandidates() {
  const out = []
  if (process.env.DSH_ZENTAO_ACCOUNT) out.push(process.env.DSH_ZENTAO_ACCOUNT)

  if (process.env.DSH_WORKBENCH_DATA_DIR) {
    out.push(join(process.env.DSH_WORKBENCH_DATA_DIR, 'account.json'))
  }

  if (process.env.DSH_HOME) {
    out.push(join(process.env.DSH_HOME, 'dsh-zentao-panel', 'account.json'))
  }

  // 兜底：扫 ~/.dsh/profiles/*/data/dsh-zentao-panel/account.json
  const profilesRoot = join(homedir(), '.dsh', 'profiles')
  if (existsSync(profilesRoot)) {
    for (const name of readdirSync(profilesRoot)) {
      out.push(join(profilesRoot, name, 'data', 'dsh-zentao-panel', 'account.json'))
    }
  }

  return out
}

/** 定位并解析凭据；找不到就带着指引报错。 */
export function loadAccount() {
  const tried = []
  for (const file of accountFileCandidates()) {
    tried.push(file)
    if (!existsSync(file)) continue
    try {
      return { file, saved: JSON.parse(readFileSync(file, 'utf8')) }
    } catch (error) {
      throw new Error(`凭据文件存在但解析失败：${file}\n  ${error.message}`)
    }
  }

  throw new Error(
    '找不到禅道登录凭据。请任选其一：\n'
    + '  1) 设置环境变量 DSH_ZENTAO_ACCOUNT 指向 account.json；\n'
    + '  2) 设置 DSH_WORKBENCH_DATA_DIR 或 DSH_HOME（插件会写在 <DSH_HOME>/dsh-zentao-panel/account.json）；\n'
    + '  3) 先在「个人工作台」面板里登录一次，让凭据落盘。\n'
    + `已尝试：\n${tried.map((p) => `  - ${p}`).join('\n')}`,
  )
}

/** loadAccount 的便捷包装：直接返回 saved 对象。 */
export function loadSavedAccount() {
  return loadAccount().saved
}
