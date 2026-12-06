/**
 * 第 7 批 U1–U7 验收：前端流畅度 / 交互细节 / 文案对齐。
 *   node verify-ui-v7.mjs
 *
 * 钉七件事（对应施工单 U1–U7）：
 *   1. U1：秒表从 ForeverPanel 抽走，只有 UptimeClock 自己每秒 setState；
 *   2. U2：`.MM_tail*` 与回合栏内联样式里的主题变量**全都带 fallback**
 *      （这一栏挂在 `.MM_root` 外面，没兜底 = 静默不可见）；
 *   3. U3：余温卡不再被叠一层 0.55 透明；翻面靠 state，移开鼠标不弹回；
 *   4. U4：0 处 window.alert / confirm；部署/卸载只清自己那两个脏字段；
 *      设置页加载态不再写死深色皮肤；保存栏常驻提示未保存项；
 *   5. U5：`/api/forever/overview` 带 pending 与真实 version；导航接 counts.inbox；
 *      外观抽屉不再被 320px 裁切；
 *   6. U6：皮层写路由（update / archive）的完整行为 + 零 dangerouslySetInnerHTML；
 *   7. U7：背景网格走 translate3d、旧文案与硬编码版本号已清、DocView 死代码已删。
 */
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'forever-ui-v7-'));
process.env.DSH_HOME = join(root, 'home');

const { ForeverStore } = await import('../lib/store.js');
const { registerRoutes } = await import('../lib/routes.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');
const { captureDraft } = await import('../lib/inbox.js');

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

const dataDir = join(root, 'forever');
const store = await new ForeverStore({ dir: dataDir, log: () => {} }).init();
const settings = { ...DEFAULT_SETTINGS, dataDir };

const handlers = new Map();
const ctx = {
  get: () => undefined,
  webServer: {
    register: (r) => {
      handlers.set(r.path, r.handler);
      return () => {};
    },
  },
};
registerRoutes({
  ctx,
  store: () => store,
  getSettings: () => settings,
  saveSettings: async (p) => Object.assign(settings, p),
  ledger: null,
  qq: () => null,
  beat: () => ({}),
  vectorService: null,
});

const request = (path, { method = 'GET', body } = {}) =>
  new Promise((resolve, reject) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1:6399', origin: '', 'content-type': 'application/json' },
      on(event, cb) {
        if (event === 'data' && raw) setImmediate(() => cb(Buffer.from(raw)));
        if (event === 'end') setImmediate(cb);
        return req;
      },
      destroy() {},
    };
    let payload = '';
    const res = {
      statusCode: 0,
      headersSent: false,
      writeHead(code) {
        this.statusCode = Number(code) || this.statusCode || 200;
        this.headersSent = true;
      },
      end(text) {
        payload = text;
        try {
          resolve({ status: this.statusCode || 200, body: JSON.parse(text || '{}') });
        } catch (err) {
          reject(err);
        }
      },
    };
    const handler = handlers.get(path.split('?')[0]);
    if (!handler) reject(new Error(`没有注册路由：${path}`));
    else handler(req, res).catch(reject);
  });

const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const routesSrc = await readFile(new URL('../lib/routes.js', import.meta.url), 'utf8');
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
/** 去掉整行注释：注释里解释「为什么删掉」是允许的，代码里不许再出现。 */
const clientCode = client
  .split(/\r?\n/)
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');
/** 取一段源码（从 anchor 起 max 字符），断言只看自己那一块，避免全局误判。 */
const slice = (anchor, max = 1200) => {
  const at = client.indexOf(anchor);
  return at < 0 ? '' : client.slice(at, at + max);
};

