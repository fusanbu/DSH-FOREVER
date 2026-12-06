/**
 * 提案制验收：草稿 → 提案 → 人点确定 → 宿主照写 L4。
 *   node verify-proposals.mjs
 *
 * 要守住的是三件事：
 *   1. **模型不能自己落盘** —— 提案必须挂草稿，空 draftIds 建不出来；
 *      真正的写入只发生在 applyDocProposal（只由 HTTP 的 /proposals/apply 触发）。
 *   2. **写进去的就是提案里的字** —— 不再经过模型，也不做「尽力写一点」，
 *      校验不过就整条放弃。
 *   3. **版本锚** —— update 提案拿旧锚去盖已经变过的档案，必须被拒（stale），
 *      而不是静默覆盖别人的修改。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { captureDraft, listDrafts, markDrafts } from '../lib/inbox.js';
import { createProposal, getProposal, listProposals, settleProposal } from '../lib/proposals.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { buildTools } from '../lib/tools.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

const dir = await mkdtemp(join(tmpdir(), 'forever-proposals-'));
const settings = { ...DEFAULT_SETTINGS, dataDir: dir };
const store = await new ForeverStore({ dir }).init();

console.log('\n【1】提案不能凭空建：必须挂草稿');
const naked = await createProposal(settings, { title: '无来源', body: '正文' });
ok('没有 draftIds 被拒', naked.ok === false, naked.error ?? '');

console.log('\n【2】create 提案：确认后才落盘');
const d1 = await captureDraft(settings, { intent: 'archive', text: '这条要变成档案' });
const p1 = await createProposal(settings, {
  draftIds: [d1.id],
  action: 'create',
  bucket: 'work',
  title: '提案测试档案',
  description: '一句话摘要',
  triggers: ['提案测试', '确认层', '草稿箱'],
  body: '这是最终正文，逐字写进去。',
  note: '这条像备忘录，走 L4',
});
ok('提案建出来了', p1.ok === true && p1.proposal.status === 'pending');
ok('建提案时没动档案', (await store.listCortex()).length === 0);
ok('草稿还在草稿箱', (await listDrafts(settings, { limit: 10 })).length === 1);

const applied1 = await store.applyDocProposal(p1.proposal);
ok('apply 成功', applied1.ok === true, applied1.detail ?? '');
ok('档案真的出现了', (await store.listCortex()).some((d) => d.rel === applied1.rel), applied1.rel);
const doc1 = await store.readDoc(applied1.rel);
ok('正文逐字一致', doc1.body.trim() === '这是最终正文，逐字写进去。');
const routes1 = await store.readRoutes();
const routed = Object.values(routes1.routes).filter((r) => r.rel === applied1.rel).length;
ok('白质路由已重建', routed === 3, `${routed} 条触发词进了路由`);

await settleProposal(settings, p1.proposal.id, 'applied', { result: { rel: applied1.rel } });
const promoted = await markDrafts(settings, p1.proposal.draftIds, 'done');
ok('草稿被标成已整理', promoted === 1);
ok('草稿不在待整理列表里了', (await listDrafts(settings, { limit: 10 })).length === 0);

console.log('\n【3】同一份提案不能重复执行');
const again = await store.applyDocProposal(p1.proposal);
ok('重跑建同名档案被拒', again.ok === false && again.reason === 'exists', again.detail ?? '');
ok('提案状态是 applied', (await getProposal(settings, p1.proposal.id))?.status === 'applied');

console.log('\n【4】update 提案：版本锚对不上就作废');
const liveDoc = await store.readDoc(applied1.rel);
const d2 = await captureDraft(settings, { intent: 'capture', text: '补一句' });
const p2 = await createProposal(settings, {
  draftIds: [d2.id],
  action: 'update',
  rel: applied1.rel,
  title: '提案测试档案',
  description: '更新过的摘要',
  triggers: ['提案测试', '确认层'],
  body: '更新后的正文。',
  base: { rel: applied1.rel, updatedAt: liveDoc.meta.updatedAt },
});
ok('update 提案建出来了', p2.ok === true, p2.error ?? '');

// 模拟「这中间有人改了档案」：锚还是旧的，档案 updatedAt 已经变了
// （等 2ms：updatedAt 是毫秒时间戳，同一毫秒内的两次写会看起来没变）
await new Promise((r) => setTimeout(r, 2));
await store.updateDoc(applied1.rel, { body: '别人改的内容' });
const stale = await store.applyDocProposal(p2.proposal);
ok('旧锚被拒（stale）', stale.ok === false && stale.reason === 'stale', stale.detail ?? '');
ok('别人的修改没被盖掉', (await store.readDoc(applied1.rel)).body.trim() === '别人改的内容');

// 重新对齐锚之后可以正常更新
const fresh = await store.readDoc(applied1.rel);
const p3 = await createProposal(settings, {
  draftIds: [d2.id],
  action: 'update',
  rel: applied1.rel,
  title: '提案测试档案',
  description: '更新过的摘要',
  triggers: ['提案测试', '确认层'],
  body: '更新后的正文。',
  base: { rel: applied1.rel, updatedAt: fresh.meta.updatedAt },
});
const applied3 = await store.applyDocProposal(p3.proposal);
ok('新锚可以更新', applied3.ok === true, applied3.detail ?? '');
ok('正文被替换成提案里的字', (await store.readDoc(applied1.rel)).body.trim() === '更新后的正文。');

console.log('\n【5】取消只动提案，不动草稿、不动档案');
const before = (await getProposal(settings, p2.proposal.id))?.status;
await settleProposal(settings, p2.proposal.id, 'rejected', { reason: '这条不想现在写' });
ok('提案标成 rejected', (await getProposal(settings, p2.proposal.id))?.status === 'rejected', `之前是 ${before}`);
ok('被拒的提案不再出现在待确认列表', (await listProposals(settings, { status: 'pending' })).every((p) => p.id !== p2.proposal.id));
ok('草稿还在', (await listDrafts(settings, { limit: 10 })).some((d) => d.id === d2.id));

console.log('\n【6】一份提案可以挂多条草稿');
const d3 = await captureDraft(settings, { intent: 'archive', text: '第一段' });
const d4 = await captureDraft(settings, { intent: 'archive', text: '第二段' });
const p4 = await createProposal(settings, {
  draftIds: [d3.id, d4.id],
  action: 'create',
  bucket: 'work',
  title: '合并档案',
  triggers: ['合并', '两段草稿'],
  body: '两段草稿合成一篇。',
});
ok('两条草稿挂在一份提案上', p4.ok === true && p4.proposal.draftIds.length === 2);
const byDraft = await listProposals(settings, { status: 'pending', draftIds: [d4.id] });
ok('按草稿能查到它所在的提案', byDraft.some((p) => p.id === p4.proposal.id));

console.log('\n【7】patch-body 提案：能列出、能结案、只改那一句');
const patchTarget = await store.createDoc({
  bucket: 'work',
  title: '局部修正测试',
  body: '第一段。\n旧结论这一句。\n第三段。',
  triggers: ['局部修正测试'],
});
const patchLive = await store.readDoc(patchTarget.rel);
const pb = await createProposal(settings, {
  action: 'patch-body',
  source: 'dream',
  title: '修正旧结论',
  rel: patchTarget.rel,
  evidence: {
    kind: 'doc',
    rel: patchTarget.rel,
    beforeUpdatedAt: Number(patchLive.meta?.updatedAt) || 0,
    why: '测试：验证 patch-body 不再被折叠掉',
  },
  patch: { before: '旧结论这一句。', after: '新结论这一句。' },
});
ok('patch-body 提案建出来', pb.ok === true, pb.error ?? '');
const pendingPatch = (await listProposals(settings, { status: 'pending' })).find((p) => p.id === pb.proposal?.id);
ok('patch-body 提案在待确认列表里', Boolean(pendingPatch), `listed=${Boolean(pendingPatch)}`);
const patchApplied = await store.patchDocBody(pb.proposal.rel, {
  before: pb.proposal.patch.before,
  after: pb.proposal.patch.after,
  baseUpdatedAt: pb.proposal.evidence.beforeUpdatedAt,
});
ok('patch-body 能执行', patchApplied.ok === true, patchApplied.detail ?? '');
const patchAfter = await store.readDoc(patchTarget.rel);
ok(
  '只换了那一句',
  patchAfter.body.includes('新结论这一句。') && !patchAfter.body.includes('旧结论这一句。'),
);
await settleProposal(settings, pb.proposal.id, 'applied');
ok('结案状态折叠回提案', (await getProposal(settings, pb.proposal.id))?.status === 'applied');

console.log('\n【8】duplicate-doc：cleanupRels 能变成带版本锚的合并提案');
const dupA = await store.createDoc({
  bucket: 'work',
  title: '重复甲',
  body: '重复内容甲，长度足够用于合并测试。',
  triggers: ['重复甲'],
});
const dupB = await store.createDoc({
  bucket: 'work',
  title: '重复乙',
  body: '重复内容乙，长度足够用于合并测试。',
  triggers: ['重复乙'],
});
const defs = buildTools({
  store: () => store,
  getSettings: () => settings,
  saveSettings: async () => settings,
});
const dreamTool = defs.find((d) => d.name === 'forever_dream');
const mergeRes = await dreamTool.execute(
  {
    action: 'propose',
    kind: 'duplicate-doc',
    rel: dupA.rel,
    cleanupRels: [dupB.rel],
    title: '合二为一',
    body: '合并后的正文，甲乙两篇都在。',
    description: '两篇重复，合并成一篇',
    triggers: ['合并重复'],
    why: '测试：验证 cleanupRels 不再被当成字符串丢掉',
  },
  { agent: { id: 'verify-proposals' } },
);
ok('duplicate-doc 提案建出来', mergeRes.ok === true, mergeRes.error ?? '');
const pendingMerge = (await listProposals(settings, { status: 'pending' })).find(
  (p) => p.id === mergeRes.proposal?.id,
);
ok('cleanup 带上了副篇 rel', pendingMerge?.cleanup?.[0]?.rel === dupB.rel, JSON.stringify(pendingMerge?.cleanup));
ok(
  'cleanup 带上了副篇版本锚',
  Number(pendingMerge?.cleanup?.[0]?.updatedAt) > 0,
  JSON.stringify(pendingMerge?.cleanup),
);
const merged = await store.applyMergeProposal(pendingMerge);
ok('合并能执行', merged.ok === true, merged.detail ?? '');
ok('副篇被搬走', Array.isArray(merged.moved) && merged.moved.length === 1, JSON.stringify(merged.moved));
ok('主篇写成了合并正文', (await store.readDoc(dupA.rel)).body.includes('合并后的正文'));
await settleProposal(settings, pendingMerge.id, 'applied');
ok('合并提案能结案', (await getProposal(settings, pendingMerge.id))?.status === 'applied');

console.log('\n【9】scan 渲染：重复和 L1 回声要说清对象');
{
  const rendered = dreamTool.output.render(
    { action: 'scan' },
    {
      ok: true,
      action: 'scan',
      scanned: {},
      ledger: [],
      candidates: [
        { kind: 'duplicate-doc', a: 'work/a.md', b: 'work/b.md', why: '像' },
        { kind: 'contract-echo', rel: 'lib/tools.js', item: '别手改记忆', why: '撞了' },
      ],
    },
  );
  const text = rendered?.[0]?.text ?? '';
  ok('重复候选印出了两篇', text.includes('work/a.md ↔ work/b.md'), text);
  ok('L1 回声印出了原文', text.includes('L1 原文：别手改记忆'), text);
  const ce = await dreamTool.execute(
    { action: 'propose', kind: 'contract-echo', title: '想改 L1' },
    { agent: { id: 'verify-proposals' } },
  );
  ok('contract-echo 只能看不能提', ce.ok === false && /只能看不能提/.test(ce.error ?? ''), ce.error ?? '');
}

await rm(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败\n`);
process.exitCode = fail === 0 ? 0 : 1;
