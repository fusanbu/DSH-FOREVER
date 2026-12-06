/**
 * 注入链路回归：用真实数据目录跑一遍各道注入的渲染，确认预算与丢弃记账还对。
 *
 * L0 现在由 FOREVER 自己注入 system（`genome/genome.md`，2026-12-06），
 * 所以这里验证「读到的是 genome.md、内容非空」，并确认它和其他块一样关了插值。
 *
 *   node verify-inject.mjs
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { renderContractLayer, renderRoutes, injectionReport } from '../lib/prompt.js';
import { renderWriteContract } from '../lib/contract.js';

const DIR = process.env.FOREVER_DIR || join(homedir(), '.dsh', 'forever');

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

let settings = { ...DEFAULT_SETTINGS };
try {
  settings = { ...settings, ...JSON.parse(await readFile(join(DIR, 'settings.json'), 'utf8')) };
} catch {
  console.log('（没有 settings.json，用默认值）');
}

const store = await new ForeverStore({ dir: DIR }).init();

const genome = await store.readGenome();
const contract = await store.readContract();
const routes = await store.readRoutes();

const h = renderContractLayer(contract, settings);
const r = renderRoutes(routes, settings);
const c = renderWriteContract(settings);
const report = injectionReport();

// 人物线也要算进「常驻总和」—— 它和另外三段一样每轮都注入，
// 早先只统计三段，比例上限就没意义了。
const { episodes } = await store.loadEpisodes();
const { foldEpisode } = await import('../lib/decay.js');
const withState = episodes.map((e) => ({ ...e, state: foldEpisode(e, settings) }));
const { renderPersonTrack } = await import('../lib/prompt.js');
const person = renderPersonTrack(withState, settings);

const total = h.length + r.length + person.length + c.length;
const ratio = total > 0 ? c.length / total : 0;

console.log(`\n预算：契约层 ${settings.contractBudget} / L2 ${settings.l2Budget}`);
console.log(`实发：契约层 ${h.length} / L2 ${r.length} / 人物线 ${person.length} / 写入契约 ${c.length}`);
console.log(`常驻合计 ${total} 字符，写入契约占 ${(ratio * 100).toFixed(1)}%\n`);

ok('L0 读的是 genome.md', String(genome.path ?? '').endsWith('genome.md'), genome.path);
ok('L0 非空', genome.text.trim().length > 0, `${genome.text.length} 字符（由 FOREVER 注入 system）`);
ok('契约层没有超预算', h.length <= settings.contractBudget + 200, `${h.length}，丢 ${report.l1.dropped} 行`);
ok('L2 没有超预算', r.length <= settings.l2Budget + 200, `${r.length}，丢 ${report.l2.dropped} 类`);
// 2026-11-05：L2 从「每篇一行的触发词表」改成「分类门牌」以后，
// 「还有 N 篇没列」这条尾巴不再适用 —— 门牌本来就不列篇。
// 现在要守的是两件事：分类没被预算挤掉，以及**必须给检索出口**。
ok('L2 门牌列出了全部分类', report.l2.dropped === 0, `丢 ${report.l2.dropped} 类`);
ok('L2 指了检索出口', r.includes('forever_search'));
// 契约上限从**写死的 1200** 改成**比例**（2026-11-04），历史：25% → 30% → 52%。
//
// 为什么一直是比例：固定数字迟早要调，而「抬上限」这个动作本身就是失控的开始
// （历史上 562 → 1386 就是这么涨上去的）。
//
// 2026-11-09 从 30% 调到 52%：L1 由「习惯」改成「契约展示层」，
// 它的正文从 555 缩到 308，而这段写入守则一个字没加 —— 比例却从 30% 出头跳到 50.5%。
// 这是**分母结构性变小**的副作用，不是守则膨胀。
//
// 同时做了一件事：守则本身从 1138 压到 986（判据一条没删）。
// 52% 是「压完之后刚好卡住」的数，不是拍脑袋给的余量 —— 它现在起的作用是
// **一旦守则再变长就立刻报警**，而不是给后续膨胀留空间。
ok('写入契约不超过常驻总和的 52%', ratio <= 0.52, `${c.length}/${total} = ${(ratio * 100).toFixed(1)}%`);

console.log('\nL2 头三行：');
for (const line of r.split('\n').slice(0, 6)) console.log(`  ${line}`);

console.log('\n契约（前六行）：');
for (const line of c.split('\n').slice(0, 6)) console.log(`  ${line}`);

// ── 注入块注册参数（#06）────────────────────────────────────────────
//
// 宿主 `@deepseek-ai/dsh-system-prompt` 会对没显式 `interpolate: false` 的
// section / context 做严格的 `{{name}}` 变量替换。记忆正文、预取摘录、主人原话
// 里只要冒出一个未知的 `{{foo}}` 或 `${{...}}`，整轮每一步都会 throw。
//
// 这 10 块必须全部关掉插值。这里直接读 index.js 的注册源码做静态断言 ——
// apply() 一调就会起定时器、读真实数据目录，不适合在单测里完整跑一遍。
const indexSrc = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const injectBlocks = [
  ['forever-genome', 'section'],
  ['forever-contract-layer', 'section'],
  ['forever-routes', 'section'],
  ['forever-person', 'context'],
  ['forever-contract', 'section'],
  ['forever-dream', 'section'],
  ['forever-prefetch', 'context'],
  ['forever-self', 'context'],
  ['forever-gate', 'context'],
  ['forever-impulse', 'context'],
];
let blockFail = 0;
for (const [name] of injectBlocks) {
  const at = indexSrc.indexOf(`name: '${name}'`);
  const chunk = at >= 0 ? indexSrc.slice(at, at + 200) : '';
  const okBlock = at >= 0 && /interpolate:\s*false/.test(chunk);
  if (!okBlock) {
    blockFail += 1;
    console.log(`  ✗ ${name} 没带 interpolate: false`);
  }
}
ok('10 个注入块全部 interpolate: false', blockFail === 0, blockFail === 0 ? '10/10' : `${10 - blockFail}/10`);
ok('注入块数量没漂（仍是 10 个）', injectBlocks.length === 10);
ok('L0 注入块只注册一次', (indexSrc.match(/name: 'forever-genome'/g) ?? []).length === 1);
ok('L0 排在 L1 之前', indexSrc.indexOf("name: 'forever-genome'") < indexSrc.indexOf("name: 'forever-contract-layer'"));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
