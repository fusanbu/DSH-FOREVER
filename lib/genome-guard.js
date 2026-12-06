/**
 * L0 人格文件的工具层护栏。
 *
 * ── 为什么需要它 ──
 *
 * `writeGenomeOnce` 只守住「FOREVER 自己的写入口」：向导只能在空白时写一次。
 * 但模型手里还有通用写文件工具（write / edit / pwsh / bash / run_code），
 * 它们不走 FOREVER 的任何代码，照样能把 genome.md 改掉 —— 人格是每轮注入
 * system 的东西，被顺手改一句，下一轮她就不是她了，而且没有痕迹。
 *
 * ── 能拦到什么程度 ──
 *
 * 这是**工具权限层**的防呆，不是操作系统沙箱：能挡住模型直接/顺手写这个路径，
 * 挡不住主人在终端里手动改（那是设计允许的唯一改法），也挡不住故意混淆过的
 * shell 命令。目标是把「无意的顺手改」变成「明确的拒绝」，而不是把它说成绝对安全。
 *
 * ── 拦哪些 ──
 *
 *   · 结构化写文件工具（write / edit / ...）：解析后的 file_path 必须不是 genome.md
 *   · 命令行工具（pwsh / bash / terminal / run_code）：命令里出现 genome.md 就拒绝
 *     （读也拒 —— 人格全文已经在 system 里，模型没有理由再去碰这个文件）
 */

import { resolve } from 'node:path';

/** 参数里带 file_path 的写文件工具。 */
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch']);

/** 能执行任意命令、可能间接写文件的工具。 */
const SHELL_TOOLS = new Set(['pwsh', 'bash', 'terminal', 'run_code']);

/** 拒绝理由：给模型看的那一句话。 */
export const GENOME_GUARD_REASON =
  'genome.md 是 L0 人格层，只能由主人本人手动编辑；模型工具不能写它。人格全文已经在系统提示词里，不需要再读文件。';

/** 两个路径是不是同一个文件（Windows 下大小写不敏感）。 */
export function isSameFile(candidate, target) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return false;
  if (typeof target !== 'string' || target.trim() === '') return false;
  try {
    const a = resolve(candidate).toLowerCase();
    const b = resolve(target).toLowerCase();
    return a === b;
  } catch {
    return false;
  }
}

/** 从工具参数里抠出要写的路径（不同工具字段名不一）。 */
function filePathOf(args) {
  if (!args || typeof args !== 'object') return '';
  return String(args.file_path ?? args.filePath ?? args.path ?? args.target ?? '');
}

/** 命令里是否提到 genome.md（只看文件名，够用且不会误伤别的文件）。 */
export function mentionsGenome(text) {
  const s = String(text ?? '');
  return /genome[\\/]+genome\.md(?![.\w])/i.test(s) || /(^|[^\w])genome\.md(?![.\w])/i.test(s);
}

/**
 * 判断一次工具调用是否该被拒绝。
 *
 * @param {{ name?: string, arguments?: unknown }} exec 工具执行视图（只读）
 * @param {() => string} genomePath 惰性取当前数据目录下的 genome.md 绝对路径
 * @returns {string|undefined} 拒绝理由；undefined = 放行
 */
export function resolveGenomeGuard(exec, genomePath) {
  const name = String(exec?.name ?? '');
  const args = exec?.arguments;

  if (FILE_WRITE_TOOLS.has(name)) {
    const target = filePathOf(args);
    let targetPath = '';
    try {
      targetPath = typeof genomePath === 'function' ? String(genomePath() ?? '') : '';
    } catch {
      targetPath = '';
    }
    if (isSameFile(target, targetPath)) return GENOME_GUARD_REASON;
    // 路径取不到时退一步：文件名就叫 genome.md 也拒 —— 宁可多拦一个同名文件。
    if (targetPath === '' && /(^|[\\/])genome\.md$/i.test(target)) return GENOME_GUARD_REASON;
    return undefined;
  }

  if (SHELL_TOOLS.has(name)) {
    const command = args && typeof args === 'object'
      ? String(args.command ?? args.code ?? args.script ?? args.cmd ?? '')
      : '';
    if (mentionsGenome(command)) return GENOME_GUARD_REASON;
  }

  return undefined;
}
