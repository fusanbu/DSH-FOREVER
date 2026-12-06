/**
 * forever_search 的 L2 直达分支：被 supersedes 指向的旧档不能再当高置信。
 *   node verify-l2-supersede.mjs
 *
 * 2026-12-05 补：白质路由表正常会在 buildRoutes 时重定向到版本链末端；
 * 这里专门造一张**还没重建的旧路由表**，验检索层的兜底：
 *   · 末端在  → 推末端（当前口径），路由命中列表也跟着改指
 *   · 末端不在 → 退回旧档，但必须 score 降权 + 带 supersededBy（⚠）
 */
import { buildTools } from '../lib/tools.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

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

const makeStore = (liveDocExists) => {
  const docs = [
    {
      rel: 'work/旧档.md',
      bucket: 'work',
      title: '旧档',
      description: '',
      triggers: ['直达词'],
      tags: [],
      status: 'active',
      supersedes: [],
      bodyChars: 4,
      updatedAt: 1,
      body: '旧正文',
    },
    {
      rel: 'work/新档.md',
      bucket: 'work',
      title: '新档',
      description: '',
      triggers: ['别的词'],
      tags: [],
      status: 'active',
      supersedes: ['work/旧档.md'],
      bodyChars: 4,
      updatedAt: 2,
      body: '新正文',
    },
  ];
  const byRel = new Map(docs.map((d) => [d.rel, d]));
  return {
    ready: true,
    dir: '',
    async readRoutes() {
      // 模拟「新档案刚标了 supersedes、路由表还没重建」的旧表
      return {
        routes: {
          直达词: { rel: 'work/旧档.md', title: '旧档', bucket: 'work', updatedAt: 1, holders: 1 },
        },
      };
    },
    async readDoc(rel) {
      if (!liveDocExists && rel === 'work/新档.md') return null;
      const d = byRel.get(rel);
      if (!d) return null;
      return {
        rel: d.rel,
        meta: { title: d.title, description: d.description, status: d.status },
        body: d.body,
        chars: d.bodyChars,
      };
    },
    async listCortex() {
      return docs.map((d) => ({ ...d }));
    },
    async loadEpisodes() {
      return { episodes: [], lines: 0 };
    },
    async reinforceEpisode() {
      return {};
    },
  };
};

const settings = { ...DEFAULT_SETTINGS };
const searchWith = (store) => {
  const tools = buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p, ledger: null });
  return tools.find((t) => t.name === 'forever_search');
};

console.log('\n【1】末端还在：旧路由表也把结果指到新版');
{
  const search = searchWith(makeStore(true));
  const value = await search.execute({ query: '直达词', layers: ['l2'] }, { session: { id: 's1' } });
  const top = value.docs[0];
  ok('返回的是新档', top?.rel === 'work/新档.md', String(top?.rel));
  ok('仍是路由直达（tier=high / score=100）', top?.tier === 'high' && top?.score === 100, `${top?.tier}/${top?.score}`);
  ok('不带 supersededBy（它是当前口径）', !top?.supersededBy);
  ok('白质命中列表也跟着改指新档', value.hitRoutes[0]?.rel === 'work/新档.md', String(value.hitRoutes[0]?.rel));
}

console.log('\n【2】末端不在了：退回旧档，但降权 + 标 ⚠');
{
  const search = searchWith(makeStore(false));
  const value = await search.execute({ query: '直达词', layers: ['l2'] }, { session: { id: 's2' } });
  const top = value.docs[0];
  ok('退回旧档（总比没有强）', top?.rel === 'work/旧档.md', String(top?.rel));
  ok('分数被压到 35 折', top?.score === 35, String(top?.score));
  ok('带 supersededBy（渲染会出 ⚠）', top?.supersededBy?.rel === 'work/新档.md', JSON.stringify(top?.supersededBy));
  ok('过时版本计数 +1', value.supersededCount === 1, String(value.supersededCount));
  const rendered = search.output.render({}, value)[0].text;
  ok('渲染里真的出现了 ⚠', rendered.includes('已被「新档」取代'), rendered.split('\n').find((l) => l.includes('⚠')) ?? '');
}

console.log('\n【3】L2+L4 同搜且 L2 退回 35 折旧档：现行 L4 档排在过时旧档前面');
{
  const docs = [
    {
      rel: 'work/旧档.md',
      bucket: 'work',
      title: '旧档',
      description: '',
      triggers: ['直达词'],
      tags: [],
      status: 'active',
      supersedes: [],
      bodyChars: 4,
      updatedAt: 1,
      body: '旧正文',
    },
    {
      rel: 'work/新档.md',
      bucket: 'work',
      title: '新档',
      description: '',
      triggers: ['别的词'],
      tags: [],
      status: 'active',
      supersedes: ['work/旧档.md'],
      bodyChars: 4,
      updatedAt: 2,
      body: '新正文',
    },
    {
      rel: 'work/现行说明.md',
      bucket: 'work',
      title: '关于直达词的现行说明',
      description: '直达词最新说明',
      triggers: [],
      tags: [],
      status: 'active',
      supersedes: [],
      bodyChars: 18,
      updatedAt: 3,
      body: '这是直达词的现行规范与说明。',
    },
  ];
  const byRel = new Map(docs.map((d) => [d.rel, d]));
  const mixedStore = {
    ready: true,
    dir: '',
    async readRoutes() {
      return {
        routes: {
          直达词: { rel: 'work/旧档.md', title: '旧档', bucket: 'work', updatedAt: 1, holders: 1 },
        },
      };
    },
    async readDoc(rel) {
      if (rel === 'work/新档.md') return null;
      const d = byRel.get(rel);
      if (!d) return null;
      return { rel: d.rel, meta: { title: d.title, description: d.description, status: d.status }, body: d.body, chars: d.bodyChars };
    },
    async listCortex() {
      return docs.map((d) => ({ ...d }));
    },
    async loadEpisodes() {
      return { episodes: [], lines: 0 };
    },
    async reinforceEpisode() {
      return {};
    },
  };
  const search = searchWith(mixedStore);
  const value = await search.execute({ query: '直达词', layers: ['l2', 'l4'], limit: 5 }, { session: { id: 's3' } });
  ok('搜到两篇', value.docs.length === 2, value.docs.map((d) => d.rel).join(', '));
  ok('现行说明排第一', value.docs[0]?.rel === 'work/现行说明.md', String(value.docs[0]?.rel));
  ok('过时 L2 退回旧档排在后面', value.docs[1]?.rel === 'work/旧档.md' && value.docs[1]?.supersededBy?.rel === 'work/新档.md', String(value.docs[1]?.rel));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
