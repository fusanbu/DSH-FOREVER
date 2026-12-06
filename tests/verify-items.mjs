/**
 * 验证「肥鱼私人物品」页签：六个类别、QQ 登录框、其余类别的空框架。
 *
 * 没有浏览器时用假 React 把 client.js 的主面板渲染出来，逐项点进去看。
 * 跑法：node verify-items.mjs
 */
import { readFile } from 'node:fs/promises';

const DATA = {
  dir: '', settings: { l1Budget: 2800, l2Budget: 2400, l2WordsPerDoc: 4 },
  genome: { text: '', chars: 0, path: '', sections: [] },
  contract: { text: '', chars: 0, items: [], sections: [] },
  routes: { generatedAt: 0, count: 0, entries: [] },
  cortex: [], episodes: [], orphans: [],
  beat: { r: 1, dim: false, days: 0, decision: null, log: [] },
};

const calls = [];
const fakeFetch = async (url, init) => {
  const href = String(url);
  calls.push({
    url: href,
    method: init?.method ?? 'GET',
    body: init?.body ? JSON.parse(String(init.body)) : null,
  });
  // QQ 状态接口有自己的形状，不能让下面的通配 DATA 把它盖掉 ——
  // 面板要靠 deploy/channel 决定显示「已安装 / 在线 / 二维码」哪一块。
  if (href.includes('api/forever/qq/status')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        value: {
          enabled: false,
          channel: null,
          bridge: null,
          deploy: { installed: false, running: false, version: '', logTail: [] },
          recent: [],
          events: [],
          lastError: null,
          dir: 'C:\\data\\napcat',
        },
      }),
      text: async () => '',
    };
  }
  // 「她的抽屉」那张卡片的开关读的是 `API.config`（走 getSettings），
  // 跟 DATA.settings 不是一回事 —— `config` 是面板单独 fetch 的一份。
  // 2026-11-10：卡片改成读真实开关了，这里必须带上这些键，
  // 否则 `itemOn()` 拿到 undefined，QQ 那个开关会显示「关」。
  if (href.includes('api/forever/config')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        value: {
          qqEnabled: true,
          itemEnabledWechat: false,
          itemEnabledPhone: false,
          itemEnabledDouyin: false,
          itemEnabledBili: false,
          itemEnabledWallet: false,
        },
      }),
      text: async () => '',
    };
  }
  return { ok: true, status: 200, json: async () => ({ ok: true, value: DATA }), text: async () => '' };
};

// ── 假 React ───────────────────────────────────────────────────────────
const stores = new Map();
const effDeps = new Map();
let currentComp = '';
let hooks = 0;
let effects = [];
let dirty = false;
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) };
  },
  useState(init) {
    const key = `${currentComp}#${hooks}`;
    hooks += 1;
    if (!stores.has(key)) stores.set(key, typeof init === 'function' ? init() : init);
    return [stores.get(key), (v) => { stores.set(key, typeof v === 'function' ? v(stores.get(key)) : v); dirty = true; }];
  },
  useEffect(fn, deps) {
    const key = `${currentComp}~eff#${hooks}`;
    hooks += 1;
    const prev = effDeps.get(key);
    const same = prev !== undefined && Array.isArray(deps) && Array.isArray(prev)
      && deps.length === prev.length && deps.every((d, i) => d === prev[i]);
    if (same) return;
    effDeps.set(key, deps);
    effects.push(fn);
  },
  useCallback(fn) { hooks += 1; return fn; },
  useMemo(fn) { hooks += 1; return fn(); },
  useRef(v) { hooks += 1; return { current: v }; },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps); },
};

const noop = () => {};
const storage = new Map();
globalThis.window = {
  __ModuleLoader__: { load: (m) => { globalThis.__mod = m; } },
  addEventListener: noop, removeEventListener: noop,
  location: { search: '', pathname: '/', href: 'http://127.0.0.1:2039/' },
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
  requestAnimationFrame: () => 0, cancelAnimationFrame: noop,
  confirm: () => true,
  fetch: fakeFetch,
  matchMedia: () => ({ matches: false, addEventListener: noop }),
};
globalThis.fetch = fakeFetch;
globalThis.document = {
  createElement: () => ({ style: {}, classList: { add: noop, remove: noop }, appendChild: noop, setAttribute: noop }),
  body: { appendChild: noop }, head: { appendChild: noop },
  addEventListener: noop, removeEventListener: noop,
  querySelector: () => null, querySelectorAll: () => [],
  documentElement: { style: { setProperty: noop } },
};

