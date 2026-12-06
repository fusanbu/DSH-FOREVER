/**
 * 归档后的版本链：新版被收走，旧档不能悄悄变回「当前口径」。
 *   node verify-archive-supersede.mjs
 *
 * 场景：先有「去北门」，后来更正成「去南门」（新版 supersedes 旧版）。
 * 把「去南门」归档之后：
 *   · 旧档仍然能查到，但必须是 35 分 + 「已过时，目前没有确认的新版」；
 *   · 重建索引、换一个 store 实例（模拟重启）以后，这层关系还在；
 *   · 明确把新版恢复回 cortex 后，新版重新成为当前答案。
 */
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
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

const dir = await mkdtemp(join(tmpdir(), 'forever-archive-sup-'));
const settings = { ...DEFAULT_SETTINGS };

const searchWith = (store) => {
  const tools = buildTools({
    store: () => store,
    getSettings: () => settings,
    saveSettings: async (p) => p,
    ledger: new SearchLedger(),
  });
  return tools.find((t) => t.name === 'forever_search');
};

let store = null;
let oldDoc = null;
let newDoc = null;
let archived = null;
try {
  store = await new ForeverStore({ dir, log: () => {} }).init();
  oldDoc = await store.createDoc({
    bucket: 'work',
    title: '去北门',
    triggers: ['去北门测试词'],
    body: '北门。',
  });
  newDoc = await store.createDoc({
    bucket: 'work',
    title: '去南门',
    triggers: ['去南门测试词'],
    body: '南门。',
    supersedes: [oldDoc.rel],
  });
  ok('旧档、新版都建好了', oldDoc.created && newDoc.created, `${oldDoc.rel} / ${newDoc.rel}`);

  // Windows 上顺手用大写桶名归档，验证路径大小写不影响账本与恢复。
  const archiveRel = process.platform === 'win32'
    ? `WORK/${newDoc.rel.split('/').slice(1).join('/')}`
    : newDoc.rel;
  archived = await store.archiveDoc(archiveRel, { reason: '测试归档' });
  ok('新版归档成功', archived.ok === true, archived.movedTo);

  const ledger = JSON.parse(await readFile(join(dir, 'index', 'supersedes.json'), 'utf8'));
  ok(
    '账本记住了「旧档曾被新版取代」',
    ledger.edges?.[oldDoc.rel]?.rel === newDoc.rel,
    JSON.stringify(ledger.edges?.[oldDoc.rel]),
  );

  // 模拟重启：换一个 store 实例，重新扫皮层 + 重建路由。
  store = await new ForeverStore({ dir, log: () => {} }).init();
  const built = await store.buildRoutes();
  await store.saveRoutes(built.routes);

  // 1) 旧触发词直达
  let search = searchWith(store);
  let value = await search.execute({ query: '去北门测试词', layers: ['l2'], limit: 5 }, { session: { id: 'arch-1' } });
  let top = value.docs[0];
  ok('旧档仍然能查到', top?.rel === oldDoc.rel, String(top?.rel));
  ok('不再拿 100 分', top?.score === 35, String(top?.score));
  ok('标了取代者已归档', top?.supersededBy?.rel === newDoc.rel && top?.supersededBy?.archived === true, JSON.stringify(top?.supersededBy));
  const rendered = search.output.render({ query: '去北门测试词' }, value)[0].text;
  ok(
    '回执写明「已过时 / 目前没有确认的新版」',
    rendered.includes('已过时') && rendered.includes('目前没有确认的新版'),
    rendered.split('\n').find((l) => l.includes('已过时')) ?? '',
  );

  // 2) 全文检索那一路也要认这条归档边
  value = await search.execute({ query: '北门', layers: ['l4'], limit: 5 }, { session: { id: 'arch-2' } });
  const l4 = value.docs.find((d) => d.rel === oldDoc.rel);
  ok('全检索也能找到旧档', Boolean(l4), JSON.stringify(value.docs?.map((d) => d.rel)));
  ok('全检索也标已归档的取代者', l4?.supersededBy?.archived === true, JSON.stringify(l4?.supersededBy));

  // 3) L2 命中降权旧档 + L4 命中现行档案：现行必须排在前面
  const currentD = await store.createDoc({
    bucket: 'work',
    title: '去东门',
    triggers: ['东门路线'],
    body: '去北门测试词：东门也提过。',
  });
  const builtMixed = await store.buildRoutes();
  await store.saveRoutes(builtMixed.routes);
  value = await search.execute({ query: '去北门测试词', layers: ['l2', 'l4'], limit: 5 }, { session: { id: 'arch-mix' } });
  ok('混合检索的第一条是现行档案', value.docs[0]?.rel === currentD.rel, JSON.stringify(value.docs.map((d) => `${d.rel}:${d.score}`)));
  ok('降权旧档仍在结果里、排在后头', value.docs.find((d) => d.rel === oldDoc.rel)?.supersededBy?.archived === true);

  // 4) 明确恢复新版：把文件搬回 cortex，重建索引后新版重新成为当前答案
  const from = join(dir, archived.movedTo);
  const to = join(dir, 'cortex', newDoc.rel);
  await rename(from, to);
  store = await new ForeverStore({ dir, log: () => {} }).init();
  const rebuilt = await store.buildRoutes();
  await store.saveRoutes(rebuilt.routes);
  search = searchWith(store);
  value = await search.execute({ query: '去北门测试词', layers: ['l2'], limit: 5 }, { session: { id: 'arch-3' } });
  top = value.docs[0];
  ok('恢复新版后重回当前答案', top?.rel === newDoc.rel, String(top?.rel));
  ok('恢复后不再标过时', !top?.supersededBy, JSON.stringify(top?.supersededBy));
  ok('恢复后回到 100 分', top?.score === 100, String(top?.score));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
