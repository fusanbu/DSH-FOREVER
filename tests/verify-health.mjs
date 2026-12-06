/**
 * 「账本健康」那张卡的数据层。
 *
 * 两件事：
 *   1. 注入丢行怎么落盘 —— 只记数字、只在当天峰值刷新时写，不能每 5 秒刷一次屏；
 *   2. 汇总怎么按天拆 —— 健康页看的是拐点，不是周平均。
 *
 * 跑法：
 *   node verify-health.mjs
 */
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendInject, appendUsage, summarizeUsage, usageDirOf } from '../lib/usage.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`);
  }
};

const dir = await mkdtemp(join(tmpdir(), 'forever-health-'));
const settings = { dataDir: dir };
const DAY = 24 * 3600 * 1000;

/** 读当天文件里的 inject 行。 */
async function injectRows(now = Date.now()) {
  const days = await readdir(usageDirOf(settings));
  const rows = [];
  for (const f of days) {
    const raw = await readFile(join(usageDirOf(settings), f), 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r.kind === 'inject') rows.push(r);
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  return rows;
}

console.log('\n【1】注入丢行：只在峰值刷新时落盘');
{
  const t = Date.now();
  ok('值全 0 不落盘', (await appendInject(settings, { l1: 0, l2: 0, person: 0 }, t)) === false);
  ok('第一次有丢行会落盘', (await appendInject(settings, { l1: 2, l2: 0, person: 0 }, t + 1000)) === true);
  ok('同样的值不重复写', (await appendInject(settings, { l1: 2, l2: 0, person: 0 }, t + 2000)) === false);
  ok('更小的值不写', (await appendInject(settings, { l1: 1, l2: 0, person: 0 }, t + 3000)) === false);
  ok('新峰值（换了层）会写', (await appendInject(settings, { l1: 2, l2: 3, person: 0 }, t + 4000)) === true);

  const rows = await injectRows();
  ok('一共落了两条（第一次和换层那次）', rows.length === 2, `${rows.length} 条`);
  ok('只记数字不记正文', rows.every((r) => !('text' in r) && !('body' in r)));
  ok('字段就是三层丢行数', rows.every((r) => ['l1', 'l2', 'person'].every((k) => typeof r[k] === 'number')));
}

console.log('\n【2】跨天：每天重新起算');
{
  // 把时钟推到「明天」（用固定的未来时刻，避免和上面的今条撞天）
  const tomorrow = Date.now() + DAY;
  ok('新的一天从 0 起算', (await appendInject(settings, { l1: 1, l2: 0, person: 0 }, tomorrow)) === true);
}

console.log('\n【3】汇总：按天拆开');
{
  const now = Date.now();
  // 本地日期，不能用 toISOString —— 那是 UTC，凌晨会差一天（账本按本地日分文件）。
  const nd = new Date(now);
  const today = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-${String(nd.getDate()).padStart(2, '0')}`;
  // 造几条检索：两条命中、一条空手
  await appendUsage(settings, { kind: 'search', at: now - 1000, query: '命中的', state: 'hit', hits: 2, ms: 10, docs: [{ rel: 'a.md', tier: 'high', score: 20 }] });
  await appendUsage(settings, { kind: 'search', at: now - 2000, query: '命中的', state: 'hit', hits: 1, ms: 20, docs: [{ rel: 'a.md', tier: 'high', score: 22 }] });
  await appendUsage(settings, { kind: 'search', at: now - 3000, query: '空手的', state: 'miss', hits: 0, ms: 30 });
  await appendUsage(settings, { kind: 'read', at: now - 4000, rel: 'a.md', chars: 900 });
  await appendUsage(settings, { kind: 'consolidate', at: now - 5000, rel: 'b.md', title: 'B' });

  const sum = await summarizeUsage(settings, { days: 3, now });
  ok('检索 3 次', sum.searches === 3, String(sum.searches));
  ok('空手 1 次', sum.empty === 1, String(sum.empty));
  ok('空手率 33%', sum.emptyRate === 33, `${sum.emptyRate}%`);
  ok('平均耗时 20ms', sum.avgMs === 20, `${sum.avgMs}`);
  ok('写入计数', sum.writes === 1, String(sum.writes));
  ok('命中集中度：只有一篇被命中 → 100%', sum.concentration === 100, `${sum.concentration}%`);
  ok('readRels 给了全量', Array.isArray(sum.readRels) && sum.readRels.includes('a.md'));
  ok('hitRels 给了全量', Array.isArray(sum.hitRels) && sum.hitRels.includes('a.md'));

  ok('daily 天数对得上', sum.daily.length === 3, `${sum.daily.length} 天`);
  const last = sum.daily[sum.daily.length - 1];
  ok('最后一天是今天', last.day === today, last.day);
  ok('今天有 3 次检索', last.searches === 3, String(last.searches));
  ok('今天有注入丢行峰值', last.inject.l1 === 2 && last.inject.l2 === 3, JSON.stringify(last.inject));
  ok('今天写入 1 篇', last.writes === 1);
}

console.log('\n【4】空账本：不炸、给零');
{
  const empty = await mkdtemp(join(tmpdir(), 'forever-health-empty-'));
  const s = await summarizeUsage({ dataDir: empty }, { days: 7 });
  ok('没有数据时不给 NaN', Number.isFinite(s.emptyRate) && Number.isFinite(s.avgMs));
  ok('空手率 0', s.emptyRate === 0);
  ok('daily 仍然是 7 行（空天也给）', s.daily.length === 7, `${s.daily.length}`);
  ok('空天里检索是 0', s.daily.every((d) => d.searches === 0));
  await rm(empty, { recursive: true, force: true });
}

await rm(dir, { recursive: true, force: true });

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);