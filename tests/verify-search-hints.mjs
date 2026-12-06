/**
 * 「检索回执里的写入提示」回归。
 *
 * 为什么单独一个文件：这段字不出现在系统提示里，只在**刚好该想这件事**的
 * 那一刻冒一句。它错的方式很隐蔽 —— 多说了不报错、少说了也不报错，
 * 只会慢慢把模型带成「一搜不到就建档」或者「从来想不起来建档」。
 *
 * 所以这里逐条钉死三件事：
 *   1. 什么时候该说（翻空 / 弱命中 / 钩子快淡 / 已淡）；
 *   2. 什么时候**不该**说（有强命中 / 空查询 / 预算挡住 / 开关关掉）；
 *   3. 措辞是「如果……就……」，不是「应该」—— 命令句会攒垃圾。
 *
 * 跑法：
 *   node verify-search-hints.mjs
 */
import { buildTools } from '../lib/tools.js';
import { SearchLedger } from '../lib/budget.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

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

// ── 两条钩子：一条刚过临界（快淡），一条早该提进皮层（已淡） ────────────
// R = e^(-days/strength)。strength=14 时，25 天 ≈ 17%，40 天 ≈ 6%。
const EPISODES = [
  {
    id: 'ep-fading',
    day: '2026-10-12',
    hook: '主人说过下个月要把方案定下来',
    refs: [],
    tags: ['方案'],
    hits: 0,
    strength: 14,
    lastTouchedAt: NOW - 25 * DAY,
    // 2026-11-15 之后只认两区；老 fixture 里的 track=person 属于废区，
    // 而 forever_search 的 L3 现在会过滤废区（见 verify-zones）。
    zone: 'moment',
  },
  {
    id: 'ep-dim',
    day: '2026-09-27',
    hook: '主人提过想养一只猫',
    refs: [],
    tags: ['猫'],
    hits: 0,
    strength: 14,
    lastTouchedAt: NOW - 40 * DAY,
    zone: 'moment',
  },
];

const DOCS = [
  {
    rel: 'work/部署记录.md',
    bucket: 'work',
    title: '一次部署记录',
    description: '和这次查询无关的内容',
    triggers: ['部署'],
    tags: ['ops'],
    bodyChars: 500,
    updatedAt: NOW - 5000,
    body: '部署流程写在这里，其余全是别的东西。',
  },
];

const store = {
  ready: true,
  // 空串 = 没有数据目录：假 store 不该把 usage 写进插件目录
  // （以前是 '(fake)'，每跑一次就在插件根下多一个 (fake)/usage 脏目录）。
  dir: '',
  async readRoutes() {
    return { routes: {} };
  },
  async readDoc(rel) {
    const d = DOCS.find((x) => x.rel === rel);
    return d ? { rel: d.rel, meta: { title: d.title, description: d.description }, body: d.body, chars: d.bodyChars } : null;
  },
  async listCortex() {
    return DOCS.map((d) => ({ ...d }));
  },
  async loadEpisodes() {
    return { episodes: EPISODES.map((e) => ({ ...e })), lines: EPISODES.length };
  },
  async reinforceEpisode() {
    return {};
  },
};

const settings = { ...DEFAULT_SETTINGS };
const tools = buildTools({
  store: () => store,
  getSettings: () => settings,
  saveSettings: async (p) => p,
  ledger: new SearchLedger(),
});
const search = Object.fromEntries(tools.map((t) => [t.name, t])).forever_search;

let seq = 0;
const run = async (query) => {
  const ctx = { session: { id: `sess-hint-${(seq += 1)}` } };
  const value = await search.execute({ query }, ctx);
  return { value, rendered: search.output.render({ query }, value)[0].text };
};
const renderOnly = (value) => search.output.render({ query: value.query ?? 'x' }, value)[0].text;

console.log('\n【1】该说的时候说');
{
  const r = await run('量子纠缠');
  ok('翻空 → 带写入提示', r.rendered.includes('写入提示'), r.value.state);
  ok('翻空提示指向 forever_consolidate', r.rendered.includes('forever_consolidate'));
  ok('措辞是「如果…就…」不是命令', /如果/.test(r.rendered) && !/你必须|必须存/.test(r.rendered));
  ok('空结果本身仍然说清是「真查了」', r.rendered.includes('真查了'));
}

