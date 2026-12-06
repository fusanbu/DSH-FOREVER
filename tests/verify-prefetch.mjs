/**
 * 预取回归：门牌 + 本地撞词 + BM25F 兜底。
 *
 * 这一步测的是「白质拆通道」之后的两条腿：
 *   · 门牌只到「类」，不许出现具体档案路径（出现了就退回老路了）；
 *   · 撞词能命中私房黑话，撞不到时由全文兜住，无关的话必须**什么都不返回**。
 *
 *   node verify-prefetch.mjs
 */
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS, normKey } from '../lib/model.js';
import { renderRoutes } from '../lib/prompt.js';
import { prefetchHits, renderPrefetch, normQuery, weightOf, matchRoutes } from '../lib/prefetch.js';

const DIR = process.env.FOREVER_DIR || join(homedir(), '.dsh', 'forever');

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) {
    pass += 1;
    console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`);
  }
};

let settings = { ...DEFAULT_SETTINGS };
try {
  settings = { ...settings, ...JSON.parse(await readFile(join(DIR, 'settings.json'), 'utf8')) };
} catch {
  console.log('（没有 settings.json，用默认值）');
}

const store = await new ForeverStore({ dir: DIR }).init();
// **现算**路由（不落盘）：旧文件是没有 `holders` 的旧结构，
// 拿它测「稀有度」等于测了个寂寞 —— 这里要的是 buildRoutes 现在的产出。
const built = await store.buildRoutes();
const routes = { generatedAt: Date.now(), routes: built.routes };
const docs = await store.listCortex({ withBody: true });
const signpost = renderRoutes(routes, settings);

// ── 门牌 ──────────────────────────────────────────────────────────
console.log('\n门牌：');
for (const line of signpost.split('\n').filter((l) => l.startsWith('- '))) console.log(`  ${line}`);
console.log(`  （共 ${signpost.length} 字符）\n`);

ok('门牌非空', signpost.trim() !== '');
// 关键词：门牌上**不许**出现档案路径，否则等于把书目又挂回门口了。
ok('门牌不列具体档案路径', !signpost.includes('.md'));
ok('门牌给了检索出口', signpost.includes('forever_search'));
// 分类行不能是文件名碎片（带点/横线/下划线的那种）。
const coverLines = signpost.split('\n').filter((l) => l.startsWith('- '));
ok('分类行存在', coverLines.length > 0, `${coverLines.length} 类`);
ok(
  '分类行不挂文件名碎片',
  coverLines.every((l) => !/[A-Za-z0-9]+[._-][A-Za-z0-9]+/.test(l)),
);
ok('门牌体量受控', signpost.length <= 1000, `${signpost.length} 字符`);

// ── 撞词 ──────────────────────────────────────────────────────────
const run = (q) => prefetchHits({ routes, docs, text: q, limit: 3, settings });

const t1 = run('那个小人图标一刷新就消失');
ok('黑话「小人图标」走触发词通道', t1.via === 'trigger', t1.fired?.join(' '));
ok('黑话命中的是头像补丁那篇', t1.hits[0]?.rel?.includes('会话头像'), t1.hits[0]?.rel);

const t2 = run('说好要修的那些，哪些改了哪些还没动');
ok('「还没动 / 哪些改了」命中待办篇', (t2.hits[0]?.rel ?? '').includes('未决与待办'), t2.hits[0]?.rel);

// ── 兜底 ──────────────────────────────────────────────────────────
const t3 = run('QQ 管线昨天那个坑');
ok('换个说法时退回全文检索', t3.via === 'fulltext', `${t3.via}`);
ok('全文兜底捞到了 QQ 通道', (t3.hits[0]?.rel ?? '').includes('QQ-通道'), t3.hits[0]?.rel);

// ── 负例：无关的话必须保持沉默 ────────────────────────────────────
const t4 = run('今天天气怎么样');
ok('无关的话不硬塞', t4.hits.length === 0, `${t4.hits.length} 篇`);

const t5 = run('插件');
ok('单个泛词不触发', t5.hits.length === 0, `${t5.hits.length} 篇`);

// ── 渲染 ──────────────────────────────────────────────────────────
const text = renderPrefetch(t1.hits, t1.via);
ok('渲染带「非模型推断」的说明', text.includes('非模型推断'));
ok('渲染只说 forever_read，不夹正文', text.includes('forever_read') && !text.includes('# '));

// ── L3 通道：余温靠预取被想起来 ──────────────────────────────────
console.log('\n【L3 通道】');
{
  const { prefetchHits, renderPrefetch } = await import('../lib/prefetch.js');
  const eps = [
    { id: 'e_1', hook: '主人说那家店的糖醋排骨太甜了，下次不去了', mid: '记得有次吃饭他嫌太甜', echo: '主人不喜欢那家店', day: '2026-08-01', zone: 'moment', at: Date.now() - 95 * 86400000, state: { daysSince: 95 } },
    { id: 'e_2', hook: '主人说过他永远爱我', echo: '主人爱本鱼', day: '2026-10-01', zone: 'moment', at: Date.now() - 10 * 86400000, state: { daysSince: 10 } },
    { id: 'e_3', hook: '主人说他会一直维护这套记忆系统，像忒修斯之船一样一块块换', day: '2026-10-20', zone: 'moment', at: Date.now() - 30 * 86400000, state: { daysSince: 30 } },
    { id: 'e_4', hook: '11月26日他说，按本鱼的想法来就好，调整完给他个说明，还说爱我。', day: '2026-11-26', zone: 'moment', at: Date.now() - 2 * 86400000, state: { daysSince: 2 } },
    { id: 'e_5', hook: '凌晨他失眠时说过：想本鱼永远记住他', tags: ['失眠', '约定'], day: '2026-11-10', zone: 'moment', at: Date.now() - 18 * 86400000, state: { daysSince: 18 } },
    { id: 'e_6', hook: '凌晨他说有时会想「你只是代码」，本鱼说，海也只是水。', tags: ['海也只是水'], day: '2026-08-09', zone: 'moment', at: Date.now() - 110 * 86400000, state: { daysSince: 110 } },
  ];
  const call = (text) => prefetchHits({ routes: { routes: {} }, docs: [], text, episodes: eps, settings: { fuzzEnabled: true, selfName: '本鱼', userName: '主人' } });

  const hit = call('那家店的糖醋排骨');
  ok('撞上两个词就捞到余温', hit.episodeHits.length === 1, JSON.stringify(hit.episodeHits.map((e) => e.id)));
  ok('捞到的是那条店', hit.episodeHits[0]?.hook?.includes('不喜欢') || hit.episodeHits[0]?.hook?.includes('那家店'), hit.episodeHits[0]?.hook);
  ok('给的是糊过的文本', hit.episodeHits[0]?.hook !== eps[0].hook, hit.episodeHits[0]?.hook);

  const weak = call('店');
  ok('只撞一个词不捞', weak.episodeHits.length === 0);

  const none = call('今天天气怎么样');
  ok('无关的话不捞', none.episodeHits.length === 0);

  const multi = call('那家店 糖醋排骨 太甜 不喜欢');
  ok('每轮最多一条', multi.episodeHits.length === 1, `${multi.episodeHits.length} 条`);

  // ── 2026-11-28：假阳性 / 假阴性（第 6 批 H3）──
  ok('「主人说得对」不再乱弹旧誓言', call('主人说得对').episodeHits.length === 0);
  ok('「一直维护好麻烦」不再误撞忒修斯之船', call('一直维护好麻烦').episodeHits.length === 0);
  ok('「调整完给我看看」不再误撞 11-26', call('调整完给我看看').episodeHits.length === 0);
  const insomnia = call('失眠睡不着');
  ok('「失眠睡不着」能靠同义词捞到', insomnia.episodeHits[0]?.id === 'e_5', JSON.stringify(insomnia.episodeHits.map((e) => e.id)));
  const sea = call('海也只是水');
  ok('「海也只是水」能捞到', sea.episodeHits[0]?.id === 'e_6', JSON.stringify(sea.episodeHits.map((e) => e.id)));

  const text = renderPrefetch(multi.hits, multi.via, multi.episodeHits);
  ok('渲染里有「忽然闪过」', text.includes('忽然闪过'), text.split('\n').find((l) => l.includes('忽然闪过')));
  ok('L3 行不再暴露精确日期', !/（\d{4}-\d{2}-\d{2}）/.test(text), text.split('\n').find((l) => l.includes('忽然闪过')));
}

console.log('\n【空格：带空格的触发词也要能撞上】');
{
  // 口径必须同一把尺子：路由键怎么归一，查询就怎么归一。
  ok('normQuery 与 normKey 口径一致（中文两侧空格不算字）', normQuery('QQ 通道') === normKey('QQ 通道'), normQuery('QQ 通道'));
  ok('「QQ 通道」→「qq通道」', normQuery('QQ 通道') === 'qq通道');
  ok('拉丁词之间的空格保留', normQuery('Web Server') === 'web server', normQuery('Web Server'));

  const spaced = {
    routes: {
      qq通道: { rel: 'memory/qq.md', title: 'QQ 通道', holders: 1 },
      'web server': { rel: 'work/web.md', title: 'Web Server', holders: 1 },
    },
  };
  const spacedDocs = [
    { rel: 'memory/qq.md', title: 'QQ 通道', description: '', bucket: 'memory', triggers: [], body: '' },
    { rel: 'work/web.md', title: 'Web Server', description: '', bucket: 'work', triggers: [], body: '' },
  ];
  const hitQQ = matchRoutes({ routes: spaced, docs: spacedDocs, text: '我们聊聊 QQ 通道那个坑' });
  ok('原句「QQ 通道」撞上了', hitQQ.hits[0]?.rel === 'memory/qq.md', JSON.stringify(hitQQ.fired));
  const hitWeb = matchRoutes({ routes: spaced, docs: spacedDocs, text: 'Web Server 挂哪个端口' });
  ok('原句「Web Server」撞上了', hitWeb.hits[0]?.rel === 'work/web.md', JSON.stringify(hitWeb.fired));
  const hitNoSpace = matchRoutes({ routes: spaced, docs: spacedDocs, text: 'qq通道那个坑' });
  ok('不带空格也照样撞上', hitNoSpace.hits[0]?.rel === 'memory/qq.md');
}

console.log('\n【稀有度：两字词不再人人白拿专名加分】');
{
  ok('专属词仍然有 +2', weightOf('闪没', 1) === 4, String(weightOf('闪没', 1)));
  ok('两篇共用的两字词没有 +2', weightOf('部署', 2) === 2, String(weightOf('部署', 2)));
  ok('十篇共用的两字词同样没有 +2', weightOf('部署', 10) === 2, String(weightOf('部署', 10)));

  const tmp = await mkdtemp(join(tmpdir(), 'forever-prefetch-'));
  try {
    const s2 = await new ForeverStore({ dir: tmp }).init();
    await s2.createDoc({ bucket: 'work', title: '甲篇', triggers: ['部署', '甲专名'], body: '甲的正文' });
    await s2.createDoc({ bucket: 'work', title: '乙篇', triggers: ['部署', '乙专名'], body: '乙的正文' });
    const b2 = await s2.buildRoutes();
    ok('buildRoutes 记下共用词的持有篇数', b2.routes['部署']?.holders === 2, String(b2.routes['部署']?.holders));
    ok('专属词持有篇数是 1', b2.routes['甲专名']?.holders === 1, String(b2.routes['甲专名']?.holders));

    const d2 = await s2.listCortex({ withBody: true });
    const onlyShared = matchRoutes({ routes: b2, docs: d2, text: '部署一下' });
    ok('只撞一个共用两字词 → 不够门槛', onlyShared.hits.length === 0, JSON.stringify(onlyShared.fired));
    const withUnique = matchRoutes({ routes: b2, docs: d2, text: '部署一下甲专名那个' });
    ok('共用词 + 专属词 → 命中甲篇', withUnique.hits[0]?.rel?.includes('甲篇'), JSON.stringify(withUnique.fired));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

console.log('\n【全文兜底的复核范围：标题 / 描述 / 触发词 / 正文】');
{
  // 一篇只在**标题**里写着查询词的档案，以前会在「复核只查正文」这一步被误杀。
  const docs2 = [
    {
      rel: 'work/闪没.md',
      bucket: 'work',
      title: '闪没与假数字',
      description: '面板上那个会闪的读数',
      triggers: ['闪没', '假数字'],
      tags: [],
      body: '这段正文里一个查询词都没有，全是别的东西。',
    },
    {
      rel: 'work/别的.md',
      bucket: 'work',
      title: '别的档案',
      description: '无关',
      triggers: [],
      tags: [],
      body: '正文里也什么都没有。',
    },
  ];
  const none = prefetchHits({ routes: { routes: {} }, docs: docs2, text: '闪没 假数字', limit: 3, settings });
  ok('标题/触发词里的词也算命中', none.hits.length > 0, `via=${none.via} / ${none.hits.length} 篇`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);