/**
 * L0 人格文件的两道防线：
 *   1. `genome-guard.js` —— 通用写文件工具碰到 genome.md 必须被拒绝
 *   2. `isGenomePointer` —— AGENTS.md 只有在「空」或「与固定迁移指针逐行相等」时才隐藏
 *
 *   node verify-genome-guard.mjs
 */
import { resolve } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GENOME_GUARD_REASON,
  isSameFile,
  mentionsGenome,
  resolveGenomeGuard,
} from '../lib/genome-guard.js';
import { isGenomePointer, GENOME_POINTER_LINES, ForeverStore, genomeMissingState } from '../lib/store.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

const genomePath = resolve('C:/Users/demo/.dsh/forever/genome/genome.md');

console.log('\n[1] 路径归一');
ok('同一路径（反斜杠）', isSameFile('C:\\Users\\demo\\.dsh\\forever\\genome\\genome.md', genomePath));
ok('同一路径（大小写不同）', isSameFile('c:/users/DEMO/.dsh/forever/genome/GENOME.MD', genomePath));
ok('相对路径解析后相同', isSameFile('.', resolve('.')));
ok('别的文件不算', !isSameFile('C:/Users/demo/.dsh/forever/genome/other.md', genomePath));
ok('空值不算', !isSameFile('', genomePath));

console.log('\n[2] write / edit：按结构化路径拒绝');
const guard = (name, args) => resolveGenomeGuard({ name, arguments: args }, () => genomePath);
ok('write 写 genome.md → 拒绝', guard('write', { file_path: genomePath }) === GENOME_GUARD_REASON);
ok('edit 改 genome.md → 拒绝', guard('edit', { file_path: 'C:\\Users\\demo\\.dsh\\forever\\genome\\genome.md' }) === GENOME_GUARD_REASON);
ok('write 写别的文件 → 放行', guard('write', { file_path: 'D:/work/notes.md' }) === undefined);
ok('edit 写别的文件 → 放行', guard('edit', { file_path: 'D:/work/notes.md' }) === undefined);
ok('没有参数 → 放行', guard('write', undefined) === undefined);
ok('读工具不碰 → 放行', guard('read', { file_path: genomePath }) === undefined);

console.log('\n[3] shell / code：命令里出现 genome.md 就拒绝');
ok('pwsh 写它 → 拒绝', guard('pwsh', { command: 'Set-Content ~/.dsh/forever/genome/genome.md "x"' }) === GENOME_GUARD_REASON);
ok('bash 读它 → 也拒绝', guard('bash', { command: 'cat ~/.dsh/forever/genome/genome.md' }) === GENOME_GUARD_REASON);
ok('run_code 写它 → 拒绝', guard('run_code', { code: "await writeFile('genome.md','x')" }) === GENOME_GUARD_REASON);
ok('pwsh 干别的 → 放行', guard('pwsh', { command: 'Get-ChildItem' }) === undefined);
ok('命令里只是提到别的 genome → 放行', guard('pwsh', { command: 'echo genome.md.bak' }) === undefined);

console.log('\n[4] mentionsGenome 的边界');
ok('带目录分隔符', mentionsGenome('genome\\genome.md'));
ok('裸文件名', mentionsGenome('打开 genome.md'));
ok('前缀不算', !mentionsGenome('mygenome.md'));
ok('后缀不算', !mentionsGenome('genome.md.bak'));
ok('null 不炸', !mentionsGenome(null));

console.log('\n[5] AGENTS.md 指针判断：只在空或全文匹配时隐藏');
ok('空串 → 是指针', isGenomePointer(''));
ok('纯空白 → 是指针', isGenomePointer('  \n\n '));
ok('只有注释 → 是指针', isGenomePointer('<!-- FOREVER:GENOME-POINTER -->\n'));
const fixed = `<!-- FOREVER:GENOME-POINTER -->\n${GENOME_POINTER_LINES.join('\n')}\n`;
ok('固定指针全文 → 是指针', isGenomePointer(fixed));
ok('固定指针 + 空行 → 是指针', isGenomePointer(`\n${fixed}\n\n`));
const mixed = `<!-- FOREVER:GENOME-POINTER -->\n${GENOME_POINTER_LINES[0]}\n交付物放到 B 目录\n`;
ok('第一行指针 + 第二行规则 → 不是指针（必须显示）', !isGenomePointer(mixed));
ok('固定指针 + 额外一行 → 不是指针', !isGenomePointer(`${fixed}交付物放到 B 目录\n`));

console.log('\n[6] readGenome 的 exists 标记');
{
  const dir = await mkdtemp(join(tmpdir(), 'forever-genome-'));
  const store = await new ForeverStore({ dir }).init();
  const before = await store.readGenome();
  ok('文件还没建 → exists=false', before.exists === false && before.text === '');
  await writeFile(store.genomePath, '# 我是谁\n', 'utf8');
  const after = await store.readGenome();
  ok('写入后 → exists=true', after.exists === true && after.text.includes('我是谁'));
  await rm(dir, { recursive: true, force: true });
}

console.log('\n[7] 迁移后人格丢失的判定');
ok('空 genome + 迁移指针 → 缺失', genomeMissingState({ text: '' }, { migrated: true, isPointer: true }));
ok('空白 genome + 迁移指针 → 缺失', genomeMissingState({ text: '  \n ' }, { migrated: true, isPointer: true }));
ok('新装（AGENTS 空）→ 不算缺失', !genomeMissingState({ text: '' }, { migrated: false, isPointer: true }));
ok('迁移指针被改（不是指针）→ 不算缺失', !genomeMissingState({ text: '' }, { migrated: true, isPointer: false }));
ok('genome 有内容 → 不算缺失', !genomeMissingState({ text: '# 我' }, { migrated: true, isPointer: true }));
ok('agents 读不到 → 不算缺失', !genomeMissingState({ text: '' }, null));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);