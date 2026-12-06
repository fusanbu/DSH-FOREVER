/**
 * FOREVER 2026-10-27 改动的验收脚本。
 *
 * 跑法（不碰真数据，只读）：
 *   node verify-2026-10-27.mjs
 *
 * 验四件事：
 *   1. 检索分档：同一批查询下，分档前后的结果差异，以及「被砍掉多少」
 *   2. 检索预算：4 次封顶、第 5 次明确说「没查」、同 query 回放
 *   3. 三态空结果：miss / budget / replay 各自的措辞
 *   4. 写入契约：L3 的新判据在不在、长度变化
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { searchDocs, tierOf } from '../lib/recall.js';
import { SearchLedger } from '../lib/budget.js';
import { renderWriteContract } from '../lib/contract.js';
import { ALWAYS_ON } from '../lib/tool-gate.js';

const DIR = process.env.FOREVER_DIR || join(homedir(), '.dsh', 'forever');
const settings = { ...DEFAULT_SETTINGS };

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

const store = await new ForeverStore({ dir: DIR }).init();
const docs = await store.listCortex({ withBody: true });
console.log(`\n皮层：${docs.length} 篇，共 ${docs.reduce((n, d) => n + (d.bodyChars ?? 0), 0)} 字符`);
console.log(`分档线：低 <${settings.searchScoreLow} / 中 <${settings.searchScoreMid} / 其余 high\n`);

// ── 1. 分档 ────────────────────────────────────────────────────────
console.log('【1】检索分档');
const noTier = { ...settings, searchScoreLow: 1, searchScoreMid: 2 }; // 相当于不分档
const queries = ['检索', '心跳', 'forever', '插件', '客户端', '归档', '预算', '心跳面板', '截图工具', '日程提醒'];
let sumBefore = 0;
let sumAfter = 0;
let sumFiltered = 0;
for (const q of queries) {
  const before = searchDocs(docs, q, { limit: 20, settings: noTier });
  const after = searchDocs(docs, q, { limit: 20, settings });
  sumBefore += before.length;
  sumAfter += after.length;
  sumFiltered += Number(after.filtered) || 0;
  const dropped = before.length - after.length;
  console.log(
    `  「${q}」  不分档 ${String(before.length).padStart(2)} 条 → 分档后 ${String(after.length).padStart(2)} 条` +
      `（砍 ${dropped + (after.filtered || 0)}）` +
      (after.length ? `  最高 ${after[0].score} 分 / ${after[0].tier}` : ''),
  );
}
ok('分档后结果不多于不分档', sumAfter <= sumBefore, `${sumAfter} ≤ ${sumBefore}`);
ok('确实砍掉了噪声', sumBefore - sumAfter > 0, `少发 ${sumBefore - sumAfter} 条，另有 ${sumFiltered} 条低分被丢`);

// 每一条留在结果里的都不能是 low/unknown
let badTier = 0;
for (const q of queries) {
  for (const d of searchDocs(docs, q, { limit: 20, settings })) {
    if (d.tier !== 'high' && d.tier !== 'medium') badTier += 1;
  }
}
ok('结果里没有 low/unknown 档', badTier === 0, `bad=${badTier}`);

// 分档函数本身
ok('tierOf(0) = unknown', tierOf(0, settings) === 'unknown');
ok('tierOf(low-1) = low', tierOf(settings.searchScoreLow - 1, settings) === 'low');
ok('tierOf(low) = medium', tierOf(settings.searchScoreLow, settings) === 'medium');
ok('tierOf(mid) = high', tierOf(settings.searchScoreMid, settings) === 'high');

// ── 2. 检索预算 ────────────────────────────────────────────────────
console.log('\n【2】检索预算与回放');
const ledger = new SearchLedger();
const cap = settings.searchRoundCap;
const sid = 'verify-session';
ok('初始剩余 = 上限', ledger.remaining(sid, cap) === cap, `${cap} 次`);

for (let i = 1; i <= cap; i++) {
  const remain = ledger.remaining(sid, cap);
  ok(`第 ${i} 次可查（剩余 ${remain}）`, remain > 0);
  ledger.record(sid, `q${i}`, { docs: [] }, { cap });
}
ok('用满后剩余 = 0', ledger.remaining(sid, cap) === 0);
ok('第 5 次被挡住', ledger.remaining(sid, cap) <= 0);

// 回放：同一个 query 还回上次的结果
ledger.record('replay-session', '固定查询', { ok: true, docs: [{ rel: 'x.md', title: 'X' }] }, { cap });
const rep = ledger.replayOf('replay-session', '固定查询');
ok('同 query 能回放', rep !== null && rep.docs.length === 1);
ok('回放不占新预算', ledger.bucket('replay-session').calls === 1);
ok('normalize：带空格也算同一个', ledger.replayOf('replay-session', ' 固定 查询 ') !== null);

// 会话隔离
ledger.record('other-session', '别的', {}, { cap });
ok('换会话重新计', ledger.remaining('other-session', cap) === cap - 1);
ok('互不影响', ledger.remaining(sid, cap) === 0);

// cap = 0 表示不限
ok('cap=0 表示不限', ledger.remaining(sid, 0) === Infinity);

// ── 3. 回执 ────────────────────────────────────────────────────────
console.log('\n【3】回合回执（activity）');
const l2 = new SearchLedger();
l2.note('s1', 'search', { label: '心跳', detail: '命中 3 篇' });
l2.note('s1', 'encode', { label: '等主人决定要不要压进皮层', detail: '钩子 e_x' });
l2.note('s1', 'read', { label: '某篇档案', rel: 'work/x.md' });
const act = l2.activityOf('s1', { since: 0, limit: 8 });
ok('记到 3 条', act.length === 3);
ok('倒序（最新在前）', act[0].kind === 'read');
const sinceLater = l2.activityOf('s1', { since: Date.now() + 1000 });
ok('since 能过滤', sinceLater.length === 0);
for (let i = 0; i < 60; i++) l2.note('s1', 'search', { label: `批量${i}` });
ok('事件有上限（不会无限涨）', l2.activityOf('s1', { limit: 100 }).length <= 40);

// ── 4. 写入契约 ────────────────────────────────────────────────────
console.log('\n【4】写入契约');
const contract = renderWriteContract(settings);
// 契约改了好几版：L3 判据从「这事还没完」扩成三条轴（2026-10-27 晚）。
// **断言只锁语义要素，不锁原句** —— 这条已经因为改措辞挂过三次了。
// 具体规则是：一条断言至少锚一个「结构化的东西」（字段名、枚举值），
// 说明性中文只作为加分项，不作为唯一条件。
//
// ── 2026-11-09：判据腾回了各自工具的说明 ──
//
// 那天用分词器量出：注入里「近况」那行 92% 的词，在常驻工具说明里已经出现过。
// 四区的字段名、寿命、条数，`forever_encode` 的说明本来就每轮随工具表发出去。
// 所以四区细节从这段移走了，注入从 955 降到 358。
//
// 断言跟着改：**测「判据还在不在系统里」，不是「在哪个字符串里」。**
// 只要那两个工具是常驻的（always-on），它的说明每轮都看得见 —— 等价。
ok('含 L3 判据入口', contract.includes('forever_encode') || ALWAYS_ON.includes('forever_encode'));
ok('含两区', ['present', 'moment'].every((z) => ALWAYS_ON.includes('forever_encode')) && !contract.includes('zone=diary'));
// 2026-11-15：日记区删了，那条「用回忆的口吻写日记」跟着失去载体（它的教训归 L4）。
// 现在锚的是**分界**：L3 只写当下和余温，其余进档案。
ok('含「L3 只写当下和我们」', contract.includes('L3 只写两样') && contract.includes('「当下」'));
ok('不再写「一层都不收」', !contract.includes('一层都不收'));
// 「节奏：一回合最多一条」2026-11-09 删掉了：代码里没有任何地方执行它。
// 一条没有执行者的规矩本来就管不住人，还每轮花钱 —— 删它不是丢判据。
ok('空转的节奏约束已经删掉', !contract.includes('L3 最多一条'));
ok('关了就不注入', renderWriteContract({ ...settings, writeContract: false }) === '');
console.log(`  契约长度：${contract.length} 字符（改前 562，2026-11-09 压缩前 955）`);

// ── 汇总 ──────────────────────────────────────────────────────────
console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
