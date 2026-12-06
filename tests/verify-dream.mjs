/**
 * 梦境的地基：账本记命中词 + 提案换锁（source / evidence）+ 钩子提案的施工。
 *   node verify-dream.mjs
 *
 * 这一版**不做梦本身**，只验它要踩的三块砖：
 *   1. 草稿提案靠 draftIds 挡后门；梦境提案靠 evidence 挡，强度一样。
 *   2. 动作和证据必须对得上（episode 证据只能配 episode 动作）。
 *   3. 施工带版本锚，并且是**追加新版本**，旧行一个字不动。
 */
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS, localDay } from '../lib/model.js';
import { createProposal, listProposals } from '../lib/proposals.js';
import { appendUsage } from '../lib/usage.js';
import { scanStaleEpisodes, scanDreams, scanDeadRoutes, scanRouteConflicts, scanDuplicates, scanDeadAssertions, scanContractOneshot, scanContractDrift } from '../lib/dream.js';
import { openDream, noteDreamProposal, noteDreamSkip, listDreams } from '../lib/dream-report.js';
import { dreamDueAt, renderDreamNudge } from '../lib/dream-schedule.js';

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

const dir = await mkdtemp(join(tmpdir(), 'forever-dream-'));
const settings = { ...DEFAULT_SETTINGS, dataDir: dir };

