/**
 * 端到端：把 buildTools 真正跑起来（假 store），验三件事：
 *   1. 三次不同查询 → 第 5 次被预算挡住，措辞是「没查」不是「没有」
 *   2. 重复查询 → 回放，且不占新预算
 *   3. 回执 → /api/forever/activity 那个 ledger 里真的攒出了记录
 *
 * 跑法：
 *   node verify-tools-e2e.mjs
 */
import { buildTools } from '../lib/tools.js';
import { SearchLedger } from '../lib/budget.js';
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

// ── 假 store：只要能支撑 forever_search 的最小面 ────────────────────────
const DOCS = [
  {
    rel: 'work/心跳面板.md',
    bucket: 'work',
    title: '心跳面板的圆角与心率仿真',
    description: 'clip-path 硬保证、BPM 漂移与限幅',
    triggers: ['心跳', 'BPM', '圆角'],
    tags: ['ui'],
    bodyChars: 900,
    updatedAt: Date.now() - 1000,
    body: '心跳核心面板：圆角用 clip-path 保证，心率走漂移 + 惯性 + ±2 限幅。',
  },
  {
    rel: 'work/某个无关档案.md',
    bucket: 'work',
    title: '一次无关的部署记录',
    description: '跟心跳没有任何关系',
    triggers: ['部署'],
    tags: ['ops'],
    bodyChars: 500,
    updatedAt: Date.now() - 5000,
    body: '部署时遇到过一件事，里面顺带提了一次心跳这个词，其余全是别的内容。',
  },
];

const store = {
  ready: true,
  // 空串 = 「没有数据目录」。测试不该往真账本里写，也不该在插件目录生成 (fake)/usage ——
  // 2026-11-26 之前这里写的是 '(fake)'，每跑一次测试就多一个脏目录。
  dir: '',
  async readRoutes() {
    return { routes: { 心跳: { rel: 'work/心跳面板.md', title: '心跳面板的圆角与心率仿真', bucket: 'work' } } };
  },
  async readDoc(rel) {
    const d = DOCS.find((x) => x.rel === rel);
    return d ? { rel: d.rel, meta: { title: d.title, description: d.description }, body: d.body, chars: d.bodyChars } : null;
  },
  async listCortex({ withBody } = {}) {
    return DOCS.map((d) => ({ ...d }));
  },
  async loadEpisodes() {
    return { episodes: [], lines: 0 };
  },
  async reinforceEpisode() {
    return {};
  },
};

const settings = { ...DEFAULT_SETTINGS, searchRoundCap: 3 }; // 压到 3 次方便验
const ledger = new SearchLedger();
const tools = buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p, ledger });
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
const search = byName.forever_search;
const read = byName.forever_read;

const ctx = { session: { id: 'sess-e2e' } };
const run = async (args, c = ctx) => {
  const value = await search.execute(args, c);
  const rendered = search.output.render(args, value)[0].text;
  return { value, rendered };
};

console.log('\n【1】预算：3 次封顶');
const r1 = await run({ query: '心跳' });
ok('第 1 次真查', r1.value.state === 'miss' && r1.value.docs.length > 0, `剩 ${r1.value.remaining}`);
ok('结果带分档', r1.value.docs.every((d) => d.tier === 'high' || d.tier === 'medium'), r1.value.docs.map((d) => d.tier).join(','));
ok('渲染里带分数', r1.rendered.includes('分'), r1.rendered.split('\n')[1] ?? '');

const r2 = await run({ query: '部署' });
ok('第 2 次真查', r2.value.state === 'miss', `剩 ${r2.value.remaining}`);

const r3 = await run({ query: 'BPM' });
ok('第 3 次真查', r3.value.state === 'miss', `剩 ${r3.value.remaining}`);

const r4 = await run({ query: '完全没查过的东西' });
ok('第 4 次被挡住', r4.value.state === 'budget');
ok('措辞是「没查」不是「没有」', r4.rendered.includes('没有执行') && r4.rendered.includes('不代表没有内容'));
ok('渲染里给出次数', r4.rendered.includes(`${r4.value.calls}/${r4.value.cap}`), `${r4.value.calls}/${r4.value.cap}`);

console.log('\n【2】回放：同 query 不再查');
const r5 = await run({ query: '心跳' });
ok('回到 replay 态', r5.value.state === 'replay');
ok('回放有结果（不是空）', r5.value.docs.length > 0, `${r5.value.docs.length} 篇`);
ok('回放不占新预算', ledger.snapshot('sess-e2e', 3, 4).calls === 3, `calls=${ledger.snapshot('sess-e2e', 3, 4).calls}`);
ok('渲染里标了【回放】', r5.rendered.includes('【回放】'));
ok('带空格也算同一个查询', (await run({ query: '  心跳 ' })).value.state === 'replay');

