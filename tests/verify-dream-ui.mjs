/**
 * 08 梦境改版验收：不打开浏览器，用「假 React」把真的 DraftPane 渲染出来点一遍。
 *
 * 钉住施工手册第五节里能离线验的部分：
 *   1. 首页是左右双入口大卡（两张 .MM_portal），计数胶囊说的是真数字；
 *   2. 点「海的梦」/「人的梦」进子页，卡片与空态都套云团框；
 *   3. 子页顶部「← 返回梦境」回得去；
 *   4. 技能工坊还在首页下方（#27），没有被这次改版弄丢；
 *   5. 提案卡在云团里不再套第二层虚线框（bare）；
 *   6. 两张线稿的 data URI 真的是 PNG（不是拼坏的字符串）；
 *   7. 梦境这一块零 innerHTML / 零 dangerouslySetInnerHTML（皮层引擎用原生 DOM，另算）。
 *
 *   node verify-dream-ui.mjs
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));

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

// ── 0. 源码级检查 ────────────────────────────────────────────────────
console.log('\n【0】源码：图片与硬约束');
const client = await readFile(join(HERE, 'client.js'), 'utf8');
/** 去掉整行注释再查：注释里解释「为什么不用 innerHTML」是允许的。 */
const clientCode = client
  .split(/\r?\n/)
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');
ok('没有 dangerouslySetInnerHTML', !clientCode.includes('dangerouslySetInnerHTML'));
// 皮肤 / 皮层引擎用原生 DOM（innerHTML 是正常写法）；这条约束管的是
// 梦境那几块 React 面板，所以只截 ProposalCard → SkinDialPreview 这一段来查。
const dreamFrom = client.indexOf('function ProposalCard');
const dreamTo = client.indexOf('function SkinDialPreview');
const dreamUiCode = dreamFrom >= 0 && dreamTo > dreamFrom ? client.slice(dreamFrom, dreamTo) : client;
ok('梦境这一块没有 innerHTML =', !/\.innerHTML\s*=/.test(dreamUiCode));
ok('CSS 里有双卡容器', client.includes('.MM_dreamPortals{'));
ok('CSS 里有云团主体路径', client.includes('.MM_cloudMain{'));
ok('CSS 里有全屏转场层', client.includes('.MM_transLayer{'));
ok('CSS 里有四重锁相 keyframes', client.includes('@keyframes MM_dreamLampPulse'));

const seaAt = client.indexOf("sea: 'data:image/png;base64,");
const humAt = client.indexOf("human: 'data:image/png;base64,");
const grab = (at) => {
  const s = client.indexOf('base64,', at) + 7;
  const e = client.indexOf("'", s);
  return client.slice(s, e);
};
const seaB64 = grab(seaAt);
const humB64 = grab(humAt);
const pngHead = (b64) => Buffer.from(b64.slice(0, 16), 'base64').subarray(0, 8).toString('hex');
ok('海的梦内联图是 PNG 签名', seaAt >= 0 && pngHead(seaB64) === '89504e470d0a1a0a', `${seaB64.length} chars`);
ok('人的梦内联图是 PNG 签名', humAt >= 0 && pngHead(humB64) === '89504e470d0a1a0a', `${humB64.length} chars`);

// ── 1. 假环境 ───────────────────────────────────────────────────────
const PROPOSALS = [
  {
    id: 'p_sea1',
    at: Date.now(),
    status: 'pending',
    action: 'merge',
    source: 'dream',
    draftIds: [],
    title: '把两篇旧审查并进现行版',
    rel: 'memory/旧审查.md',
    body: '',
    evidence: { why: '两篇讲的是同一件事，且旧那篇已经过时。' },
    cleanup: [{ rel: 'memory/旧审查-上半.md' }],
    triggers: [],
    tags: [],
    supersedes: [],
  },
];
const DRAFTS = [
  { id: 'd_1', intent: 'capture', at: Date.now(), title: '记住这句话', text: '今天主人说了句很重要的话。' },
  { id: 'd_2', intent: 'rule', at: Date.now(), text: '', sessionId: 'abcdefgh12345678' },
];
const WORKSHOP = [{ id: 'w_1', name: '梦境整理', chars: 320, note: '把梦境提案的写法固化成技能。' }];

let EMPTY = false;
const overview = {
  ok: true,
  value: {
    dir: 'X:/fake',
    version: '0.1.4',
    settings: {},
    genome: { text: '', chars: 0, path: '', sections: [] },
    contract: { text: '', chars: 0, items: [], sections: [] },
    routes: { count: 0, entries: [] },
    cortex: [],
    buckets: [],
    episodes: [],
    tracks: { event: 0, person: 0, sticky: 0, personLive: 0 },
    person: '',
    heartbeat: { enabled: false, energy: 0, capacity: 5 },
    counts: { inbox: 3 },
    pending: { drafts: 2, proposals: 1, workshop: 1, total: 4 },
  },
};

