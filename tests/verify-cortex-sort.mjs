/**
 * 皮层回归（2026-12-01 重写：模块 06 定稿壳层接入之后）。
 *
 * 旧版验证的是「左栏折叠树 + 右栏预览」那套 DOM 的排序；换成定稿壳层之后，
 * 排序控件与列表由引擎（window.CORTEX.mount）渲染，假 React 环境里没有 DOM，
 * 不能再去遍历 .MM_cxFold。所以这份验证改成三层：
 *
 *   1. 后端仍然要把 updatedAt 送出来（排序的原料）；
 *   2. 真的渲染一遍面板、切到皮层页：新组件不炸、舞台节点在；
 *   3. 直接跑 data.js 的 buildDataset（纯函数，不需要 DOM）：
 *      分组顺序 = 最近更新 → BA 号；组内默认按 updatedAt 倒序。
 *   4. 静态确认引擎里三档排序与按需读正文的接口都在。
 *
 *   node verify-cortex-sort.mjs
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const DAY = 86400e3;
const NOW = Date.now();

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

// ── 1. 后端是否把 updatedAt 送出来（排序没它做不了） ───────────────
console.log('\n【1】overview 送 updatedAt');
const routesSrc = await readFile(join(HERE, 'lib', 'routes.js'), 'utf8');
const storeSrc = await readFile(join(HERE, 'lib', 'store.js'), 'utf8');
ok('overview 的 cortex 映射里有 updatedAt', /cortex: docs\.map[\s\S]{0,700}updatedAt:/.test(routesSrc));
ok('store 的 listCortex 读得出 updatedAt', /updatedAt: Number\(meta\.updatedAt\)/.test(storeSrc));

// ── 2. 假环境 ─────────────────────────────────────────────────────
const DOCS = [
  // 时间序：C（3 小时）> W（2 天）> I（10 天）> B（20 天）> A（40 天）
  { rel: 'dsh/a.md', bucket: 'dsh', title: 'A 老档案', bodyChars: 100, updatedAt: NOW - 40 * DAY },
  { rel: 'dsh/b.md', bucket: 'dsh', title: 'B 大档案', bodyChars: 9000, updatedAt: NOW - 20 * DAY },
  { rel: 'dsh/c.md', bucket: 'dsh', title: 'C 今天的', bodyChars: 500, updatedAt: NOW - 3 * 3600e3 },
  { rel: 'identity/i.md', bucket: 'identity', title: 'I 身份', bodyChars: 200, updatedAt: NOW - 10 * DAY },
  { rel: 'work/w.md', bucket: 'work', title: 'W 工作', bodyChars: 300, updatedAt: NOW - 2 * DAY },
];

const OVERVIEW = {
  ok: true,
  value: {
    dir: 'X:/fake',
    settings: { l1Budget: 2800, l2Budget: 2400 },
    genome: { text: '', chars: 0, path: '', sections: [] },
    contract: { text: '', chars: 0, items: [], sections: [] },
    routes: { count: 0, entries: [] },
    cortex: DOCS,
    buckets: ['identity', 'work', 'dsh'],
    episodes: [],
    tracks: { event: 0, person: 0, sticky: 0, personLive: 0 },
    person: '',
    heartbeat: { enabled: false, energy: 0, capacity: 5 },
  },
};

let loader = null;
const store = new Map();
globalThis.window = { __ModuleLoader__: { load: ({ factory }) => { loader = factory; } } };
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.fetch = async () => ({ status: 200, json: async () => OVERVIEW });
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.AudioContext = class { constructor() {} };

await import(`file://${join(HERE, 'client.js').replace(/\\/g, '/')}`);

// ── 假 React：槽位按「组件函数 + 第几次实例」隔离 ─────────────────
let hooksCtx = null;
let cursor = 0;
const slotStore = new Map();
const occurrence = new Map();
let pendingEffects = [];

const React = {
  createElement: (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  }),
  useState(init) {
    const { fn, occ } = hooksCtx;
    let arr = slotStore.get(fn);
    if (!arr) { arr = []; slotStore.set(fn, arr); }
    if (!arr[occ]) arr[occ] = [];
    const i = cursor++;
    if (!(i in arr[occ])) arr[occ][i] = typeof init === 'function' ? init() : init;
    return [arr[occ][i], (v) => { arr[occ][i] = typeof v === 'function' ? v(arr[occ][i]) : v; }];
  },
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: (init) => ({ current: init }),
  useEffect: (fn) => { pendingEffects.push(fn); },
  useLayoutEffect: (fn) => { pendingEffects.push(fn); },
  Fragment: 'fragment',
  forever: (c) => c,
  forwardRef: (c) => c,
};
globalThis.React = React;

function flatten(el, out = []) {
  if (el === null || el === undefined || el === false || el === true) return out;
  if (Array.isArray(el)) { for (const c of el) flatten(c, out); return out; }
  if (typeof el === 'string' || typeof el === 'number') { out.push(el); return out; }
  if (typeof el.type === 'function') {
    const fn = el.type;
    const occ = occurrence.get(fn) ?? 0;
    occurrence.set(fn, occ + 1);
    const prevCtx = hooksCtx;
    const prevCursor = cursor;
    hooksCtx = { fn, occ };
    cursor = 0;
    let node = null;
    try {
      node = fn(el.props);
    } catch (err) {
      throw new Error(`渲染 ${fn.name || '匿名组件'} 时抛错：${err?.message ?? err}`);
    } finally {
      hooksCtx = prevCtx;
      cursor = prevCursor;
    }
    flatten(node, out);
    return out;
  }
  out.push(el);
  for (const c of el.children) flatten(c, out);
  return out;
}

const texts = (flat) => flat
  .filter((n) => typeof n === 'string' || typeof n === 'number')
  .map((n) => String(n));

const byClass = (flat, cls) => flat.filter(
  (n) => typeof n === 'object' && String(n.props?.className ?? '').split(/\s+/).includes(cls));

async function renderPanel() {
  let flat = [];
  for (let round = 0; round < 8; round += 1) {
    occurrence.clear();
    pendingEffects = [];
    flat = flatten(React.createElement(panel, {}));
    const effects = pendingEffects;
    pendingEffects = [];
    if (effects.length === 0) break;
    for (const fn of effects) {
      try {
        fn();
      } catch (err) {
        console.log(`    （effect 抛错，已忽略：${String(err?.message ?? err).slice(0, 80)}）`);
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return flat;
}

// ── 3. 渲染面板 + 切到皮层 ────────────────────────────────────────
console.log('\n【2】真的渲染一遍');
let panel = null;
const registered = [];
const fakeCtx = {
  effect: (run) => { try { run(); } catch { /* 样式注入失败不影响渲染 */ } return () => {}; },
  inject: () => () => {},
  slots: {
    inject: (_name, fn) => fn(),
    register: (meta, component) => {
      registered.push({ meta, component });
      if (meta?.name === 'main') panel = component;
      return () => {};
    },
  },
  locale: { register: () => () => {}, bind: () => (k) => k },
  logger: { info: () => {}, warn: () => {} },
};

