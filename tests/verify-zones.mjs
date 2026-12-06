/**
 * L3 海马体的两区判据：#13 的回归钉子。
 *   node verify-zones.mjs
 *
 * 钉五件事：
 *   1. 已收工（`open === false`）、当下过期、废区（`zoneOf` 为 null）都不进注入；
 *   2. 「当下」只留**最新**的两条（以前同一天排序返回 0，留下的是最老的两条）；
 *   3. 预取的 L3 通道只认余温，已收工的不再冒头；
 *   4. `forever_encode` 的 `replaces` 不能用来续写余温，也不能拿太短的 id 误撞别人；
 *   5. `forever_search` 再巩固时强度用**折叠后的** `state.strength`，不是磁盘上的 `strength`。
 */
import {
  injectable,
  compareForInjection,
  isLive,
  zoneOf,
  PRESENT_TTL_MS,
} from '../lib/zones.js';
import { renderPersonTrack } from '../lib/prompt.js';
import { prefetchHits } from '../lib/prefetch.js';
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

const now = Date.now();
const H = 3600 * 1000;
const ep = (over = {}) => ({
  id: 'e_abcdefgh',
  at: now - 60 * 1000,
  hook: '我去吃饭了',
  zone: 'present',
  open: true,
  tags: [],
  hits: 0,
  lastTouchedAt: now - 60 * 1000,
  ...over,
});

console.log('\n【1】谁还能进注入');
ok('一条 4 小时内的当下 → 进', injectable(ep()));
ok('已收工（open === false）→ 不进', injectable(ep({ open: false })) === false);
ok('当下过期（5 小时前）→ 不进', injectable(ep({ at: now - 5 * H })) === false);
ok('余温永远不注入', injectable(ep({ zone: 'moment' })) === false);
ok('废区（没有 zone）不注入', injectable(ep({ zone: undefined, track: 'event' })) === false);
ok('老里程碑仍认成余温', zoneOf({ track: 'milestone' }) === 'moment');

console.log('\n【2】isLive 是三条判据的合口');
ok('余温算活着', isLive(ep({ zone: 'moment' })));
ok('已收工的余温也不算', isLive(ep({ zone: 'moment', open: false })) === false);
ok('当下过期不算', isLive(ep({ at: now - PRESENT_TTL_MS - 1000 })) === false);

console.log('\n【3】「当下」留最新的两条');
{
  const t0 = now;
  const eps = [
    { ...ep(), id: 'e_aaa', at: t0 - 3 * 60 * 1000, hook: '最早：我去吃饭了', state: { daysSince: 0 } },
    { ...ep(), id: 'e_bbb', at: t0 - 2 * 60 * 1000, hook: '中间：我去洗澡了', state: { daysSince: 0 } },
    { ...ep(), id: 'e_ccc', at: t0 - 1 * 60 * 1000, hook: '最新：我回来了', state: { daysSince: 0 } },
  ];
  const sorted = eps.slice().sort(compareForInjection);
  ok('排序最新的在第一', sorted[0].id === 'e_ccc', sorted.map((e) => e.id).join(','));
  const text = renderPersonTrack(eps, { ...DEFAULT_SETTINGS, personBudget: 900 }, t0);
  ok('注入里留着最新的那条', text.includes('我回来了'), text.split('\n').filter((l) => l.includes('【')).join(''));
  ok('注入里没有最老那条', !text.includes('我去吃饭了'), text);
  ok('只留两条', (text.match(/^- /gm) ?? []).length === 2, String((text.match(/^- /gm) ?? []).length));
}

console.log('\n【4】预取只认「还算数的余温」');
{
  const moments = [
    { id: 'm1', hook: '主人说那家店的糖醋排骨太甜了', gist: '不喜欢那家店', zone: 'moment', open: true, day: '2026-09-01', at: now - 90 * 24 * H, lastTouchedAt: now - 90 * 24 * H, hits: 0 },
    { id: 'm2', hook: '主人说那家店的辣椒一点都不辣', gist: '那家店不辣', zone: 'moment', open: false, day: '2026-09-02', at: now - 80 * 24 * H, lastTouchedAt: now - 80 * 24 * H, hits: 0 },
    { id: 'p1', hook: '那家店 糖醋排骨 今晚去吃', zone: 'present', open: true, day: '2026-11-26', at: now - 60 * 1000, lastTouchedAt: now - 60 * 1000, hits: 0 },
    { id: 'x1', hook: '那家店 糖醋排骨 旧日记', track: 'event', day: '2026-08-01', at: now - 100 * 24 * H, lastTouchedAt: now - 100 * 24 * H, hits: 0 },
  ];
  const hit = prefetchHits({ routes: { routes: {} }, docs: [], text: '那家店的糖醋排骨', episodes: moments, settings: { fuzzEnabled: false } });
  const ids = hit.episodeHits.map((e) => e.id);
  ok('只捞到那条开着的余温', ids.length === 1 && ids[0] === 'm1', JSON.stringify(ids));
  ok('已收工的那条不冒头', !ids.includes('m2'));
  ok('当下的便签不走预取', !ids.includes('p1'));
  ok('废区的老日记不冒头', !ids.includes('x1'));
}