globalThis.window = {
  __ModuleLoader__: {
    load: ({ factory }) => {
      globalThis.__factory = factory;
    },
  },
  innerWidth: 1440,
  innerHeight: 900,
  devicePixelRatio: 1,
  addEventListener: () => {},
  removeEventListener: () => {},
};
/** 面板的 effect 会读 document.visibilityState；给一份最小可用的假 DOM。
    转场画布拿不到 2d context → runDreamTransition 走「ctx 为空就立刻 finish」，正好不卡。 */
const fakeEl = () => ({
  className: '',
  style: {},
  textContent: '',
  width: 0,
  height: 0,
  classList: { add: () => {}, remove: () => {} },
  appendChild: () => {},
  append: () => {},
  remove: () => {},
  setAttribute: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
  getContext: () => null,
  getAnimations: () => [],
});
globalThis.document = {
  visibilityState: 'visible',
  hidden: false,
  hasFocus: () => true,
  body: { appendChild: () => {} },
  head: { appendChild: () => {} },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => fakeEl(),
  addEventListener: () => {},
  removeEventListener: () => {},
};

/** rAF 排队后由 pumpRaf 推进：转场要在「时间前进」里跑完，同步递归会爆栈。 */
let rafQueue = [];
let rafNow = 0;
globalThis.requestAnimationFrame = (cb) => {
  rafQueue.push(cb);
  return rafQueue.length;
};
globalThis.cancelAnimationFrame = () => {};
const pumpRaf = (steps = 40, stepMs = 40) => {
  for (let i = 0; i < steps; i += 1) {
    rafNow += stepMs;
    const q = rafQueue;
    rafQueue = [];
    for (const cb of q) cb(rafNow);
  }
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.fetch = async (path) => {
  const p = String(path);
  const reply = (value) => ({ status: 200, json: async () => ({ ok: true, value }) });
  if (p.includes('api/forever/overview')) return reply(JSON.parse(JSON.stringify(overview.value)));
  if (p.includes('api/forever/inbox')) return reply({ drafts: EMPTY ? [] : DRAFTS });
  if (p.includes('api/forever/proposals')) return reply({ proposals: EMPTY ? [] : PROPOSALS });
  if (p.includes('api/forever/workshop')) return reply({ proposals: EMPTY ? [] : WORKSHOP });
  return reply({});
};
globalThis.AudioContext = class {};

await import(`file://${join(HERE, 'client.js').replace(/\\/g, '/')}`);
const factory = globalThis.__factory;

// ── 2. 假 React（槽位按组件 + 第几次实例隔离）─────────────────────────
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
      // children 必须拼回 props：真正的 React 里它就在 props.children 上，
      // 而这里的 createElement 把它放在 el.children。少了这一步，
      // 所有「包一层壳」的组件（DreamCloudCard 之类）拿到的 children 都是 undefined。
      node = fn({ ...el.props, children: el.children.length === 1 ? el.children[0] : el.children });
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
const texts = (flat) => flat.filter((n) => typeof n === 'string' || typeof n === 'number').map(String);
const byClass = (flat, cls) => flat.filter(
  (n) => typeof n === 'object' && String(n.props?.className ?? '').split(/\s+/).includes(cls));

let panel = null;
const fakeCtx = {
  effect: (run) => { try { run(); } catch { /* 样式注入失败不影响渲染 */ } return () => {}; },
  inject: () => () => {},
  slots: {
    inject: (_name, fn) => fn(),
    register: (meta, component) => {
      if (meta?.name === 'main') panel = component;
      return () => {};
    },
  },
  locale: { register: () => () => {}, bind: () => (k) => k },
  logger: { info: () => {}, warn: () => {} },
};
const plugin = factory(requireShim());
if (!plugin || typeof plugin.apply !== 'function') throw new Error('factory 没有返回带 apply 的插件对象');
plugin.apply(fakeCtx);

function requireShim() {
  return (name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  };
}

async function render(times = 8) {
  let flat = [];
  for (let round = 0; round < times; round += 1) {
    occurrence.clear();
    pendingEffects = [];
    flat = flatten(React.createElement(panel, {}));
    const effects = pendingEffects;
    pendingEffects = [];
    if (effects.length === 0) break;
    for (const fn of effects) {
      try {
        // 不立刻跑 cleanup：面板的 `alive.current = false` 会把还在飞的 load() 掐掉，
        // 数据永远装不进来（假环境最容易骗自己的地方之一）。
        fn();
      } catch (err) {
        console.log(`    （effect 抛错，已忽略：${String(err?.message ?? err).slice(0, 100)}）`);
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return flat;
}

const clickEl = async (el) => {
  if (!el) throw new Error('要点的元素不存在');
  el.props.onClick?.({ detail: 1, clientX: 120, clientY: 160 });
  pumpRaf(60, 40); // 把入梦 / 醒来转场跑完（假 DOM 没 2d context，首帧就 finish）
  return await render();
};
const navTo = async (flat, label) => {
  const btn = flat.find((n) => typeof n === 'object' && n.props?.className === 'MM_navItem'
    && texts(flatten(n)).includes(label));
  return await clickEl(btn);
};

// ── 3. 首页 ─────────────────────────────────────────────────────────
console.log('\n【1】首页：左右双入口大卡 + 技能工坊');
let flat = await render();
flat = await navTo(flat, '梦境');
if (process.env.DEBUG_DREAM) {
  console.log('DEBUG texts:', texts(flat).slice(0, 60));
  console.log('DEBUG classes:', [...new Set(flat.filter((n) => typeof n === 'object')
    .map((n) => n.props?.className).filter(Boolean))].slice(0, 40).join(' | '));
}
const portals = byClass(flat, 'MM_portal');
ok('两张入口大卡', portals.length === 2, `count=${portals.length}`);
ok('左卡是海的梦', portals[0]?.props?.className?.includes('MM_portalSea') === true);
ok('右卡是人的梦', portals[1]?.props?.className?.includes('MM_portalHuman') === true);
const txtHome = texts(flat).join(' ');
ok('首页有「海的梦 / 人的梦」标题', txtHome.includes('海的梦') && txtHome.includes('人的梦'));
ok('海卡计数是 1 条待确认', txtHome.includes('1 条待确认'));
ok('人卡计数 2 份草稿', txtHome.includes('2 份草稿'));
ok('首页仍保留技能工坊', byClass(flat, 'MM_dreamWorkshop').length === 1);
ok('工坊里的提案还在', txtHome.includes('梦境整理'));
ok('首页不再有那段长说明', !txtHome.includes('此区域不注入，不检索'));

// ── 4. 海的梦子页 ───────────────────────────────────────────────────
console.log('\n【2】海的梦：云团框 + 返回');
flat = await clickEl(portals[0]);
ok('子页标题是海的梦', texts(flat).join(' ').includes('海的梦'));
ok('有「← 返回梦境」按钮', byClass(flat, 'MM_dreamBackBtn').length === 1);
const seaClouds = byClass(flat, 'MM_dreamCloudCard');
ok('提案套了云团框', seaClouds.length === 1, `clouds=${seaClouds.length}`);
ok('每张云团都有 svg + 主体路径', seaClouds.every((c) => {
  const kids = flatten(c);
  return byClass(kids, 'MM_dreamCloudSvg').length === 1 && byClass(kids, 'MM_cloudMain').length === 1;
}));
// 注意：ProposalCard 从来不单列 p.title，它渲染的是「动作 + 目标」那一行
// （这里是 `合并进 · memory/旧审查.md`）。这条断言原来写的是 p.title，
// 那是照着数据编的，跟卡片实际长相对不上 —— 改成查卡片真正会画出来的字。
ok('提案内容在云团里', texts(flat).join(' ').includes('合并进 · memory/旧审查.md'));
ok('云团里的提案卡不再套虚线框', byClass(flat, 'MM_proposalBare').length === 1
  && !/\bdashed\b/.test(flat.map((n) => JSON.stringify(n.props?.style ?? '')).join(' ')));
const back = byClass(flat, 'MM_dreamBackBtn')[0];
flat = await clickEl(back);
ok('返回后回到首页', byClass(flat, 'MM_dreamPortals').length === 1);

// ── 5. 人的梦子页 ───────────────────────────────────────────────────
console.log('\n【3】人的梦：草稿卡也套云团框');
const portals2 = byClass(flat, 'MM_portal');
flat = await clickEl(portals2[1]);
const humanClouds = byClass(flat, 'MM_dreamCloudCard');
ok('两条草稿两张云团', humanClouds.length === 2, `clouds=${humanClouds.length}`);
const txtHuman = texts(flat).join(' ');
ok('意图标签还在', txtHuman.includes('记住这件事') && txtHuman.includes('这是规矩'));
ok('只存指针的草稿有提示', txtHuman.includes('只存了指针'));
ok('丢弃按钮还在', texts(flat).filter((t) => t === '丢弃').length === 2);

// ── 6. 空态 ─────────────────────────────────────────────────────────
console.log('\n【4】空态：云团框 +「此刻一片安静」');
EMPTY = true;
slotStore.clear(); // 模拟卸载重挂：切页签后 DraftPane 是新的
flat = await render();
flat = await navTo(flat, '梦境');
ok('空数据时海卡说「海面平静」', texts(flat).join(' ').includes('海面平静'));
const p3 = byClass(flat, 'MM_portal');
flat = await clickEl(p3[0]);
ok('空态也是云团框', byClass(flat, 'MM_dreamCloudCardEmpty').length === 1);
ok('空态文案「此刻一片安静」', texts(flat).join(' ').includes('此刻一片安静'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