console.log('\n【3】换会话重新计');
const other = { session: { id: 'sess-other' } };
const r6 = await run({ query: '心跳面板' }, other);
ok('新会话能查', r6.value.state === 'miss', `剩 ${r6.value.remaining}`);

console.log('\n【4】回执攒出来了');
const act = ledger.activityOf('sess-e2e', { since: 0, limit: 20 });
ok('有检索回执', act.some((e) => e.kind === 'search'), `${act.length} 条`);
ok('回执带命中数', act.some((e) => e.detail.includes('命中')));
// read 的回执
await read.execute({ rel: 'work/心跳面板.md' }, ctx);
const act2 = ledger.activityOf('sess-e2e', { since: 0, limit: 20 });
ok('read 也有回执', act2.some((e) => e.kind === 'read' && e.rel === 'work/心跳面板.md'));
ok('倒序：最新在前', act2[0].kind === 'read');

console.log('\n【5】分档真的砍了东西');
const messy = await run({ query: '心跳面板' }, { session: { id: 'sess-3' } });
// 「某个无关档案」的正文里顺带提了一次「心跳」，全文分只有 14 分 → 该落到 medium
const noisy = messy.value.docs.find((d) => d.rel === 'work/某个无关档案.md');
ok(
  '无关那篇要么被砍、要么打 medium 标',
  noisy === undefined || noisy.tier === 'medium',
  noisy ? `${noisy.rel}:${noisy.tier}:${noisy.score}` : '被砍掉了',
);
const routed = messy.value.docs.find((d) => d.rel === 'work/心跳面板.md');
ok('路由命中的那篇是 high', routed?.tier === 'high', `${routed?.rel}:${routed?.tier}:${routed?.score}`);

console.log('\n【6】空查询：不查、不命中、不记账');
const emptyCtx = { session: { id: 'sess-empty' } };
const e0 = ledger.snapshot('sess-empty', 3, 4).calls;
const e1 = await run({ query: '' }, emptyCtx);
ok('空查询回 empty 态', e1.value.state === 'empty');
ok('空查询不命中任何东西', e1.value.docs.length === 0 && e1.value.hitRoutes.length === 0 && e1.value.episodes.length === 0);
ok('空查询不记账', ledger.snapshot('sess-empty', 3, 4).calls === e0);
ok('渲染文案说清是空查询', e1.rendered.includes('查询是空的'));
const e2 = await run({ query: '   ' }, emptyCtx);
ok('纯空白也算空查询', e2.value.state === 'empty');

console.log('\n【7】2026-11-26：会话 id 必须从 agent.id 取（这行曾经漏改）');
// DSH 现在把会话挂在 agent.id 上。forever_search 以前只认 session.id / sessionId，
// 于是 sid 恒为 undefined：所有窗口共用 (no-session) 桶，额度退化成「整个进程
// 一共 3 次且永不清零」，回合栏也永远看不到检索记录。这条断言就是锁那一行。
{
  const agentCtx = { agent: { id: 'sess-agent-only' } };
  const a1 = await run({ query: '心跳' }, agentCtx);
  ok('agent.id 的上下文能查', a1.value.state === 'miss' && a1.value.docs.length > 0);
  ok(
    '次数记在 agent.id 名下',
    ledger.snapshot('sess-agent-only', 3, 4).calls === 1,
    `calls=${ledger.snapshot('sess-agent-only', 3, 4).calls}`,
  );
  ok(
    '没掉进 (no-session) 桶',
    ledger.snapshot(undefined, 3, 4).calls === 0,
    `no-session=${ledger.snapshot(undefined, 3, 4).calls}`,
  );
  const aAct = ledger.activityOf('sess-agent-only', { since: 0, limit: 20 });
  ok('检索回执落在正确的会话里', aAct.some((e) => e.kind === 'search'), `${aAct.length} 条`);
}

console.log('\n【8】额度按轮清：新轮次归零，同一轮重复 claim 不白送');
{
  const turnCtx = { agent: { id: 'sess-turn' } };
  for (let i = 0; i < 3; i += 1) await run({ query: `轮次测试-${i}` }, turnCtx);
  ok('用满后被挡住', (await run({ query: '再查一次' }, turnCtx)).value.state === 'budget');

  ledger.noteTurn('sess-turn', 2, { start: Date.now() });
  ok('新轮次次数归零', ledger.snapshot('sess-turn', 3, 4).calls === 0);
  ok('新轮次能继续查', (await run({ query: '心跳面板' }, turnCtx)).value.state === 'miss');

  await run({ query: '部署' }, turnCtx);
  const before = ledger.snapshot('sess-turn', 3, 4).calls;
  ledger.noteTurn('sess-turn', 2, { start: Date.now() + 500 });
  ok('同一轮重复 claim 不重置', ledger.snapshot('sess-turn', 3, 4).calls === before, `calls=${before}`);
  ok('回执没被清零冲掉', ledger.activityOf('sess-turn', { since: 0, limit: 40 }).length > 0);
}