console.log('\n【1】U1 秒表抽离：只有叶子组件在走秒');
{
  const panel = slice('function ForeverPanel()', client.length - 1);
  ok('ForeverPanel 不再持有 uptime state', !panel.includes('const [uptime, setUptime]'));
  ok('ForeverPanel 不再每秒 setUptime', !panel.includes('setUptime('));
  const clock = slice('function UptimeClock({ active, beatOnAt, visible })', 2200);
  ok('存在独立 UptimeClock 组件', clock.length > 0);
  ok('它自己按 beatOnAt 现算（不依赖父层数字）', clock.includes('Date.now() - beatOnAt'));
  ok('只在 visible 时挂定时器', /if \(!visible\) return undefined;[\s\S]{0,120}setInterval/.test(clock));
  ok('超过一小时显示 H:MM:SS', clock.includes("hours > 0 ?"));

  const beatFrom = client.indexOf('function BeatPane(');
  const beatTo = client.indexOf('function BeatPageInner(');
  const beat = beatFrom < 0 || beatTo < 0 ? '' : client.slice(beatFrom, beatTo);
  const innerTo = client.indexOf('function HeaderEcg(', beatTo);
  const beatInner = beatTo < 0 || innerTo < 0 ? '' : client.slice(beatTo, innerTo);
  ok('BeatPane 把起点/可见性递给秒表', beat.includes('beatOnAt, visible, triggers,'));
  ok('心跳页用 UptimeClock 渲染时长', beatInner.includes('h(UptimeClock, { active: p.active'));
  ok('BeatPane 不再每秒轮询 todayCount', !beat.includes('setTriggers('));
  ok('今天开口数改为直接派生', /const triggers = active \? \(Number\(beat\.todayCount\) \|\| 0\) : 0;/.test(beat));
}

console.log('\n【2】U2 回合栏：主题变量全部带 fallback');
{
  const tailFrom = client.indexOf('.MM_tail{margin:6px 0 2px');
  const tailTo = client.indexOf('/* ── 设置页：吸底保存栏', tailFrom);
  const tailCss = tailFrom < 0 || tailTo < 0 ? '' : client.slice(tailFrom, tailTo);
  ok('取到 .MM_tail 那一段样式', tailCss.includes('.MM_tailRow .d{'));
  // 这些变量只在 .MM_root 下定义，回合栏在它外面 —— 裸用等于无效值。
  const naked = /var\(--(edge|neon1|neon2|neon3|text|text-dim|text-mute|panel-solid|font-mono)\)/;
  ok('.MM_tail* 里没有裸 var(--edge/--neon1/--text…)', !naked.test(tailCss));
  ok('边框兜底到宿主语义 token', tailCss.includes('var(--edge,var(--dsw-alias-border-subtle'));
  ok('爱心色兜底到 brand-secondary', tailCss.includes('var(--neon2,var(--dsw-alias-brand-secondary'));
  ok('等宽字体自带字面量兜底', tailCss.includes('var(--font-mono,ui-monospace'));

  const turnTail = slice('function ForeverTurnTail({ turn, sessionId })', 9000);
  ok('预取框边框带 fallback', turnTail.includes("border: '1px solid var(--edge, var(--dsw-alias-border-subtle"));
  ok('预取框底色带字面量兜底', turnTail.includes("background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))'"));
  ok('「用到了」高亮带 fallback', turnTail.includes("color: used ? 'var(--neon1, var(--dsw-alias-brand-primary, #0ea5e9))'"));
}

console.log('\n【3】U3 余温卡：不叠透明 + 翻面是正式交互');
{
  const ep = slice('function EpisodePane({ data })', 26000);
  // 2026-12-01 白质皮肤重做后，余温卡改成 dk-film + data-fog 的三阶表达，
  // 不再叠旧版的 0.55 内联透明；这里按现行实现校准，不是放宽行为。
  ok('余温卡走 dk-film / data-fog', ep.includes("'data-fog': fog.tier"));
  ok('余温卡不再被叠 0.55 内联透明', !ep.includes('opacity: 0.55'));
  ok('翻面状态在 state 里（不是 classList 硬改）', ep.includes('const [flipped, setFlipped] = React.useState'));
  ok('EpisodePane 不靠 onMouseLeave 自动翻回', !ep.includes('onMouseLeave'));
  ok('选字时不误翻', ep.includes('window.getSelection?.()?.toString?.()?.trim()'));
  ok('键盘可翻（Esc / Enter / Space）', ep.includes("ev.key === 'Escape'") && ep.includes("ev.key === 'Enter'"));
  ok('背面有「翻回正面」按钮', ep.includes('翻回正面'));
  ok('卡片可聚焦且报展开状态', ep.includes("role: 'button'") && ep.includes("'aria-expanded'"));
  ok('deep 档不再压到 0.22', !/\[data-strength="deep"\] \.MM_memBody[\s\S]{0,80}opacity:\.22/.test(client));
  ok('deep 档给了可读下限（海马体底片 0.64 >= 0.46）', client.includes('.dk-film[data-fog="deep"] .dk-txt-fog{filter:blur(7.4px);opacity:.64}'));
}