let applied = null;
try {
  applied = loader((name) => {
    if (name === 'react') return React;
    throw new Error(`假环境没有模块 ${name}`);
  });
  applied.apply(fakeCtx);
} catch (err) {
  ok('apply 不抛错', false, String(err?.message ?? err));
}

ok('拿到主面板组件', typeof panel === 'function', registered.map((r) => r.meta?.name).join(' / '));

let flat = [];
try {
  occurrence.clear();
  flat = flatten(React.createElement(panel, {}));
} catch (err) {
  ok('首屏渲染不抛错', false, String(err?.message ?? err));
}
ok('首屏渲染不抛错', flat.length > 0);

const navBtns = byClass(flat, 'MM_navItem');
const cortexBtn = navBtns.find((b) => texts(flatten(b.children)).includes('皮层'));
ok('导航里有「皮层」', !!cortexBtn);

try {
  cortexBtn.props.onClick();
  flat = await renderPanel();
} catch (err) {
  ok('皮层页渲染不抛错', false, String(err?.message ?? err));
}
ok('皮层页渲染出舞台节点（MM_cxStage）', byClass(flat, 'MM_cxStage').length === 1);
ok('皮层页渲染出引擎挂载点（MM_cxMount）', byClass(flat, 'MM_cxMount').length === 1);
ok('页头沿用 FOREVER 原生 ModuleHead（不是引擎那行 .mod）',
  byClass(flat, 'MM_modHead').length === 1);