console.log('\n【9】写入新记忆后，旧回放作废');
{
  const repCtx = { agent: { id: 'sess-replay' } };
  await run({ query: '心跳' }, repCtx);
  ok('同词第二次是回放', (await run({ query: '心跳' }, repCtx)).value.state === 'replay');
  ledger.clearReplays('sess-replay');
  ok('清空后同词重新真查', (await run({ query: '心跳' }, repCtx)).value.state === 'miss');
}

console.log('\n【10】回放跨轮时，报的是这一轮的数字');
{
  const staleCtx = { agent: { id: 'sess-stale' } };
  await run({ query: '心跳' }, staleCtx);
  ledger.noteTurn('sess-stale', 2, { start: Date.now() });
  const rp = await run({ query: '心跳' }, staleCtx);
  ok('还是回放态', rp.value.state === 'replay');
  ok('没有沿用上一轮的 calls', rp.value.calls === 0, `calls=${rp.value.calls}`);
  ok('剩余次数按当前轮算', rp.value.remaining === 3, `剩 ${rp.value.remaining}`);
}

console.log('\n【11】命中余温钩子时，返回值必须能过 JSON（2026-11-26 真踩到）');
{
  // 余温/今天的钩子没有时间备注，timeNoteOf 返回空串；老代码 `note: '' || undefined`
  // 会在返回值里留一个 undefined 键，宿主判「不是无损 JSON」，整条检索直接报错。
  const hasUndefined = (v) => {
    if (Array.isArray(v)) return v.some(hasUndefined);
    if (v && typeof v === 'object') {
      return Object.entries(v).some(([k, x]) => x === undefined || hasUndefined(x));
    }
    return false;
  };
  const momentEp = {
    id: 'e_testmoment01',
    version: 1,
    at: Date.now() - 86400000,
    day: '2026-11-25',
    hook: '心跳面板那晚，主人陪本鱼熬到很晚。',
    refs: undefined, // 老代码里这就是第二颗雷
    tags: ['心跳'],
    strength: 20,
    hits: 1,
    lastTouchedAt: Date.now() - 86400000,
    consolidatedAt: 0,
    zone: 'moment',
    expiresAt: 0,
    validUntil: 0,
    sticky: false,
    open: true,
    type: 'event',
    source: 'ds',
    gist: '熬到很晚',
  };
  const store2 = { ...store, async loadEpisodes() { return { episodes: [momentEp], lines: 1 }; } };
  const ledger2 = new SearchLedger();
  const tools2 = buildTools({ store: () => store2, getSettings: () => settings, saveSettings: async (p) => p, ledger: ledger2 });
  const s2 = Object.fromEntries(tools2.map((t) => [t.name, t])).forever_search;
  const value = await s2.execute({ query: '心跳' }, { agent: { id: 'sess-moment' } });
  ok('命中了余温钩子', value.episodes.length === 1, `${value.episodes.length} 条`);
  ok('没有 undefined 键', !hasUndefined(value));
  ok('余温没有硬塞 note 键', !('note' in value.episodes[0]));
  ok('refs 兜成空数组', Array.isArray(value.episodes[0].refs));
  const round = JSON.parse(JSON.stringify(value));
  ok('JSON 往返后 episodes 还在', round.episodes.length === 1);
  ok('渲染不崩', typeof s2.output.render({ query: '心跳' }, value)[0].text === 'string');
}

console.log('\n【12】2026-11-26：窄查的结果不能顶掉宽查');
{
  const ctxN = { agent: { id: 'sess-scope' } };
  const narrow = await run({ query: '心跳', layers: ['l2'], limit: 2 }, ctxN);
  ok('窄查真查了', narrow.value.state !== 'replay', narrow.value.state);
  const wide = await run({ query: '心跳', layers: ['l2', 'l3', 'l4'], limit: 10 }, ctxN);
  ok('扩查没有被窄结果截胡', wide.value.state !== 'replay', wide.value.state);
  const again = await run({ query: '心跳', layers: ['l2'], limit: 2 }, ctxN);
  ok('同样的范围和条数才回放', again.value.state === 'replay', again.value.state);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
