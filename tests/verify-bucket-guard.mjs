/**
 * 删分组（deleteBucket）安全检查验收。
 *   node verify-bucket-guard.mjs
 *
 * 要解决的真问题（2026-11-01 第三方评审在沙箱里复现的 P0）：
 *   `deleteBucket` 的「非空」检查只看**直接子文件**里的 `.md`，而 `listMarkdown`
 *   是**递归**扫描的 —— 一篇放在 `试验桶/子目录/重要档案.md` 的档案，
 *   系统认为它在库里（能检索、能读），删「试验桶」却返回成功，
 *   整棵目录被 `rm -rf` 连坐删掉。无备份、无回收站、无确认。
 *
 * 修法：删除前递归数**所有文件**（不只 .md），有一个就拒绝，回执里列出前 5 个。
 * 数据安全的原则：宁可拒绝十次，不可静默删掉一次。
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

const dir = await mkdtemp(join(tmpdir(), 'forever-bucket-guard-'));
const store = await new ForeverStore({ dir }).init();

console.log('\n【1】嵌套子目录里的档案：不能连坐删除');
await store.createBucket('试验桶');
await mkdir(join(dir, 'cortex', '试验桶', '子目录'), { recursive: true });
await writeFile(join(dir, 'cortex', '试验桶', '子目录', '重要档案.md'), '---\ntitle: "重要档案"\n---\n\n别删我\n', 'utf8');
ok('系统索引得到这篇', (await store.listCortex()).length === 1);

let refused = false;
let reason = '';
try {
  await store.deleteBucket('试验桶');
} catch (err) {
  refused = true;
  reason = err.message;
}
ok('删桶被拒绝', refused, reason);
ok('档案还在', (await store.listCortex()).length === 1);

console.log('\n【2】非 .md 文件也算「非空」');
await store.createBucket('附件桶');
await writeFile(join(dir, 'cortex', '附件桶', '随手放的.txt'), '不是 md，但也是文件\n', 'utf8');
let refused2 = false;
try {
  await store.deleteBucket('附件桶');
} catch {
  refused2 = true;
}
ok('非 .md 文件同样拦住', refused2);

console.log('\n【3】真正空的分组仍然能删');
await store.createBucket('空桶');
const deleted = await store.deleteBucket('空桶');
ok('空桶可删', deleted.deleted === true);

console.log('\n【4】中文分组：模型写入与面板用同一套规则');
const made = await store.createDoc({ bucket: '对话', title: '中文桶测试', body: '正文' });
ok('中文桶写入落在中文目录', made.created === true && made.rel.startsWith('对话/'), made.rel);
ok('中文桶档案可见', (await store.listCortex()).some((d) => d.bucket === '对话'));

console.log('\n【5】内置分组与有档案的分组不可删');
let refused3 = false;
try { await store.deleteBucket('work'); } catch { refused3 = true; }
ok('内置 work 不可删', refused3);
let refused4 = false;
try { await store.deleteBucket('对话'); } catch { refused4 = true; }
ok('有档案的中文桶不可删', refused4);

await rm(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败\n`);
process.exitCode = fail === 0 ? 0 : 1;