const src = await readFile(new URL('../client.js', import.meta.url), 'utf8');
new Function('window', 'document', 'React', src)(globalThis.window, globalThis.document, React);
const mod = globalThis.__mod;
const captured = {};
const app = mod.factory((n) => { if (n === 'react') return React; throw new Error(n); });
app.apply({
  slots: { inject: (n, fn) => fn() ?? noop, register: (meta, comp) => { captured[meta.name] = comp; return noop; } },
  effect: (fn) => { try { fn(); } catch { /* 样式 */ } return noop; },
  inject: (n, cb) => { try { cb({ layout: null }); } catch { /* ignore */ } },
  locale: null,
});

const expand = (node) => {
  if (node === null || node === undefined || node === false) return null;
  if (Array.isArray(node)) return node.map(expand).filter((n) => n !== null);
  if (typeof node !== 'object') return node;
  if (typeof node.type === 'function') {
    const sc = currentComp; const sh = hooks;
    currentComp = node.type.name || 'anon'; hooks = 0;
    const out = node.type({ ...node.props, children: node.children });
    currentComp = sc; hooks = sh;
    return expand(out);
  }
  return { type: node.type, props: node.props, children: node.children.map(expand).filter((n) => n !== null) };
};
const renderRoot = () => { currentComp = ''; hooks = 0; return { type: captured['main'], props: {}, children: [] }; };
const settle = async (tree) => {
  let out = tree;
  for (let i = 0; i < 40; i += 1) {
    const batch = effects.splice(0);
    for (const fn of batch) { try { fn(); } catch { /* ignore */ } }
    await new Promise((r) => setTimeout(r, 0));
    if (!dirty) break;
    dirty = false;
    out = expand(renderRoot());
  }
  return out;
};
const scan = (node, acc) => {
  if (node === null || node === undefined || node === false) return acc;
  if (Array.isArray(node)) { node.forEach((n) => scan(n, acc)); return acc; }
  if (typeof node === 'string' || typeof node === 'number') { acc.texts.push(String(node)); return acc; }
  if (node.type === 'input') acc.inputs.push(node);
  if (node.props?.disabled) acc.disabled.push(node.children.filter((k) => typeof k === 'string').join(''));
  if (typeof node.props?.onClick === 'function') acc.clicks.push(node);
  scan(node.children, acc);
  return acc;
};
const emptyAcc = () => ({ texts: [], clicks: [], disabled: [], inputs: [] });
const hasText = (acc, s) => acc.texts.some((t) => t.includes(s));
const nodeText = (n) => {
  if (n === null || n === undefined || n === false) return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join('');
  return (n.children ?? []).map(nodeText).join('');
};
const clickWith = (acc, pred) => acc.clicks.find((n) => pred(nodeText(n), n));

let fails = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) fails += 1;
};

// 1. 点进「肥鱼私人物品」
let tree = await settle(expand(renderRoot()));
let acc = scan(tree, emptyAcc());
const tabBtn = clickWith(acc, (t) => t.includes('她的抽屉'));
check(!!tabBtn, '导航里有「她的抽屉」');
const tabIcon = tabBtn.children.find((c) => c?.props?.className === 'MM_ic');
check(
  !!tabIcon && tabIcon.children.some((c) => c?.type === 'svg' && (c.children ?? []).length > 0),
  '页签有图标',
);
tabBtn.props.onClick();
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());
// 2026-11-04：这一页的标题从「本鱼的抽屉」改成「她的抽屉」。
// 发布版里没有「本鱼」这个人 —— 界面文案不能带具体人格，否则别人的助手
// 一打开面板就看见一个不认识的自我介绍。
check(hasText(acc, '她的抽屉'), '顶部说明保留「她的抽屉」');
check(!hasText(acc, '六个入口先摆在这儿'), '顶部备注已去掉');

const STORES = ['微信', 'QQ', '电话', '抖音', 'B站', '钱包'];
for (const name of STORES) check(hasText(acc, name), `六个类别里有 ${name}`);
check(acc.texts.filter((t) => t === '未接入').length === 5, '五个未接入类别各一个徽标');
check(hasText(acc, '已接入'), 'QQ 标着「已接入」');

// 2. 点 QQ 卡片
const qqCard = clickWith(acc, (t) => t.includes('QQ') && t.includes('登录与消息'));
check(!!qqCard, 'QQ 卡片可点');
qqCard.props.onClick();
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());

// 3. 通道控制台：四块都在，且**密码框物理删除**
check(hasText(acc, '协议端（NapCat）'), '有部署块');
check(hasText(acc, '收谁的消息'), '有白名单块');
check(hasText(acc, '最近发生的事'), '有日志块');
const pwdInput = acc.inputs.find((n) => typeof n.props.type === 'string' && n.props.type.toLowerCase() === 'password');
check(!pwdInput, '**没有任何密码输入框**（无密码原则）');
const uinInput = acc.inputs.find((n) => n.props.placeholder === '填了就快速登录；留空 = 扫码');
check(!!uinInput, '有 QQ 号输入框（快速登录用）');
const dirInput = acc.inputs.find((n) => String(n.props.placeholder ?? '').includes('channel/qq/napcat'));
check(!!dirInput, '有安装位置输入框（可自选）');
const allowInput = acc.inputs.find((n) => String(n.props.placeholder ?? '').includes('留空 = 谁都收'));
check(!!allowInput, '有白名单输入框');