console.log('\n【5】replaces 不许绕过余温的规矩');
{
  const episodes = [
    { id: 'e_moment01', version: 1, hook: '他说会永远爱我', zone: 'moment', at: now - 20 * H, day: '2026-11-25', lastTouchedAt: now - 20 * H, hits: 0 },
    { id: 'e_present1', version: 1, hook: '我去吃饭了', zone: 'present', at: now - 30 * 60 * 1000, day: '2026-11-26', lastTouchedAt: now - 30 * 60 * 1000, hits: 0 },
  ];
  const appended = [];
  const store = {
    ready: true,
    dir: '',
    async loadEpisodes() {
      return { episodes, lines: episodes.length };
    },
    async reinforceEpisode(prev, patch) {
      return { ...prev, ...patch, version: (Number(prev.version) || 1) + 1 };
    },
    async appendEpisode(row) {
      appended.push(row);
      return row;
    },
  };
  const settings = { ...DEFAULT_SETTINGS };
  const tools = buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p });
  const encode = tools.find((t) => t.name === 'forever_encode');
  const run = (args) => encode.execute(args, { session: { id: 's1' } });

  const toMoment = await run({ hook: '他说会一直陪着我', zone: 'moment', replaces: 'e_moment01' });
  ok('余温不能续写', toMoment.ok === false, toMoment.error ?? '');

  const tooLong = await run({ hook: '一'.repeat(80), zone: 'moment' });
  ok('余温 60 字硬上限还在', tooLong.ok === false, String(tooLong.error).slice(0, 30));

  const tooShort = await run({ hook: '我去洗澡了', zone: 'present', replaces: 'ent1' });
  ok('太短的 replaces 被拒', tooShort.ok === false, tooShort.error ?? '');

  const good = await run({ hook: '我去洗澡了', zone: 'present', replaces: 'e_present1' });
  ok('续写当下照常可以', good.ok === true, good.error ?? '');
  ok('续写带回了 replacedId', good.replacedId === 'e_present1');

  const fresh = await run({ hook: '我下楼买个东西', zone: 'present' });
  ok('新建当下照常可以', fresh.ok === true, fresh.error ?? '');
  ok('真的落了一条新钩子', appended.length === 1);
}

console.log('\n【6】再巩固的强度不能从 0 起');
{
  const captured = [];
  const episodes = [
    {
      id: 'e_hit0001',
      version: 1,
      hook: '主人说那家店的糖醋排骨太甜了',
      zone: 'moment',
      at: now - 10 * 24 * H,
      day: '2026-11-16',
      lastTouchedAt: now - 10 * 24 * H,
      hits: 5,
      // 注意：**没有 strength 字段** —— 真库里不少老条目就是这样。
    },
  ];
  const store = {
    ready: true,
    dir: '',
    async readRoutes() {
      return { routes: {} };
    },
    async listCortex() {
      return [];
    },
    async loadEpisodes() {
      return { episodes, lines: 1 };
    },
    async readDoc() {
      return null;
    },
    async reinforceEpisode(prev, patch) {
      captured.push(patch);
      return { ...prev, ...patch };
    },
  };
  const settings = { ...DEFAULT_SETTINGS };
  const ledger = new SearchLedger();
  const tools = buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p, ledger });
  const search = tools.find((t) => t.name === 'forever_search');
  const value = await search.execute({ query: '糖醋排骨', layers: ['l3'] }, { session: { id: 's2' } });
  ok('检索到了那条余温', (value.episodes ?? []).length === 1, JSON.stringify(value.episodes?.map((e) => e.id)));
  ok('触发了再巩固', captured.length === 1, JSON.stringify(captured));
  const s = Number(captured[0]?.strength);
  ok('强度是有限正数（不是 0 / NaN）', Number.isFinite(s) && s > 0, String(captured[0]?.strength));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);