// ── 4. 直接测 buildDataset（纯函数） ─────────────────────────────
console.log('\n【3】分组与组内顺序');
const C = globalThis.window.CORTEX;
ok('window.CORTEX.buildDataset 已挂上', typeof C?.buildDataset === 'function');
const ds = C.buildDataset({ generatedAt: NOW, cortex: DOCS });
const names = ds.groups.map((g) => g.name);
ok('最近更新排第一', names[0] === '最近更新', names.join(' , '));
ok('其余按 BA 号排：dsh → identity → work',
  names.slice(1).join(',') === 'dsh,identity,work', names.join(' , '));
const dsh = ds.groups.find((g) => g.name === 'dsh');
ok('dsh 组内按时间倒序：C > B > A',
  dsh.items.map((x) => x.t).join(',') === 'C 今天的,B 大档案,A 老档案',
  dsh.items.map((x) => x.t).join(' > '));
ok('最近更新只收 7 天内的', ds.groups[0].items.length === 2,
  ds.groups[0].items.map((x) => x.t).join(' , '));
ok('统计文案是真数（5 篇 / 10100 字符）',
  ds.stats.docCount === 5 && ds.stats.totalChars === 10100,
  `${ds.stats.docCount} 篇 / ${ds.stats.totalChars}`);
// 真实库里第一个被读到的 bucket 不一定是 BA·01；默认展开 / 默认选中必须落在
// 排序后的第一个真分组（dsh）上，否则会出现「右侧有内容、左侧那组还收着」。
ok('默认选中排序后的第一个真分组（dsh 第一篇）',
  ds.groups[ds.defaultSelection.groupIdx]?.name === 'dsh' && ds.defaultSelection.itemIdx === 0,
  JSON.stringify(ds.defaultSelection));
ok('默认只展开第一个真分组',
  ds.groups.filter((g) => g.open).map((g) => g.name).join(',') === 'dsh',
  ds.groups.filter((g) => g.open).map((g) => g.name).join(','));
ok('每篇都带回 rel 供按需读正文', ds.groups.slice(1).every((g) => g.items.every((x) => x.rel)));

// 选择一篇时，buildDataset 不该去拉正文（正文是选中那一刻才拉的）。
ok('数据集里不带正文（按需读）', ds.groups.slice(1).every((g) => g.items.every((x) => !x.body)));

// ── 5. 引擎的三档排序 / 接入接口还在 ─────────────────────────────
console.log('\n【4】引擎接口');
const source = await readFile(join(HERE, 'client.js'), 'utf8');
ok('三档排序控件在（最近更新 / 名称 / 体积）',
  source.includes('data-s="recent"') && source.includes('data-s="name"') && source.includes('data-s="size"'));
ok('默认按 updatedAt 倒序', source.includes('(Number(b.it.updatedAt) || 0) - (Number(a.it.updatedAt) || 0)'));
ok('名称排序走 zh-CN localeCompare', source.includes("localeCompare(String(b.it.t || ''), 'zh-CN')"));
ok('体积排序按字符数倒序', source.includes('(b.it.c || 0) - (a.it.c || 0)'));
ok('正文按需读（API.loadBody）', source.includes('typeof API.loadBody === \'function\''));
ok('选中回调 onSelect（深链回填）', source.includes('typeof API.onSelect === \'function\''));
ok('无触发词不伪造「记忆检索」', source.includes('没有白质触发词（仍可被全文与语义检索找到）')
  && !source.includes("g.name, '记忆检索'"));
ok('深链定位 selectRel', source.includes('selectRel(rel)'));
ok('改档后局部刷新 refreshDoc', source.includes('refreshDoc()'));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