// 4. 填 QQ 号 → 失焦即存（不用点保存）
uinInput.props.onChange({ target: { value: '2201755994' } });
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());
const uin2 = acc.inputs.find((n) => n.props.placeholder === '填了就快速登录；留空 = 扫码');
uin2.props.onBlur();
tree = await settle(expand(renderRoot()));
const configCall = calls.find((c) => c.url.includes('api/forever/config') && c.body && c.body.patch);
check(!!configCall && configCall.body.patch.qqUin === '2201755994', 'QQ 号失焦即写进设置');

// 5. 返回 → 点微信 → 空框架
const backBtn = acc.clicks.find((n) => n.children.some((c) => typeof c === 'string' && c.includes('返回')));
check(!!backBtn, '有「返回」按钮');
backBtn.props.onClick();
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());
const wxCard = clickWith(acc, (t) => t.includes('微信') && t.includes('会话与联系人'));
check(!!wxCard, '返回后微信卡片还在');
wxCard.props.onClick();
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());
check(hasText(acc, '这里还空着'), '微信详情是空框架');
check(acc.texts.some((t) => t.includes('接口：未接入')), '空框架标着接口未接入');
check(!acc.inputs.length, '空框架里没有输入框');

// ── 6. 卡片开关与「待更新」标记（2026-11-10 新增）──
//
// 上面那些断言只扫卡片正文文本，而开关是卡片外的另一个按钮 —— 它们看不到这一段。
// 必须回列表页测（第 5 步已经点进微信详情了，先返回）。
const backBtn2 = acc.clicks.find((n) => n.children.some((c) => typeof c === 'string' && c.includes('返回')));
if (backBtn2) backBtn2.props.onClick();
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());

// 6a. 五张没接入的都要标「（待更新）」，QQ 不标
const soonLabels = acc.texts.filter((t) => String(t).includes('（待更新）'));
check(soonLabels.length === 5, `五张未接入卡片各标一个「（待更新）」（实际 ${soonLabels.length}）`);
check(acc.texts.includes('QQ'), 'QQ 卡片名字还在（没被「待更新」污染）');

// 6b. 六张卡片各一个独立开关
const toggles = acc.clicks.filter((n) => String(n.props.className ?? '').includes('MM_itemToggle'));
check(toggles.length === 6, `六张卡片各一个独立开关（实际 ${toggles.length}）`);

// 6c. 每个开关都写着「开」或「关」—— 状态要能一眼看出来
const onOff = acc.texts.filter((t) => t === '开' || t === '关');
check(onOff.length === 6, `每个开关都写着开或关（实际 ${onOff.length}）`);

// 6d. QQ 读 qqEnabled（fixture 是 true）→ 开；其余五张缺省 false → 关
check(onOff.filter((t) => t === '开').length === 1, '只有 QQ 那个开关是开着的');
check(onOff.filter((t) => t === '关').length === 5, '其余五个开关都关着');

// 6e. 点未接入卡片的开关 → 真的写进设置，且用的是 itemEnabled* 键
const beforeCalls = calls.length;
toggles[0].props.onClick({ stopPropagation() {} });
await settle(new Promise((r) => setTimeout(r, 0)));
const toggleCall = calls
  .slice(beforeCalls)
  .find((c) => c.url.includes('api/forever/config') && c.body?.patch);
const toggledKey = toggleCall ? Object.keys(toggleCall.body.patch)[0] : '';
check(
  ['itemEnabledWechat', 'itemEnabledPhone', 'itemEnabledDouyin', 'itemEnabledBili', 'itemEnabledWallet'].includes(toggledKey),
  `未接入卡片的开关写的是 itemEnabled* 键（实际 ${toggledKey || '无'}）`,
);
check(toggleCall?.body?.patch?.[toggledKey] === true, '关着的开关点一下要变成开（写 true）');

// 6f. 点开关**不能**顺带打开详情页（stopPropagation 真的生效）
tree = await settle(expand(renderRoot()));
acc = scan(tree, emptyAcc());
check(!hasText(acc, '这里还空着'), '点开关没有误入详情页');

console.log(`\n${fails === 0 ? '全部通过' : `${fails} 项失败`}`);
process.exit(fails === 0 ? 0 : 1);