{
  // 弱命中：只有 medium 档
  const text = renderOnly({
    ok: true,
    state: 'miss',
    query: 'x',
    hitRoutes: [],
    docs: [{ rel: 'a.md', bucket: 'work', title: 'A', tier: 'medium', score: 8 }],
    episodes: [],
    filtered: 0,
  });
  ok('只有弱命中 → 提示「那篇档案还没写」', text.includes('写入提示') && text.includes('弱命中'), text.split('\n').pop());
}

{
  // 有内容但全被分档砍掉
  const text = renderOnly({ ok: true, state: 'miss', query: 'x', hitRoutes: [], docs: [], episodes: [], filtered: 3 });
  ok('分档砍掉 → 也提示值得建档', text.includes('写入提示') && text.includes('forever_consolidate'));
  ok('同时保留原来的「想放宽就调低阈值」', text.includes('想放宽'));
}

{
  const r = await run('猫');
  const withDim = r.value.episodes.find((e) => e.id === 'ep-dim');
  ok('命中了已淡的钩子', Boolean(withDim), withDim ? `${Math.round(withDim.state.retrievability * 100)}%` : '没命中');
  ok('已淡 → 提示里带钩子 id', r.rendered.includes('[ep-dim]') && r.rendered.includes('写入提示'));
  ok('已淡优先于快淡（只说一条）', (r.rendered.match(/写入提示/g) ?? []).length === 1);
}

{
  // 快淡（没到 dim 线）单独验：只放快淡那条，钩子要能被 query 勾到
  const text = renderOnly({
    ok: true,
    state: 'miss',
    query: 'x',
    hitRoutes: [],
    docs: [],
    episodes: [{ id: 'ep-near', day: '2026-10-12', hook: '快淡的例子', refs: [], state: { retrievability: 0.18, daysSince: 25, dim: false } }],
    filtered: 0,
  });
  ok('快淡 → 提示「现在提进皮层最划算」', text.includes('快淡') && text.includes('forever_consolidate'));
  ok('快淡提示带百分比', text.includes('18%'));
}

console.log('\n【2】不该说的时候闭嘴');
{
  const text = renderOnly({
    ok: true,
    state: 'miss',
    query: 'x',
    hitRoutes: [],
    docs: [{ rel: 'a.md', bucket: 'work', title: 'A', tier: 'high', score: 60 }],
    episodes: [],
    filtered: 0,
  });
  ok('有强命中 → 不插话', !text.includes('写入提示'));
}

{
  const text = renderOnly({ ok: true, state: 'empty', query: '', hitRoutes: [], docs: [], episodes: [], filtered: 0 });
  ok('空查询 → 不插话', !text.includes('写入提示'));
}

{
  const text = renderOnly({ ok: true, state: 'budget', query: 'x', cap: 3, calls: 3, hitRoutes: [], docs: [], episodes: [], filtered: 0 });
  ok('预算挡住 → 不插话（没查不等于没有）', !text.includes('写入提示'));
}

{
  // 健康钩子（刚想起来过）不该被念
  const text = renderOnly({
    ok: true,
    state: 'miss',
    query: 'x',
    hitRoutes: [],
    docs: [],
    episodes: [{ id: 'ep-fresh', day: '2026-11-01', hook: '刚说过的事', refs: [], state: { retrievability: 0.82, daysSince: 1, dim: false } }],
    filtered: 0,
  });
  ok('健康钩子 → 不插话', !text.includes('写入提示'));
}

console.log('\n【3】开关：关掉就一个字都不多');
{
  settings.searchHints = false;
  const text = renderOnly({ ok: true, state: 'miss', query: 'x', hitRoutes: [], docs: [], episodes: [], filtered: 0 });
  ok('关掉后翻空也不插话', !text.includes('写入提示'));
  const r = await run('量子纠缠');
  ok('关掉后检索本身照常工作', r.value.state === 'miss' && r.rendered.includes('没找到'));
  settings.searchHints = true;
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);