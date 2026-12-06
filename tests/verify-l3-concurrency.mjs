/**
 * 两个会话同时命中同一条：加固计数不丢更新，纠正后的原话也不被盖回。
 *   node verify-l3-concurrency.mjs
 *
 * 注：余温的「追问逐级清晰」绑的是 `ledger.bumpAsk` / `asksOf`，不是 `hits`；
 * 这条只验「两次真实命中都记上 + 旧快照不会把更正写回去」，不拿它当清晰度验收。
 *
 * 旧行为：两边都先读到 hits=0，各自算 1，依次写回 → 最后只记一次。
 * 现在搜索加固在 L3 锁里重新折叠、拿最新的 hits / strength 计算。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { buildTools } from '../lib/tools.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { SearchLedger } from '../lib/budget.js';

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

const dir = await mkdtemp(join(tmpdir(), 'forever-l3-conc-'));
try {
  const store = await new ForeverStore({ dir, log: () => {} }).init();
  const id = 'e_concurrent01';
  await store.appendEpisode({
    id,
    version: 1,
    at: Date.now(),
    hook: '糖醋排骨最初的说法',
    zone: 'moment',
    day: '2026-12-05',
    refs: [],
    tags: [],
  });
  // 先有一层更正，确认并发加固不会拿旧快照把它盖回去。
  await store.updateEpisodeById(id, { hook: '糖醋排骨纠正后的说法' });

  const settings = { ...DEFAULT_SETTINGS };
  const tools = buildTools({
    store: () => store,
    getSettings: () => settings,
    saveSettings: async (p) => p,
    ledger: new SearchLedger(),
  });
  const search = tools.find((t) => t.name === 'forever_search');
  const run = (sid) => search.execute({ query: '糖醋排骨', layers: ['l3'] }, { session: { id: sid } });

  const [a, b] = await Promise.all([run('sess-a'), run('sess-b')]);
  ok('两个会话都命中了同一条', a.episodes?.[0]?.id === id && b.episodes?.[0]?.id === id);

  const live = (await store.loadEpisodes()).episodes.find((e) => e.id === id);
  ok('命中了两次，hits 从 0 变成 2', Number(live.hits) === 2, String(live.hits));
  ok('纠正后的原话还在（没被旧快照盖回）', live.hook === '糖醋排骨纠正后的说法', live.hook);
  ok('版本继续往上长（v2 → v4）', Number(live.version) === 4, String(live.version));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
