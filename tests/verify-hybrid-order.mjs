/**
 * 混合检索（BM25 字面 + 向量语义）的顺序与后翻钉子：
 *   1. 先 map/filter 掉 archived / 越界桶，再 slice(0, limit)。
 *   2. 第一批空、后面还有候选 → 翻倍往后找，最多到上限。
 *   3. 翻到上限仍空 → 回执说「这次查的范围里没找到」。
 *
 *   node verify-hybrid-order.mjs
 *
 * 用一份假索引 + 假 provider 复现，不依赖本机 embedding 模型。
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hybridSearchDocs } from '../lib/vector-recall.js';
import { encodeVector } from '../lib/vector.js';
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

const doc = (rel, status) => ({
  rel,
  bucket: 'work',
  title: rel,
  description: '',
  body: '完全无关的内容',
  triggers: [],
  tags: [],
  status,
  chars: 8,
  bodyChars: 8,
  updatedAt: 1,
});

const vec = (a, b) => encodeVector(Float32Array.from([a, b]));

/** 造「前 archived 篇都是 archived、最后 active 篇是活档」的假索引。 */
const buildFixture = async ({ archived = 3, active = 1 } = {}) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'forever-hybrid-'));
  const vdir = join(dataDir, 'vector');
  await mkdir(vdir, { recursive: true });
  const docs = [];
  const rows = [];
  for (let i = 1; i <= archived; i += 1) {
    docs.push(doc(`work/arch${i}.md`, 'archived'));
    rows.push({ id: `l4:work/arch${i}.md`, v: vec(1, 0) });
  }
  for (let i = 1; i <= active; i += 1) {
    docs.push(doc(`work/live${i}.md`, 'active'));
    rows.push({ id: `l4:work/live${i}.md`, v: vec(0.9, Math.sqrt(1 - 0.9 * 0.9)) });
  }
  await writeFile(join(vdir, 'vectors.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  await writeFile(join(vdir, 'manifest.json'), JSON.stringify({ model: 'test', dim: 2, updatedAt: 1, items: {} }));
  const provider = {
    status: async () => ({ state: 'ready', provider: 'test' }),
    embed: async () => ({ vectors: [Float32Array.from([1, 0])] }),
  };
  return { dataDir, docs, provider };
};

const run = async (opts, settings) => {
  const { dataDir, docs, provider } = opts;
  return hybridSearchDocs(docs, 'zzzqqq', { dataDir, provider, limit: 3, settings });
};

console.log('\n【1】第一批前两名 archived、活档在后：先过滤再截断，不许返回空');
{
  const fx = await buildFixture();
  try {
    const r = await hybridSearchDocs(fx.docs, 'zzzqqq', {
      dataDir: fx.dataDir,
      provider: fx.provider,
      limit: 2,
      settings: { vectorPool: 20 },
    });
    ok('返回了 1 条（不是 0）', r.hits.length === 1, `hits=${r.hits.length}`);
    ok('返回的是合格活档', r.hits[0]?.rel === 'work/live1.md', String(r.hits[0]?.rel));
    ok('语义候选里确实有活档（0.90）', r.semantic.some((s) => s.id === 'l4:work/live1.md'));
  } finally {
    await rm(fx.dataDir, { recursive: true, force: true });
  }
}

console.log('\n【2】前 5 篇全不合格、第 6 篇才有效，候选数设成 5：要往后翻一批');
{
  const fx = await buildFixture({ archived: 5, active: 1 });
  try {
    const r = await run(fx, { vectorPool: 5 });
    ok('没有报空', r.hits.length === 1, `hits=${r.hits.length}`);
    ok('找到了第 6 篇活档', r.hits[0]?.rel === 'work/live1.md', String(r.hits[0]?.rel));
    ok('候选已经翻过第一批（semantic > 5）', r.semantic.length > 5, `sem=${r.semantic.length}`);
  } finally {
    await rm(fx.dataDir, { recursive: true, force: true });
  }
}

console.log('\n【3】翻到上限仍然空：带 poolExhausted，供回执说「范围里没找到」');
{
  const fx = await buildFixture({ archived: 6, active: 0 });
  try {
    const r = await run(fx, { vectorPool: 5 });
    ok('结果为空', r.hits.length === 0, `hits=${r.hits.length}`);
    ok('标了 poolExhausted', r.poolExhausted === true);
    ok('带上了看过的候选数', r.poolUsed === 6, String(r.poolUsed));
  } finally {
    await rm(fx.dataDir, { recursive: true, force: true });
  }
}

console.log('\n【4】回执措辞：范围里没找到，不说成库里没有');
{
  const store = {
    ready: true,
    dir: '',
    async readRoutes() {
      return { routes: {} };
    },
    async readDoc() {
      return null;
    },
    async listCortex() {
      return [];
    },
    async loadEpisodes() {
      return { episodes: [], lines: 0 };
    },
    async reinforceEpisode() {
      return {};
    },
  };
  const settings = { ...DEFAULT_SETTINGS };
  const tools = buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p, ledger: null });
  const search = tools.find((t) => t.name === 'forever_search');
  const value = {
    ok: true,
    state: 'miss',
    query: '不存在的东西',
    hitRoutes: [],
    docs: [],
    episodes: [],
    filtered: 0,
    poolExhausted: true,
    poolUsed: 6,
  };
  const text = search.output.render({ query: value.query }, value)[0].text;
  ok('说的是「这次查的范围里没找到」', text.includes('这次查的范围里没找到'), text.split('\n')[0]);
  ok('带上了候选条数', text.includes('6 条'), text.split('\n')[0]);
}

console.log('\n【5】端到端：forever_search 走 hybridSearchDocs 时必须保留 poolExhausted / filtered');
{
  const fx = await buildFixture({ archived: 6, active: 0 });
  try {
    const store = {
      ready: true,
      dir: fx.dataDir,
      async readRoutes() {
        return { routes: {} };
      },
      async readDoc() {
        return null;
      },
      async listCortex() {
        return fx.docs;
      },
      async loadEpisodes() {
        return { episodes: [], lines: 0 };
      },
      async reinforceEpisode() {
        return {};
      },
    };
    const settings = { ...DEFAULT_SETTINGS, vectorPool: 5, vectorEnabled: true };
    const tools = buildTools({
      store: () => store,
      getSettings: () => settings,
      saveSettings: async (p) => p,
      ledger: null,
      vectorService: {
        enabled: () => true,
        status: async () => ({ provider: await fx.provider.status() }),
        embed: (t) => fx.provider.embed(t),
      },
    });
    const search = tools.find((t) => t.name === 'forever_search');
    const value = await search.execute({ query: 'zzzqqq', layers: ['l4'], limit: 3 }, { session: { id: 'hyb-e2e' } });
    ok('e2e 透传 poolExhausted', value.poolExhausted === true, String(value.poolExhausted));
    ok('e2e 透传 poolUsed=6', value.poolUsed === 6, String(value.poolUsed));
    const rendered = search.output.render({ query: 'zzzqqq' }, value)[0].text;
    ok('e2e 回执说「这次查的范围里没找到」', rendered.includes('这次查的范围里没找到') && rendered.includes('6 条'), rendered.split('\n')[0]);
  } finally {
    await rm(fx.dataDir, { recursive: true, force: true });
  }
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
