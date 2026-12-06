/**
 * 写前查重 / 触发词守卫验收（2026-11-01 新增）。
 *   node verify-admission.mjs
 *
 * 要证明：
 *   ① 建档案前会列出「库里已有相近的」，但**不自动合并**；
 *   ② 泛词触发词会被回执点名（且不进白质路由）；
 *   ③ 和已有档案撞触发词会被点名（先写的那篇赢）；
 *   ④ 触发词条数不在 3~8 会被提醒。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { buildTools } from '../lib/tools.js';
import { SearchLedger } from '../lib/budget.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`); }
};

const dir = await mkdtemp(join(tmpdir(), 'forever-admission-'));
try {
  const store = await new ForeverStore({ dir }).init();
  const settings = { ...DEFAULT_SETTINGS, dataDir: dir };
  // 先放一篇「旧版」，标题和触发词都和新写的很像
  await store.createDoc({
    bucket: 'work',
    title: 'FOREVER 检索链路改造',
    description: '正文检索 + L2 轮换',
    triggers: ['检索', '链路'],
    body: '旧版做法',
  });
  await store.appendEpisode({
    id: 'e_admission_test',
    hook: '把检索链路改造实测记下来',
    track: 'event',
    strength: 14,
  });

  const tools = buildTools({
    store: () => store,
    getSettings: () => settings,
    saveSettings: async (p) => p,
    ledger: new SearchLedger(),
  });
  const consolidate = tools.find((t) => t.name === 'forever_consolidate');
  const res = await consolidate.execute(
    {
      episodeId: 'e_admission_test',
      target: 'cortex',
      bucket: 'work',
      title: 'FOREVER 检索链路改造实测记录',
      description: '实测',
      triggers: ['链路', '记忆', 'agents.md'], // 一个撞词、一个泛词、一个撞别的
      body: '实测做法',
    },
    { session: { id: 'verify-admission' } },
  );

  console.log('\n【1】只提案，不自动合并');
  ok('新档案建出来了', res.ok === true, res.rel);
  ok('库里有相近的候选', (res.similar ?? []).length >= 1, JSON.stringify((res.similar ?? []).map((s) => s.rel)));
  ok('相近的确实是旧版', (res.similar ?? []).some((s) => s.title === 'FOREVER 检索链路改造'));
  const docs = await store.listCortex();
  ok('两篇都在（没有自动合并）', docs.length === 2, `${docs.length} 篇`);

  console.log('\n【2】触发词守卫');
  const warns = res.warnings ?? [];
  ok('泛词被点名', warns.some((w) => w.includes('泛词') && w.includes('记忆')), warns.join(' | '));
  ok('撞词被点名', warns.some((w) => w.includes('冲突') && w.includes('链路')), warns.join(' | '));
  ok('条数提醒（3 个刚好，不该报）', !warns.some((w) => w.includes('触发词只有')), warns.join(' | '));

  console.log('\n【3】泛词确实没进白质');
  const built = await store.buildRoutes();
  ok('路由里没有「记忆」', built.routes['记忆'] === undefined);
  ok('路由里没有「forever」', built.routes['forever'] === undefined);
  ok('「链路」指向先写的那篇', built.routes['链路']?.rel === 'work/FOREVER-检索链路改造.md', built.routes['链路']?.rel);

  console.log('\n【4】回执能读');
  const text = consolidate.output.render({}, res).map((b) => b.text).join('\n');
  ok('回执里有「相近的」', text.includes('相近的'), text.slice(0, 80));
  ok('回执里有 ⚠', text.includes('⚠'));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