try {
  const st = await new ForeverStore({ dir }).init();

  console.log('\n【1】两扇门，两把锁');
  const noDraft = await createProposal(settings, { title: 't', body: 'b' });
  ok('草稿提案没草稿 → 拒', noDraft.ok === false, String(noDraft.error));

  const noEv = await createProposal(settings, { source: 'dream', title: 't', body: 'b' });
  ok('梦境提案没证据 → 拒', noEv.ok === false && /evidence/.test(String(noEv.error)), String(noEv.error));

  const badEv = await createProposal(settings, {
    source: 'dream',
    title: 't',
    body: 'b',
    evidence: { kind: 'route', rel: 'a/b.md' },
  });
  ok('route 证据没有 keys → 拒', badEv.ok === false, String(badEv.error));

  console.log('\n【2】动作与证据必须对得上');
  const cross1 = await createProposal(settings, {
    source: 'dream',
    action: 'episode',
    title: 't',
    body: 'b',
    evidence: { kind: 'doc', rel: 'a/b.md' },
  });
  ok('episode 动作配 doc 证据 → 拒', cross1.ok === false, String(cross1.error));

  const cross2 = await createProposal(settings, {
    source: 'dream',
    action: 'update',
    title: 't',
    body: 'b',
    evidence: { kind: 'episode', episodeId: 'e_x' },
  });
  ok('update 动作配 episode 证据 → 拒', cross2.ok === false, String(cross2.error));

  console.log('\n【3】建一条真的钩子提案');
  const ep = await st.appendEpisode({
    id: 'e_dreamtest',
    version: 1,
    hook: '明天要一起讨论 L4 的整理按钮',
    zone: 'todo',
    at: Date.now() - 3 * 86400000,
  });
  ok('钩子写进去了', typeof ep.id === 'string' && ep.version === 1);

  const made = await createProposal(settings, {
    source: 'dream',
    action: 'episode',
    title: 'L3 惦记 · 时间已经过了',
    body: '11-05 已经讨论过 L4 整理按钮',
    evidence: {
      kind: 'episode',
      episodeId: ep.id,
      version: ep.version,
      zone: 'todo',
      before: '明天要一起讨论 L4 的整理按钮',
      why: '写入已 3 天，「明天」早过了',
    },
  });
  ok('梦境提案建得起来', made.ok === true, String(made.error));
  ok('来源标成 dream', made.proposal?.source === 'dream');
  ok('证据落盘了', made.proposal?.evidence?.kind === 'episode' && made.proposal.evidence.episodeId === ep.id);
  ok('挂在 pending 里', (await listProposals(settings, { limit: 10 })).some((p) => p.id === made.proposal.id));

  console.log('\n【4】施工：追加新版本，不覆盖');
  const built = await st.applyEpisodeProposal(made.proposal);
  ok('施工成功', built.ok === true, JSON.stringify(built));
  ok('是 episode 动作', built.action === 'episode');
  ok('版本涨到 2', built.version === 2);

  const { episodes } = await st.loadEpisodes();
  const live = episodes.find((e) => e.id === ep.id);
  ok('读到的是新内容', live?.hook === '11-05 已经讨论过 L4 整理按钮', String(live?.hook));

  const today = localDay(new Date());
  const raw = (await readFile(join(dir, `episodic/${today}.jsonl`), 'utf8')).trim().split('\n');
  ok('磁盘上两行都在（旧的没删）', raw.length === 2, `${raw.length} 行`);
  const rows = raw.map((l) => JSON.parse(l));
  ok('旧那行原话还在', rows.some((r) => r.hook === '明天要一起讨论 L4 的整理按钮' && r.version === 1));
  ok('新那行带 supersedes', rows.some((r) => r.version === 2 && r.supersedes === ep.id));

  console.log('\n【5】版本锚：拿旧图纸改不了新内容');
  const staleProposal = await createProposal(settings, {
    source: 'dream',
    action: 'episode',
    title: 'x',
    body: 'y',
    evidence: { kind: 'episode', episodeId: ep.id, version: 1, before: '…', why: '…' },
  });
  const stale = await st.applyEpisodeProposal(staleProposal.proposal);
  ok('版本对不上 → stale', stale.ok === false && stale.reason === 'stale', JSON.stringify(stale));

  const missing = await st.applyEpisodeProposal({
    action: 'episode',
    body: 'y',
    evidence: { kind: 'episode', episodeId: 'e_notexist' },
  });
  ok('钩子没了 → missing', missing.ok === false && missing.reason === 'missing');

  const empty = await st.applyEpisodeProposal({ action: 'episode', body: '', evidence: { kind: 'episode', episodeId: ep.id } });
  ok('没 body → invalid', empty.ok === false && empty.reason === 'invalid');

  console.log('\n【6】账本：记下命中了哪些词');
  await appendUsage(settings, {
    kind: 'search',
    at: Date.now(),
    query: '拍照怎么调',
    state: 'hit',
    hits: 2,
    filtered: 0,
    routes: 2,
    routeKeys: ['拍照', '自拍', '拍照'],
    ms: 12,
  });
  const usageRaw = (await readFile(join(dir, `usage/${localDay(new Date())}.jsonl`), 'utf8')).trim().split('\n');
  const last = JSON.parse(usageRaw[usageRaw.length - 1]);
  ok('routeKeys 落盘了', Array.isArray(last.routeKeys) && last.routeKeys.length === 2, JSON.stringify(last.routeKeys));
  ok('同一个词去重了', last.routeKeys.join(',') === '拍照,自拍');
  ok('原来的 routes 计数还在', last.routes === 2);
console.log('\n【10】换词提案：只动触发词，正文一个字不动');
{
  const doc = await st.createDoc({
    bucket: 'work',
    title: '拍照手册',
    description: '拍合照怎么调',
    triggers: ['拍照', '自拍'],
    tags: ['测试'],
    body: '正文这一行不许动。',
  });
  ok('档案建起来了', doc.created === true, String(doc.rel));

  const live = await st.readDoc(doc.rel);
  const anchor = Number(live.meta?.updatedAt) || 0;

  const made = await createProposal(settings, {
    source: 'dream',
    action: 'retrigger',
    rel: doc.rel,
    title: '换触发词 · 拍照手册',
    triggers: ['出片', '调色'],
    evidence: { kind: 'route', rel: doc.rel, keys: ['自拍'], beforeUpdatedAt: anchor, why: '「自拍」一次没响过' },
  });
  ok('retrigger 提案建得起来', made.ok === true, String(made.error));
  ok('不需要 body', made.ok === true && (made.proposal.body ?? '') === '');

  const built = await st.applyRetriggerProposal(made.proposal);
  ok('施工成功', built.ok === true, JSON.stringify(built));

  const after = await st.readDoc(doc.rel);
  ok('触发词换了', JSON.stringify(after.meta.triggers) === JSON.stringify(['出片', '调色']), JSON.stringify(after.meta.triggers));
  ok('正文一个字没动', after.body.trim() === '正文这一行不许动。', after.body.trim());
  ok('描述也没被动过', after.meta.description === '拍合照怎么调', String(after.meta.description));

  const stale = await createProposal(settings, {
    source: 'dream',
    action: 'retrigger',
    rel: doc.rel,
    title: 'x',
    triggers: ['y'],
    evidence: { kind: 'route', rel: doc.rel, keys: ['x'], beforeUpdatedAt: 1, why: '…' },
  });
  const r2 = await st.applyRetriggerProposal(stale.proposal);
  ok('锚不对 → stale', r2.ok === false && r2.reason === 'stale', JSON.stringify(r2));

  const bad = await createProposal(settings, {
    source: 'dream',
    action: 'retrigger',
    rel: doc.rel,
    title: 'x',
    triggers: [],
    evidence: { kind: 'route', rel: doc.rel, keys: ['x'], why: '…' },
  });
  ok('没给新词 → 拒', bad.ok === false, String(bad.error));
}

console.log('\n【11】只改一句：必须唯一匹配，模棱两可就拒');
{
  const doc = await st.createDoc({
    bucket: 'memory',
    title: '上限口径',
    description: '上限是多少',
    triggers: ['上限口径'],
    tags: [],
    body: '上限是 1200 字。\n这条不改。\n末尾也是 1200 字。',
  });
  const d = await st.readDoc(doc.rel);
  const anchor = Number(d.meta.updatedAt) || 0;

  const p = await createProposal(settings, {
    source: 'dream',
    action: 'patch-body',
    rel: doc.rel,
    title: '改一句 · 上限口径',
    patch: { before: '上限是 1200 字。', after: '上限是常驻总和的 25%。' },
    evidence: { kind: 'doc', rel: doc.rel, beforeUpdatedAt: anchor, why: '口径已经改成比例了' },
  });
  ok('patch-body 提案建得起来', p.ok === true, String(p.error));
  ok('不用抄整篇正文', (p.proposal.body ?? '') === '');

  const r = await st.patchDocBody(doc.rel, { before: p.proposal.patch.before, after: p.proposal.patch.after, baseUpdatedAt: anchor });
  ok('改成功', r.ok === true, JSON.stringify(r));
  const after = await st.readDoc(doc.rel);
  ok('那一句变了', after.body.includes('25%'));
  ok('别的句子一个没动', after.body.includes('这条不改。') && after.body.includes('末尾也是 1200 字。'), after.body);

  const miss = await st.patchDocBody(doc.rel, { before: '根本不存在的句子', after: 'x' });
  ok('找不到 → not-found', miss.ok === false && miss.reason === 'not-found', JSON.stringify(miss));

  const twice = await st.createDoc({ bucket: 'memory', title: '重复句', triggers: ['重复句测试'], body: 'A句。\n中间。\nA句。' });
  const amb = await st.patchDocBody(twice.rel, { before: 'A句。', after: 'B句。' });
  ok('出现两次 → ambiguous（不改错）', amb.ok === false && amb.reason === 'ambiguous', JSON.stringify(amb));
  const still = await st.readDoc(twice.rel);
  ok('ambiguous 时正文一个字没动', still.body.includes('A句。'));

  const stale = await st.patchDocBody(doc.rel, { before: '这条不改。', after: 'x', baseUpdatedAt: 1 });
  ok('锚不对 → stale', stale.ok === false && stale.reason === 'stale');
}

console.log('\n【12】整篇过时：搬进 archive，检索里没了');
{
  const victim = await st.createDoc({
    bucket: 'memory',
    title: '过期的一篇',
    description: '旧口径',
    triggers: ['过期的一篇'],
    body: '这里是 1200 字上限的旧说法。',
  });
  const before = await st.listCortex();
  ok('搬之前列表里有它', before.some((x) => x.rel === victim.rel));

  const moved = await st.archiveDoc(victim.rel, { reason: '被比例口径取代' });
  ok('搬走成功', moved.ok === true, JSON.stringify(moved));
  ok('落在 archive 下', /^archive\/\d{4}-\d{2}-\d{2}\//.test(moved.movedTo ?? ''), moved.movedTo);

  const after = await st.listCortex();
  ok('皮层列表里没了', !after.some((x) => x.rel === victim.rel));
  ok('直接读也读不到了', (await st.readDoc(victim.rel)) === null);
  const day = localDay(new Date());
  const archived = await readdir(join(dir, 'archive', day));
  ok('文件还在 archive 里（能拿回来）', archived.length > 0, archived.join(','));
}

console.log('\n【13】合并：主篇重写 + 副篇搬走，一次做完');
{
  const main = await st.createDoc({ bucket: 'memory', title: '契约主篇', triggers: ['契约主'], body: '主篇旧正文。' });
  const sub = await st.createDoc({ bucket: 'memory', title: '契约副篇', triggers: ['契约副'], body: '副篇旧正文。' });
  const md = await st.readDoc(main.rel);
  const sd = await st.readDoc(sub.rel);

  const p = await createProposal(settings, {
    source: 'dream',
    action: 'merge',
    rel: main.rel,
    title: '合并 · 契约',
    body: '合并后的正文（以比例为准）。',
    triggers: ['契约主', '契约'],
    cleanup: [{ rel: sub.rel, updatedAt: Number(sd.meta.updatedAt) }],
    evidence: { kind: 'doc', rel: main.rel, beforeUpdatedAt: Number(md.meta.updatedAt), why: '两篇说的是同一件事' },
  });
  ok('merge 提案建得起来', p.ok === true, String(p.error));
  ok('cleanup 落盘了', (p.proposal.cleanup ?? []).length === 1);

  const r = await st.applyMergeProposal(p.proposal);
  ok('合并成功', r.ok === true, JSON.stringify(r));
  const mAfter = await st.readDoc(main.rel);
  ok('主篇是新正文', mAfter.body.trim() === '合并后的正文（以比例为准）。', mAfter.body.trim());
  ok('副篇已经不在了', (await st.readDoc(sub.rel)) === null);
  ok('副篇进了 archive', (r.moved ?? []).length === 1 && /^archive\//.test(r.moved[0]), String(r.moved?.[0]));

  // 主篇锚不对时，副篇绝不能动 —— 不能留下「写了一半」的现场。
  const main2 = await st.createDoc({ bucket: 'memory', title: '契约主篇二', triggers: ['契约主二'], body: '二。' });
  const sub2 = await st.createDoc({ bucket: 'memory', title: '契约副篇二', triggers: ['契约副二'], body: '副二。' });
  const sd2 = await st.readDoc(sub2.rel);
  const p2 = await createProposal(settings, {
    source: 'dream',
    action: 'merge',
    rel: main2.rel,
    title: 'x',
    body: 'y',
    cleanup: [{ rel: sub2.rel, updatedAt: Number(sd2.meta.updatedAt) }],
    evidence: { kind: 'doc', rel: main2.rel, beforeUpdatedAt: 1, why: '…' },
  });
  const r2 = await st.applyMergeProposal(p2.proposal);
  ok('主篇锚不对 → stale', r2.ok === false && r2.reason === 'stale', JSON.stringify(r2));
  ok('副篇还在（没写一半）', (await st.readDoc(sub2.rel)) !== null);
}

console.log('\n【14】重复检测：字面预筛，把 820 对压成几十对');
{
  const docs = [
    {
      rel: 'work/拍照手册.md',
      title: '拍照手册',
      triggers: ['拍照', '自拍', '构图'],
      body: '拍照要注意光线。拍照的时候先看背景。拍照前把手机擦干净。',
      status: 'active',
    },
    {
      rel: 'work/出片参数笔记.md',
      title: '出片参数笔记',
      triggers: ['拍照', '自拍', '出片'],
      body: '拍照要注意光线。拍照的时候先看背景。拍照前把手机擦干净，参数另记。',
      status: 'active',
    },
    {
      rel: 'work/GPT-SoVITS 跑通实录.md',
      title: 'GPT-SoVITS 跑通实录',
      triggers: ['torchcodec', 'soVITS', '版本死结'],
      body: 'torchcodec 装得上但加载不了，OSError 报错，最后发现是 torch 版本对不上。',
      status: 'active',
    },
  ];
  const dup = scanDuplicates(docs);
  ok('像的那一对被挑出来', dup.length === 1, dup.map((d) => `${d.a}×${d.b}`).join(','));
  ok('挑中的正是那两篇', dup[0]?.a.includes('拍照手册') && dup[0]?.b.includes('出片参数'));
  ok('证据里有共用的触发词', (dup[0]?.sharedKeys ?? []).includes('拍照'), JSON.stringify(dup[0]?.sharedKeys));
  ok('证据可读，不是一串数字', (dup[0]?.reasons ?? []).some((r) => /触发词都有/.test(r)), (dup[0]?.reasons ?? []).join('；'));

  const linked = [
    { rel: 'a.md', title: '同名', triggers: ['x'], body: '同一段话。', status: 'active', supersedes: ['b.md'] },
    { rel: 'b.md', title: '同名', triggers: ['x'], body: '同一段话。', status: 'active' },
  ];
  ok('已经有取代关系的跳过', scanDuplicates(linked).length === 0);

  const archived = [
    { rel: 'a.md', title: '同名', triggers: ['x'], body: '同一段话。', status: 'active' },
    { rel: 'b.md', title: '同名', triggers: ['x'], body: '同一段话。', status: 'archived' },
  ];
  ok('archived 的不参与', scanDuplicates(archived).length === 0);
}

console.log('\n【15】梦境报告：每场梦留一笔账');
{
  const report = scanDreams(
    {
      episodes: [{ id: 'e1', hook: '明天见', zone: 'todo', at: Date.now() - 5 * 86400000, version: 1 }],
      routes: {},
      conflicts: [],
      docs: [],
      coverageDays: 0,
    },
    Date.now(),
  );
  const dreamId = await openDream(settings, report);
  ok('开一场梦拿到 id', typeof dreamId === 'string' && dreamId.startsWith('d_'), dreamId);

  await noteDreamProposal(settings, dreamId, 'p_fake1');
  await noteDreamProposal(settings, dreamId, 'p_fake2');
  await noteDreamSkip(settings, dreamId, '另一条是误报，词写得没错只是没人提');

  const list = await listDreams(settings, { limit: 10 });
  ok('列表里有一场', list.length === 1, String(list.length));
  const d = list[0];
  ok('扫描量记下来了', d.scans?.scanned?.episodes === 1);
  ok('候选数对', d.stats.candidates === 1);
  ok('提了几条对', d.stats.proposed === 2, String(d.stats.proposed));
  ok('放弃理由存下了', d.stats.skipped === 1 && /误报/.test(d.notes[0]), JSON.stringify(d.notes));
  ok('按类分了', d.stats.byKind['stale-episode'] === 1, JSON.stringify(d.stats.byKind));

  // 再开一场，列表要按时间倒序。
  await new Promise((r) => setTimeout(r, 5));
  const id2 = await openDream(settings, { scanned: { docs: 3 }, candidates: [] });
  const list2 = await listDreams(settings, { limit: 10 });
  ok('两场梦都在', list2.length === 2);
  ok('新的在前', list2[0].id === id2);

  ok('没 id 的 skip 被拒', (await noteDreamSkip(settings, '', 'x')) === false);
  ok('空理由的 skip 被拒', (await noteDreamSkip(settings, dreamId, '   ')) === false);
}

console.log('\n【16】排期：只算「到点没有」，到点也不自己做');
{
  const day = 86400000;
  const S = { dreamEnabled: true, dreamEveryDays: 7, dreamAtHour: 4 };
  const noon = new Date(2026, 10, 6, 12, 0, 0).getTime(); // 11-06 12:00 本地
  const dawn = new Date(2026, 10, 6, 2, 0, 0).getTime(); // 同一��� 02:00

  ok('关着就不提醒', dreamDueAt({ ...S, dreamEnabled: false }, { now: noon, docs: 50 }).reason === 'disabled');
  ok('库太空不提醒', dreamDueAt(S, { now: noon, docs: 3 }).reason === 'not-enough-content');

  const soon = dreamDueAt(S, { lastAt: noon - 3 * day, now: noon, docs: 50 });
  ok('离上一场才 3 天 → 不提醒', soon.due === false && soon.reason === 'too-soon', JSON.stringify(soon));
  ok('并且说还差几天', soon.waitDays === 4, String(soon.waitDays));

  const early = dreamDueAt(S, { lastAt: noon - 8 * day, now: dawn, docs: 50 });
  ok('到日子了但没到 4 点 → 等', early.due === false && early.reason === 'before-hour', JSON.stringify(early));

  const due = dreamDueAt(S, { lastAt: noon - 8 * day, now: noon, docs: 50 });
  ok('到日子又过了钟点 → 该做了', due.due === true && due.reason === 'due');

  const first = dreamDueAt(S, { lastAt: 0, now: noon, docs: 50 });
  ok('从没做过梦 + 库够大 → 该做了', first.due === true);

  ok('不该做时注入是空的', renderDreamNudge({ due: false }) === '');
  const text = renderDreamNudge({ ...due, lastAt: noon - 8 * day });
  ok('该做时注入有这一段', text.includes('该做梦了') && text.includes('forever_dream'), text);
  ok('并且说清「不做也不会坏」', text.includes('不会坏'));
}

} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log('\n【7】检测器：相对时间写到明天就该被看到');
{
  const NOW = Date.now();
  const day = 86400000;
  const list = [
    { id: 'e1', hook: '明天要一起讨论 L4', zone: 'todo', at: NOW - 9 * day, version: 1 },
    { id: 'e2', hook: '今晚去吃宵夜', zone: 'present', at: NOW - 10 * 60000, version: 1 },
    { id: 'e3', hook: '记得多喝水', zone: 'state', at: NOW - 9 * day, version: 1 },
    { id: 'e4', hook: '那天晚上很安静', zone: 'moment', at: NOW - 9 * day, version: 1 },
    { id: 'e5', hook: '下周交方案', zone: 'todo', at: NOW - 3 * day, version: 1, open: false },
  ];
  const hits = scanStaleEpisodes(list, NOW);
  ok('只挑出写超一天、还挂着相对时间的', hits.length === 1, hits.map((h) => h.episodeId).join(','));
  ok('挑中的是那条明天的', hits[0]?.episodeId === 'e1');
  ok('证据说清了几天的', /写入已 9 天/.test(hits[0]?.why ?? ''), hits[0]?.why);
  ok('余温不扫（那是氛围不是日程）', !hits.some((h) => h.episodeId === 'e4'));
  ok('做完的惦记不扫', !hits.some((h) => h.episodeId === 'e5'));
  ok('没有时间词的普通钩子不扫', !hits.some((h) => h.episodeId === 'e3'));

  const older = [
    { id: 'a', hook: '明天见', zone: 'todo', at: NOW - 3 * day, version: 1 },
    { id: 'b', hook: '明天见', zone: 'todo', at: NOW - 21 * day, version: 1 },
  ];
  ok(
    '放得越久排越前',
    scanStaleEpisodes(older, NOW)[0].episodeId === 'b',
    scanStaleEpisodes(older, NOW).map((x) => `${x.episodeId}:${x.ageDays}`).join(' '),
  );

  const report = scanDreams({ episodes: list }, NOW);
  ok('报告带候选和扫描量', report.candidates.length === 1 && report.scanned.episodes === 5);
  ok('没有检测器出错', report.errors.length === 0);
  ok('默认七类都跑', scanDreams({ episodes: list }, NOW).detectors.length === 7);
  // 扫描账本：每个检测器都要报「扫了多少、报了多少」。
  // 空报告和「根本没跑」不能长得一样（2026-11-09）。
  const led = scanDreams({ episodes: list }, NOW).ledger;
  ok('每个检测器都留下一行账', Array.isArray(led) && led.length === 7, `ledger=${led?.length}`);
  ok('账上有扫了多少', led.every((r) => r.detector && (r.scanned !== null || r.failed === true)), JSON.stringify(led?.map((r) => [r.detector, r.scanned])));
  ok(
    '指定了就跑指定的',
    scanDreams({ episodes: list, detectors: ['stale-episode'] }, NOW).detectors.join() === 'stale-episode',
  );
  // L1 回声：给了 corpus 才扫，没给就只留一句 note，不报错。
  const echoReport = scanDreams({ episodes: list }, NOW);
  ok(
    '没给契约正文时 L1 回声只留 note 不报错',
    echoReport.errors.length === 0 && echoReport.notes.some((n) => n.includes('L1 回声没扫')),
    echoReport.notes.join(' | '),
  );
}

console.log('\n【8】死路由：按档案聚合，账本不够天数就不判');
{
  const routes = {
    拍照: { rel: 'work/拍照手册.md', title: '拍照手册' },
    自拍: { rel: 'work/拍照手册.md', title: '拍照手册' },
    鸣潮: { rel: 'work/鸣潮.md', title: '鸣潮' },
  };
  const routeHits = { 拍照: 5 };
  const dead = scanDeadRoutes({ routes, routeHits, coverageDays: 30 });
  ok('按档案聚合，不是按词', dead.length === 2, dead.map((d) => d.rel).join(','));
  ok(
    '活词死词分开',
    dead.find((d) => d.rel === 'work/拍照手册.md')?.deadKeys.join() === '自拍',
    JSON.stringify(dead.find((d) => d.rel === 'work/拍照手册.md')),
  );
  ok('证据里写清覆盖了几天', /30 天/.test(dead[0]?.why ?? ''), dead[0]?.why);
  ok('整篇全死的排前面', dead[0].rel === 'work/鸣潮.md', dead[0].rel);

  const coldNow = Date.now();
  const cold = scanDreams({ episodes: [], routes, routeHits, coverageDays: 3 }, coldNow);
  ok('账本才 3 天 → 不报死路由', cold.candidates.length === 0, String(cold.candidates.length));
  ok('并且说明为什么没扫', (cold.notes ?? []).some((n) => /死路由没扫/.test(n)), cold.notes.join('|'));

  const warm = scanDreams({ episodes: [], routes, routeHits, coverageDays: 30 }, coldNow);
  ok('账本够 30 天 → 真的报', warm.candidates.length === 2);
}

console.log('\n【9】撞词：同一个词被几篇抢，合并成一条');
{
  const conflicts = [
    { key: '拍照', a: 'work/a.md', b: 'work/b.md' },
    { key: '拍照', a: 'work/a.md', b: 'work/c.md' },
  ];
  const conf = scanRouteConflicts(conflicts);
  ok('同一个词只出一条', conf.length === 1);
  ok('先写的那个算赢', conf[0]?.winner === 'work/a.md');
  ok('后写的都记下来', conf[0]?.losers.length === 2, JSON.stringify(conf[0]?.losers));
  ok('说清楚没生效', /没生效/.test(conf[0]?.why ?? ''));
}

console.log('\n【10】存活断言：工具看工具表，文件看盘');
{
  const docs = [
    { rel: 'work/旧档案.md', title: '旧档案', body: '以前用 forever_habit 记；实现写在 lib/dream.js。' },
    { rel: 'work/别家.md', title: '别家', body: '另一个插件用 lib/imagegen.js。' },
  ];
  const corpus = [{ rel: 'lib/contract.js', text: '// forever_habit 这个工具已经删了' }];
  const hit = scanDeadAssertions(docs, corpus, { toolNames: ['forever_search', 'forever_dream'] });
  ok(
    '注释里出现过的死工具不再算活着',
    hit.some((c) => c.missingSymbols.includes('forever_habit')),
    JSON.stringify(hit),
  );
  ok('真实存在的文件不误报', !hit.some((c) => c.missingPaths.includes('lib/dream.js')));
  ok('别的插件的文件不归这条管', !hit.some((c) => c.rel === 'work/别家.md'));

  const scan = scanDreams(
    {
      docs,
      codeCorpus: corpus,
      toolNames: ['forever_search', 'forever_dream'],
      detectors: ['dead-assertion'],
    },
    Date.now(),
  );
  ok(
    'scanDreams 把工具表透传给存活断言',
    scan.candidates.some((c) => c.kind === 'dead-assertion' && c.rel === 'work/旧档案.md'),
    JSON.stringify(scan.candidates),
  );
}

console.log('\n【17】梦境报告：重复候选的 ref 不是空');
{
  const id = await openDream(settings, {
    scanned: { docs: 2 },
    candidates: [{ kind: 'duplicate-doc', a: 'work/a.md', b: 'work/b.md', why: '像' }],
  });
  const d = (await listDreams(settings, { limit: 1 }))[0];
  const ref = d?.scans?.candidates?.[0]?.ref ?? '';
  ok(
    'ref 记下了 a/b',
    d?.id === id && ref.includes('work/a.md') && ref.includes('work/b.md'),
    ref,
  );
}

console.log('\n【18】L1 只读线索：一次性 / 可能改口');
{
  const contract = [
    '# 契约',
    '<!-- 注释不参与 -->',
    '## 记忆',
    '- 这次先别动 lib 下的生成物',
    '- 默认把产出落到 DSH Work，除非主人指定别处',
    '- 别手改生成物',
  ].join('\n');

  const oneshot = scanContractOneshot(contract);
  ok('抓到「这次」限定词', oneshot.some((x) => x.item.includes('这次先别动')));
  ok('默认/除非的长期约定不误报', !oneshot.some((x) => x.item.includes('DSH Work')));
  ok('注释不算契约条目', !oneshot.some((x) => x.item.includes('注释不参与')));

  const docs = [{
    rel: 'work/生成物.md',
    title: '生成物',
    description: '生成物会被覆盖',
    body: '别手改生成物，事实源在档案。',
    status: 'active',
  }];
  const drift = scanContractDrift(contract, docs, [], { minRatio: 0.3 });
  ok('相关档案被带出来', drift.some((x) => x.doc?.rel === 'work/生成物.md'), JSON.stringify(drift));

  const report = scanDreams({ contractText: contract, docs, episodes: [], detectors: ['stale-episode'] }, Date.now());
  ok(
    'leads 不进 candidates',
    report.leads.length > 0 && report.candidates.every((c) => !String(c.kind).startsWith('contract-')),
  );
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);