console.log('\n【4】U4 设置页：防丢改动 / 吸底 / 去原生弹窗');
{
  ok('client.js 里 0 处 alert 调用', !/window\.alert\s*\(/.test(clientCode));
  ok('client.js 里 0 处 confirm 调用', !/window\.confirm\s*\(/.test(clientCode));
  ok('重建白质的回执走主题风格提示', clientCode.includes('setActionNote(`已重建：'));

  const s = slice('function ForeverSettings()', client.length - 1);
  const num = slice('function Num({ value, onChange, min, max, step })', 2600);
  ok('部署完成只清自己那两个脏字段', /next\.delete\('vectorEnabled'\);[\s\S]{0,120}next\.delete\('vectorLocalVariant'\)/.test(s));
  ok('卸载完成只清 vectorEnabled', /next\.delete\('vectorEnabled'\);[\s\S]{0,60}return next;/.test(s));
  ok('不再一锅端 setDirty(new Set())', !/setDirty\(new Set\(\)\)/.test(s.split('const save = useCallback')[0]));

  ok('保存栏吸底', s.includes("className: 'MM_saveBar'"));
  ok('脏状态不再要求点过保存（dirty.size > 0 直接亮）', s.includes('dirty.size > 0\n                ? h(Btn, { onClick: discard }'));
  ok('有「放弃未保存修改」', s.includes('放弃未保存修改'));
  ok('放弃走基线快照（0 网络请求）', s.includes('baselineRef.current') && s.includes('const discard = useCallback'));

  ok('Number 框不再 Number(e.target.value) 直接回填', !num.includes('onChange(Number(e.target.value))'));
  ok('数字框有草稿态与失焦回退', num.includes('const [draft, setDraft] = useState(null)') && num.includes('onBlur: () => {'));
  ok('数字框支持小数步长', s.includes('step: 0.01') && num.includes('step ?? 1'));

  ok('加载态不再写死 steel', !/className: 'MM_root', 'data-theme': 'steel'/.test(s));
  ok('加载态读主题缓存', s.includes("'data-theme': readCachedTheme()"));
  ok('读配置时顺手刷缓存', s.includes('cacheTheme(value.theme)'));

  ok('卸载 / 切档位改内联确认', s.includes('setPendingConfirm({') && s.includes("kind: 'uninstall'"));
  ok('内联确认条有确认 / 取消', s.includes("className: 'MM_confirmBar'"));
}

console.log('\n【5】U5 外观抽屉 + 梦境待办角标');
{
  const panel = slice('function ForeverPanel()', client.length - 1);
  ok('导航角标接入 counts.inbox', panel.includes('inbox: Number(pending?.total) > 0'));
  ok('梦境角标高亮', panel.includes("'MM_navCt alert'"));
  ok('角标悬停拆明细', panel.includes('待处理：${pending.drafts') || panel.includes('待处理：'));
  ok('梦境页操作后回调父层 load', panel.includes('h(DraftPane, { onChange: load })'));

  // 取整个抽屉函数：从函数头到下一个函数头。
  // 以前写死 slice(…, 6000)，抽屉一长（2026-12-01 加了「分页命名风格」那一组）
  // 底部的引导句就被甩出窗口，测试自己先红 —— 那是长度假设过期，不是功能坏了。
  const drawer = client.slice(
    client.indexOf('function SettingsDrawer('),
    client.indexOf('function ForeverPanel('),
  );
  ok('抽屉改成「外观与主题」', drawer.includes('外观与主题') || panel.includes("title: '外观与主题'"));
  ok('抽屉底部有去设置页的引导', drawer.includes('DSH 设置 → FOREVER'));
  ok('抽屉不再被 320px 裁切', !client.includes('max-height:320px'));
  ok('导航按钮换成语义图标', panel.includes('h(PaletteIcon, {'));

  const overview = await request('/api/forever/overview');
  ok('GET overview 200', overview.status === 200, `status=${overview.status}`);
  const v = overview.body.value ?? {};
  ok('overview 带 pending 四件', v.pending && ['drafts', 'proposals', 'workshop', 'total'].every((k) => typeof v.pending[k] === 'number'));
  ok('overview 的 version 与 package.json 一致', v.version === pkg.version, `${v.version} / ${pkg.version}`);
  ok('三个待办读数都包了兜底（allSettled）', routesSrc.includes('const [drafts, proposals, skills] = await Promise.allSettled(['));

  await captureDraft(settings, { intent: 'capture', text: '验收用草稿：这是一条待整理的东西，长度要够。' });
  const again = await request('/api/forever/overview');
  const p2 = again.body.value?.pending ?? {};
  ok('有草稿时 drafts 计数跟着涨', p2.drafts >= 1, `drafts=${p2.drafts}`);
  ok('total = drafts + proposals + workshop', p2.total === p2.drafts + p2.proposals + p2.workshop);
}

console.log('\n【6】U6 皮层：Markdown 阅读 + 原地改 / 归档');
{
  const made = await store.createDoc({
    bucket: 'work',
    title: '验收用档案-v7',
    description: 'U6 验收',
    triggers: ['验收用词'],
    body: '# 一级标题\n\n正文里有 **加粗** 和 `行内代码`。\n\n- 一条\n- 两条\n\n```js\nconst a = 1;\n```\n\n> 引用一句\n\n| 列 | 值 |\n| --- | --- |\n| a | 1 |\n',
  });
  ok('测试档案建好了', made.created === true, made.rel);
  const rel = made.rel;

  const read = await request(`/api/forever/doc?rel=${encodeURIComponent(rel)}`);
  const anchored = Number(read.body.value?.meta?.updatedAt) || 0;
  ok('读得到正文与版本锚', read.status === 200 && anchored > 0, String(anchored));

  const getUpdate = await request('/api/forever/doc/update', { method: 'GET' });
  ok('GET doc/update 返回 405', getUpdate.status === 405, `status=${getUpdate.status}`);
  const getArchive = await request('/api/forever/doc/archive', { method: 'GET' });
  ok('GET doc/archive 返回 405', getArchive.status === 405, `status=${getArchive.status}`);

  const traversal = await request('/api/forever/doc/update', {
    method: 'POST',
    body: { rel: '../escape.md', body: 'x' },
  });
  ok('越界路径（../）被拒', traversal.status !== 200 && String(traversal.body.error ?? '').includes('非法路径'), traversal.body.error);
  const absolute = await request('/api/forever/doc/update', {
    method: 'POST',
    body: { rel: 'C:/Windows/win.ini', body: 'x' },
  });
  ok('绝对路径被拒', absolute.status !== 200, absolute.body.error);

  const stale = await request('/api/forever/doc/update', {
    method: 'POST',
    body: { rel, title: '改标题', baseUpdatedAt: anchored - 1 },
  });
  ok('过期版本锚返回 stale 且不写盘', stale.body.value?.ok === false && stale.body.value?.reason === 'stale', stale.body.value?.reason);

  const updated = await request('/api/forever/doc/update', {
    method: 'POST',
    body: { rel, title: '验收用档案-v7（改过）', body: '# 新正文\n\n改了一句话。', baseUpdatedAt: anchored },
  });
  ok('带正确锚的更新成功', updated.body.value?.ok === true && updated.body.value?.changed === true);
  const afterUpdate = await store.readDoc(rel);
  ok('正文真的换了', afterUpdate.body.includes('改了一句话'), afterUpdate.body.slice(0, 30));
  ok('标题也换了', String(afterUpdate.meta.title).includes('改过'));
  ok('新版本锚比旧的大', Number(afterUpdate.meta.updatedAt) > anchored);

  const archived = await request('/api/forever/doc/archive', {
    method: 'POST',
    body: { rel, baseUpdatedAt: Number(afterUpdate.meta.updatedAt), reason: '验收归档' },
  });
  ok('归档成功', archived.body.value?.ok === true, archived.body.value?.movedTo);
  const listed = await store.listCortex({ withBody: false });
  ok('列表里不再有它', !listed.some((d) => d.rel === rel));
  ok('文件搬进了 archive/', String(archived.body.value?.movedTo ?? '').startsWith('archive/'));
  const archRoot = join(dataDir, 'archive');
  const days = await readdir(archRoot);
  ok('archive/<day>/ 下确实有文件', days.length > 0, days.join(','));

  ok('前端注册了两个写路由地址', client.includes("docUpdate: 'api/forever/doc/update'") && client.includes("docArchive: 'api/forever/doc/archive'"));
  ok('0 处 dangerouslySetInnerHTML', !clientCode.includes('dangerouslySetInnerHTML'));
  ok('有安全的 Markdown → HTML（mdInlineHtml / markdownHtml）',
    client.includes('function mdInlineHtml(text)') && client.includes('function markdownHtml(src)'));
  ok('链接只认 http(s)', client.includes('\\(https?:\\/\\/'));
  ok('引擎吃宿主渲染器（API.renderMarkdown）', client.includes('renderMarkdown: (text) => markdownHtml(text)'));
  ok('编辑态有 textarea', client.includes("className: 'MM_cxEditor'"));
  ok('保存带 baseUpdatedAt', client.includes('baseUpdatedAt: Number(modal.updatedAt) || 0'));
  ok('stale / 失败有回执行', client.includes('MM_cxModalErr') && client.includes('保存失败'));
  ok('归档有内联确认（不用原生 confirm）', client.includes('确认归档'));
  ok('皮层双滚动条已消除', !client.includes('max-height:calc(100vh - 340px)'));
  // 2026-12-01：皮层换成交付包 06 的定稿壳层。下面锁的是它的关键契约，
  // 不是旧版那几个类名 —— 视觉细节由 harness 截图验收。
  ok('皮层壳层接上（window.CORTEX.mount）', client.includes('window.CORTEX.mount = function (root, DATA, API = {})'));
  ok('K=1.8 / stack=1.5 常驻', client.includes('--k: 1.8') && client.includes('--stack: 1.5'));
  ok('样式收在 .cortex-root 里（不污染别的页）',
    client.includes('.cortex-root .content {') && !client.includes('\n.content {'));
  ok('满高舞台：不再写死 calc(100vh - 252px)', !client.includes('calc(100vh - 252px)'));
  ok('白质索引词接跨页跳转', client.includes('navigateToWhiteMatter(word)')
    && client.includes('onGotoWhiteMatter: goWhiteMatter'));
  ok('卸载时 destroy（铁律）', client.includes('inst?.destroy()') && client.includes('bodySeq += 1'));
  ok('正文按需读，不预载全库', client.includes('async loadBody(item)'));
  ok('深链 / 切页回来能定位', client.includes('inst.selectRel(want)'));
}

console.log('\n【7】U7 省电 + 文案 + 死代码');
{
  ok('网格动画走 translate3d', /@keyframes MM_gridFlow\{\s*0%\{transform:translate3d/.test(client));
  ok('不再动画 background-position', !client.includes('background-position:0 0,0 0'));
  ok('页面隐藏时暂停背景动画', client.includes('.MM_root[data-hidden="1"] .MM_bgGrid'));
  ok('根节点挂 data-hidden', client.includes("'data-hidden': visible ? '0' : '1'"));
  ok('支持 prefers-reduced-motion', client.includes('@media (prefers-reduced-motion: reduce)'));
  ok('will-change 只在激活时加', client.includes('.MM_root[data-active="1"] .MM_bgGrid{animation:MM_gridFlow 8s linear infinite;will-change:transform}'));

  ok('誓言不再写「不糊」', !clientCode.includes("e.sticky ? ' · 不糊'"));
  ok('余温不再每条挂「未转存」', !clientCode.includes('未转存'));
  ok('无触发词文案改为「仍可被检索」', clientCode.includes('没有白质触发词（仍可被全文与语义检索找到）'));
  ok('L2 预算不再说「实际卡在 900」', !clientCode.includes('实际卡在 900'));
  ok('模糊化说明改成三阶', clientCode.includes('原话（0~14 天）→ 模糊画面（14~60 天）→ 只剩余韵（60 天+）'));
  ok('页脚版本号来自 overview', clientCode.includes('FOREVER v${data?.version'));
  ok('硬编码 v2.1.0 已清', !clientCode.includes('FOREVER v2.1.0'));
  ok('DocView 死代码已删', !clientCode.includes('function DocView'));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
