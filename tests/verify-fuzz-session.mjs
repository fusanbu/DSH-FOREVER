/**
 * 余温的清晰度只跟「年龄 + 本会话追问」走，不跟全局 hits 走。
 *   node verify-fuzz-session.mjs
 *
 * 复现主人给的表格：
 *   · A 第一次问 → 模糊画面
 *   · A 换句话追问 → 原话档
 *   · 全新的 C 第一次问 → 仍是模糊画面（哪怕这条已经被 A/B 想起很多次）
 *
 * 2026-12-05 拆开：hits 只喂强度 / 可检索度 / 排序；清晰档位看 at + sticky，
 * 追问由本会话的 asks 回退。之前 hits 乘进 effDaysOf，C 会被别人的追问带清楚。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { buildTools } from '../lib/tools.js';
import { SearchLedger } from '../lib/budget.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

const DAY = 864e5;
const now = Date.now();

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

async function runCase({ hits }) {
  const dir = await mkdtemp(join(tmpdir(), 'forever-fuzz-session-'));
  try {
    const store = await new ForeverStore({ dir, log: () => {} }).init();
    const at = now - 50 * DAY;
    await store.appendEpisode({
      id: 'e_kfc01',
      version: 1,
      at,
      hook: '周五去肯德基吃了麦辣鸡腿堡',
      mid: '去过肯德基',
      echo: '肯德基',
      zone: 'moment',
      day: new Date(at).toISOString().slice(0, 10),
      hits,
      refs: [],
      tags: [],
    });
    const settings = { ...DEFAULT_SETTINGS };
    const tools = buildTools({
      store: () => store,
      getSettings: () => settings,
      saveSettings: async (p) => p,
      ledger: new SearchLedger(),
    });
    const search = tools.find((t) => t.name === 'forever_search');
    const ask = async (sid, query) => {
      const v = await search.execute({ query, layers: ['l3'], limit: 5 }, { session: { id: sid } });
      return v.episodes?.[0] ?? null;
    };
    // A、B 两个会话同时各问一次；然后 A 追问；最后开全新的 C。
    const [a1, b1] = await Promise.all([ask('sess-A', '肯德基'), ask('sess-B', '肯德基')]);
    const a2 = await ask('sess-A', '麦辣鸡腿堡');
    const c1 = await ask('sess-C', '肯德基');
    return { a1, b1, a2, c1 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

console.log('\n【1】hits=0：A/B 第一次都模糊，A 追问到原话，C 第一次还是模糊');
{
  const r = await runCase({ hits: 0 });
  ok('A 第一次 = 模糊画面', r.a1?.hookTier === 'mid', `${r.a1?.hookTier}｜${r.a1?.hook}`);
  ok('B 第一次 = 模糊画面', r.b1?.hookTier === 'mid', `${r.b1?.hookTier}｜${r.b1?.hook}`);
  ok('A 追问 = 原话档', r.a2?.hookTier === 'exact', `${r.a2?.hookTier}｜${r.a2?.hook}`);
  ok('C 第一次 = 模糊画面（没被 A/B 带清楚）', r.c1?.hookTier === 'mid', `${r.c1?.hookTier}｜${r.c1?.hook}`);
}

console.log('\n【2】hits=8：hits 再多，新会话第一次也只看该有的档');
{
  const r = await runCase({ hits: 8 });
  ok('A 第一次仍是模糊画面（hits 不再放慢清晰度）', r.a1?.hookTier === 'mid', `${r.a1?.hookTier}｜${r.a1?.hook}`);
  ok('B 第一次仍是模糊画面', r.b1?.hookTier === 'mid', `${r.b1?.hookTier}｜${r.b1?.hook}`);
  ok('A 追问才到原话档', r.a2?.hookTier === 'exact', `${r.a2?.hookTier}｜${r.a2?.hook}`);
  ok('C 第一次仍是模糊画面（不继承别人的追问）', r.c1?.hookTier === 'mid', `${r.c1?.hookTier}｜${r.c1?.hook}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
