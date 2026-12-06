/**
 * 检索账本验收（2026-11-01 新增）。
 *   node verify-usage.mjs
 *
 * 要证明的：
 *   ① 追加能落盘、按本地日期分文件；
 *   ② 汇总能算对：检索次数、空手率、最常搜、最常读；
 *   ③ query 截断、docs 截断 —— 账本不是监控，不能把正文塞进来；
 *   ④ 账本坏了不影响检索（append 吞错）。
 */
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendUsage, summarizeUsage, listUsageDays, usageDirOf } from '../lib/usage.js';
import { localDay } from '../lib/model.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`); }
};

const dataDir = await mkdtemp(join(tmpdir(), 'forever-usage-'));
const settings = { dataDir };
try {
  console.log('\n【1】追加与分文件');
  await appendUsage(settings, {
    kind: 'search', query: '删桶', state: 'hit', hits: 1, filtered: 0, routes: 1, ms: 3,
    docs: [{ rel: 'memory/a.md', tier: 'high', score: 82.8 }],
  });
  await appendUsage(settings, {
    kind: 'search', query: '空手查询', state: 'miss', hits: 0, filtered: 12, routes: 0, ms: 5,
  });
  await appendUsage(settings, { kind: 'search', query: '删桶', state: 'hit', hits: 1, ms: 2 });
  await appendUsage(settings, { kind: 'read', rel: 'memory/a.md', chars: 3000 });
  const days = await listUsageDays(settings);
  ok('生成了当天的文件', days.includes(localDay()), days.join(','));
  const raw = await readFile(join(usageDirOf(settings), `${localDay()}.jsonl`), 'utf8');
  ok('四行都落盘了', raw.trim().split('\n').length === 4, `${raw.trim().split('\n').length} 行`);

  console.log('\n【2】汇总');
  const u = await summarizeUsage(settings, { days: 7 });
  ok('检索 3 次', u.searches === 3, `${u.searches}`);
  ok('读 1 次', u.reads === 1, `${u.reads}`);
  ok('空手 1 次', u.empty === 1, `${u.empty}`);
  ok('空手率 33%', u.emptyRate === 33, `${u.emptyRate}%`);
  ok('最常搜「删桶」×2', u.topQueries[0]?.[0] === '删桶' && u.topQueries[0][1] === 2, JSON.stringify(u.topQueries[0]));
  ok('空手查询被记下', u.missQueries[0]?.[0] === '空手查询', JSON.stringify(u.missQueries[0]));
  ok('最常读那篇', u.topReads[0]?.[0] === 'memory/a.md', JSON.stringify(u.topReads[0]));

  console.log('\n【3】截断：query 200 字、docs 最多 5 条');
  await appendUsage(settings, {
    kind: 'search', query: 'x'.repeat(500), state: 'hit', hits: 9,
    docs: Array.from({ length: 9 }, (_, i) => ({ rel: `r${i}.md`, tier: 'high', score: 1 })),
  });
  const rows = (await readFile(join(usageDirOf(settings), `${localDay()}.jsonl`), 'utf8')).trim().split('\n');
  const last = JSON.parse(rows[rows.length - 1]);
  ok('query 截到 200', last.query.length === 200, `${last.query.length}`);
  ok('docs 截到 5', last.docs.length === 5, `${last.docs.length}`);

  console.log('\n【4】坏参数不抛');
  let threw = false;
  try {
    await appendUsage(settings, null);
    await appendUsage(settings, { kind: 'search' });
  } catch {
    threw = true;
  }
  ok('空事件不抛', threw === false);
} finally {
  await rm(dataDir, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
