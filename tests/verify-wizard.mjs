/**
 * 首次向导的回归：拆解结果的解析、清洗、以及 L0「只写一次」的守卫。
 *
 * 不碰网络、不碰模型 —— 只测那些「错了会静默出问题」的纯逻辑：
 *   1. 模型把 JSON 包在 ```json 里、或者前面带一段解释，能不能抠出来
 *   2. 字段形状不对（数字、null、超长）时会不会把脏东西写进 genome.md
 *   3. `writeGenomeOnce` 在文件已有内容时**必须拒绝** —— 这是「L0 只读」的兑现方式
 *
 *   node verify-wizard.mjs
 */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWizardJson, normalizeWizardResult } from '../lib/wizard.js';
import { ForeverStore } from '../lib/store.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

// ── 1. JSON 抠取 ────────────────────────────────────────────────────────
console.log('\n[1] 从模型回复里抠 JSON');

const plain = '{"selfName":"本鱼","userName":"主人","genome":"# 我是谁","contracts":"- 不许自称 AI"}';
ok('裸 JSON 能解析', parseWizardJson(plain).selfName === '本鱼');

const fenced = '```json\n{"selfName":"小鱼","genome":"g","contracts":"h"}\n```';
ok('```json 围栏能解析', parseWizardJson(fenced).selfName === '小鱼');

const chatty = '好的，我拆好了：\n\n{"selfName":"阿助","genome":"g","contracts":"h"}\n\n希望有帮助。';
ok('带前言后语能解析', parseWizardJson(chatty).selfName === '阿助');

let threw = false;
try {
  parseWizardJson('我拆不出来，这个素材里没有人格设定。');
} catch {
  threw = true;
}
ok('完全没有 JSON 时抛错（不是静默返回空）', threw);

// ── 2. 字段清洗 ────────────────────────────────────────────────────────
console.log('\n[2] 不信任任何字段的形状');

const dirty = normalizeWizardResult({
  selfName: '  {{本鱼}}  ',
  userName: 123,
  genome: null,
  contracts: undefined,
});
ok('花括号被剥掉', dirty.selfName === '本鱼', `得到「${dirty.selfName}」`);
ok('数字不是字符串 → 空', dirty.userName === '');
ok('null → 空字符串', dirty.genome === '');
ok('undefined → 空字符串', dirty.contracts === '');

const long = normalizeWizardResult({ genome: 'x'.repeat(99999), contracts: 'y'.repeat(99999) });
ok('genome 被截到 8000', long.genome.length === 8000, `${long.genome.length}`);
ok('contracts 被截到 2000', long.contracts.length === 2000, `${long.contracts.length}`);

const crlf = normalizeWizardResult({ genome: 'a\r\nb' });
ok('CRLF 归一成 LF', crlf.genome === 'a\nb');

// ── 3. L0 只写一次 ─────────────────────────────────────────────────────
console.log('\n[3] genome.md 的写入守卫');

const dir = await mkdtemp(join(tmpdir(), 'forever-wizard-'));
const home = await mkdtemp(join(tmpdir(), 'forever-home-'));
process.env.DSH_HOME = home;

const store = await new ForeverStore({ dir }).init();
const genomePath = store.genomePath;

// 3a. 文件不存在 → 可以写
const first = await store.writeGenomeOnce('# 我是谁\n\n一个助手。');
ok('空白环境能写入 L0', first.chars > 0);
const written = await readFile(genomePath, 'utf8');
ok('写进去的内容对得上', written.includes('一个助手'));

// 3b. 已经有内容 → 必须拒绝
let rejected = false;
try {
  await store.writeGenomeOnce('# 另一个人格');
} catch (err) {
  rejected = String(err?.message ?? '').includes('已经有内容');
}
ok('已有内容时拒绝覆盖', rejected);

// 3c. 拒绝之后原文没被动过
const after = await readFile(genomePath, 'utf8');
ok('拒绝之后原文原封不动', after === written);

// 3d. 空正文 → 拒绝（不能让用户把 L0 清空）
let emptyRejected = false;
try {
  await store.writeGenomeOnce('   ');
} catch {
  emptyRejected = true;
}
ok('空正文被拒绝', emptyRejected);

// 3e. 只有空白字符的文件 → 算「空」，可以写
await writeFile(genomePath, '   \n\n  \n', 'utf8');
let wroteOverBlank = false;
try {
  await store.writeGenomeOnce('# 新人格');
  wroteOverBlank = true;
} catch {
  wroteOverBlank = false;
}
ok('只有空白的文件算空，可以写', wroteOverBlank);

await rm(dir, { recursive: true, force: true });
await rm(home, { recursive: true, force: true });

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
