/**
 * 「本回合记忆」只显示**本回合**，以及它靠什么把事件认领到某一轮。
 *
 * 主人 2026-11-06 报的：历史回合的尾巴里显示的是最新那一轮的记忆。
 * 根因是宿主只把**轮次编号**递过来，不给开始时间；前端拿不到就退回
 * 「现在 - 2 分钟」，于是每个旧回合都圈到最近那批账，还叠了一层「滤空就放宽」。
 *
 * 修法：宿主在 turn 开始 / 即将结束时钉时间窗，前端带 turn 号来查。
 * 这个文件钉五件事：
 *   1. 有窗口就严格按窗口圈，旧轮不会串到新轮的账；
 *   2. 窗口里确实没有 → 返回空数组（**不是**退回全局历史）；
 *   3. 没记到窗口 → 返回 null，让路由退回老的时间窗逻辑；
 *   4. 同一轮被 claim 多次时，起点不被后来的往后推；
 *   5. 检索额度按轮清（2026-11-26）：编号变了才清零，同一轮重复 claim 不清；
 *   6. 回放按窗口留、写入时全清（2026-11-26）：key 还带 layers 和条数；
 *   7. 面板取「最近活跃的真实会话」快照（2026-11-26），不读 (no-session)。
 *
 * 跑法：
 *   node verify-turn-scope.mjs
 */
import { SearchLedger } from '../lib/budget.js';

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

const MIN = 60 * 1000;
const T = Date.now();
const SID = 'sess-turn';

const L = new SearchLedger();
// 两轮：第一轮结束在 5 分钟前；第二轮还在跑（没有 end）。
L.noteTurn(SID, 1, { start: T - 10 * MIN, end: T - 5 * MIN });
L.noteTurn(SID, 2, { start: T - 1 * MIN });

// 白盒塞事件：note() 用真实 Date.now()，控制不了时刻，这里直接按时间戳造。
const b = L.bucket(SID);
b.events.push(
  { at: T - 9 * MIN, kind: 'search', label: '第一轮的查询', detail: '', rel: null },
  { at: T - 6 * MIN, kind: 'read', label: '第一轮的读取', detail: '', rel: 'a.md' },
  { at: T - 30 * 1000, kind: 'search', label: '第二轮的查询', detail: '', rel: null },
);
b.prefetches.push(
  { at: T - 9 * MIN + 1000, via: 'route', items: [{ rel: 'x.md', title: 'X' }], used: [] },
  { at: T - 29 * 1000, via: 'route', items: [{ rel: 'y.md', title: 'Y' }], used: [] },
);

console.log('\n【1】按轮次取，各拿各的');
{
  const first = L.activityOfTurn(SID, 1, { limit: 8 });
  ok('第一轮只拿到自己的两条', first?.length === 2, `拿到 ${first?.length}`);
  ok('第一轮的内容对得上', first?.every((e) => e.at < T - 5 * MIN), first?.map((e) => e.label).join(' / '));
  ok('倒序：最新的在前', first?.[0].label === '第一轮的读取');

  const second = L.activityOfTurn(SID, 2, { limit: 8 });
  ok('第二轮只拿到自己那一条', second?.length === 1, `拿到 ${second?.length}`);
  ok('第二轮没有混进第一轮的账', second?.every((e) => e.at > T - 5 * MIN));
}

console.log('\n【2】没动过记忆的旧回合：空就是空');
{
  L.noteTurn(SID, 3, { start: T - 400 * MIN, end: T - 395 * MIN });
  const third = L.activityOfTurn(SID, 3, { limit: 8 });
  ok('返回空数组，不退回全局历史', Array.isArray(third) && third.length === 0, `拿到 ${third?.length}`);
  ok('空不等于 null（null 是「没记到窗口」）', third !== null);
}

console.log('\n【3】没记到窗口：交给调用方兜底');
{
  ok('未知轮次返回 null', L.activityOfTurn(SID, 999, { limit: 8 }) === null);
  ok('轮次号为空也返回 null', L.activityOfTurn(SID, undefined) === null);
  ok('turnWindowOf 同样给 null', L.turnWindowOf(SID, 999) === null);
  ok('预取也是 null', L.prefetchOfTurn(SID, 999) === null);
}

console.log('\n【4】预取归属');
{
  const p1 = L.prefetchOfTurn(SID, 1);
  const p2 = L.prefetchOfTurn(SID, 2);
  ok('第一轮的预取是自己的', p1?.items?.[0]?.rel === 'x.md', p1?.items?.[0]?.rel);
  ok('第二轮的预取是自己的', p2?.items?.[0]?.rel === 'y.md', p2?.items?.[0]?.rel);
}

console.log('\n【5】同一轮被 claim 多次：起点不往后推');
{
  const L2 = new SearchLedger();
  L2.noteTurn(SID, 1, { start: T - 10 * MIN });
  L2.noteTurn(SID, 1, { start: T - 2 * MIN });
  const win = L2.turnWindowOf(SID, 1);
  ok('start 保持第一次的值', win.start === T - 10 * MIN, new Date(win.start).toISOString());
  L2.noteTurn(SID, 1, { end: T });
  L2.noteTurn(SID, 1, { end: T + 5 * MIN });
  ok('end 保持第一次的值', L2.turnWindowOf(SID, 1).end === T);
}

console.log('\n【6】窗口上限：不会无限涨');
{
  const L3 = new SearchLedger();
  for (let i = 0; i < 60; i += 1) L3.noteTurn(SID, i, { start: T - i * MIN });
  const n = L3.bucket(SID).turns.length;
  ok('窗口条数有上限', n <= 40, `${n} 条`);
  ok('最新的那一轮还在', L3.turnWindowOf(SID, 59) !== null);
}

console.log('\n【7】2026-11-08：终点事件不带 agent，且下一轮会替上一轮封口');
{
  const L4 = new SearchLedger();
  const S = 'sess-end';
  // 起点带会话；终点按宿主真实 payload 来：{ turn, signal } —— 没有 agent。
  L4.noteTurn(S, 7, { start: T - 60 * 1000 });
  L4.bucket(S).events.push({ at: T - 50 * 1000, kind: 'search', label: '这一轮的', detail: '', rel: null });
  L4.noteTurn(undefined, 7, { end: T - 10 * 1000 });
  ok('终点按 turn 反查回原会话', L4.turnWindowOf(S, 7)?.end === T - 10 * 1000);
  ok('没写进 (no-session) 桶', L4.bucket(undefined).turns.length === 0);

  // 终点彻底丢失（插件重载 / 事件没来）时，下一轮的起点应该把上一轮合上。
  const L5 = new SearchLedger();
  L5.noteTurn(S, 1, { start: T - 10 * MIN });
  L5.noteTurn(S, 2, { start: T - 1 * MIN });
  ok('上一轮被下一轮起点封口', L5.turnWindowOf(S, 1)?.end === T - 1 * MIN - 1);
  L5.bucket(S).events.push(
    { at: T - 9 * MIN, kind: 'search', label: '旧轮', detail: '', rel: null },
    { at: T - 30 * 1000, kind: 'search', label: '新轮', detail: '', rel: null },
  );
  const old = L5.activityOfTurn(S, 1, { limit: 8 });
  ok('旧轮不再圈到新轮的账', old?.length === 1 && old[0].label === '旧轮', old?.map((e) => e.label).join('/'));

  // 宿主给前端的 turn 是对象，别让它退化成 [object Object] 共用窗口。
  L5.noteTurn(S, { turn: 3, sessionId: S }, { start: T });
  ok('对象 turn 归一成编号', L5.turnWindowOf(S, '3') !== null);
  ok('不同编号不会共用窗口', L5.turnWindowOf(S, 4) === null);
}

console.log('\n【8】2026-11-26：检索额度按轮清零');
{
  // 背景：额度本来是「一轮几次」，但 noteTurn 只画时间窗、从没清过计数，
  // 于是变成「一个会话一辈子几次」。改法是在 noteTurn 里认「轮次编号变了」。
  const L6 = new SearchLedger();
  const S = 'sess-cap';
  const CAP = 3;

  L6.noteTurn(S, 1, { start: T - 10 * MIN });
  for (let i = 0; i < CAP; i += 1) L6.record(S, `q${i}`, { docs: [] }, { cap: CAP, mediumUsed: 1, mediumCap: 4 });
  ok('用满后被挡住', L6.remaining(S, CAP) === 0, `剩 ${L6.remaining(S, CAP)} 次`);
  ok('medium 也累计了', L6.snapshot(S, CAP, 4).medium === CAP, `medium=${L6.snapshot(S, CAP, 4).medium}`);

  // 新的一轮：编号变了 → 归零。
  L6.noteTurn(S, 2, { start: T - 1 * MIN });
  ok('新轮次次数归零', L6.snapshot(S, CAP, 4).calls === 0);
  ok('新轮次 medium 归零', L6.snapshot(S, CAP, 4).medium === 0);
  ok('新轮次能继续查', L6.remaining(S, CAP) === CAP, `剩 ${L6.remaining(S, CAP)} 次`);

  // 用户连发两条 → 同一轮被 claim 多次，不能白送一轮额度。
  L6.record(S, 'mid-turn', { docs: [] }, { cap: CAP });
  const before = L6.snapshot(S, CAP, 4).calls;
  L6.noteTurn(S, 2, { start: T - 1 * MIN + 500 });
  ok('同一轮重复 claim 不重置', L6.snapshot(S, CAP, 4).calls === before, `calls=${before}`);

  // 清零只动计数，不动回执 —— 回合栏里这一轮查过什么不能跟着消失。
  L6.note(S, 'search', { label: '本轮查过' });
  L6.noteTurn(S, 3, { start: T });
  ok('清零后历史回执还在', L6.bucket(S).events.some((e) => e.label === '本轮查过'));

  // 换会话不受影响：每个窗口各记各的。
  ok('别的会话额度独立', L6.remaining('sess-other-cap', CAP) === CAP);
}

console.log('\n【9】写入新记忆后，旧回放作废');
{
  const L7 = new SearchLedger();
  const S = 'sess-replay';
  L7.record(S, '同一个词', { docs: [{ rel: 'x.md' }] }, { cap: 3 });
  ok('查过的词能回放', L7.replayOf(S, '同一个词') !== null);
  L7.clearReplays(S);
  ok('清空后不再回放', L7.replayOf(S, '同一个词') === null);
  ok('清回放不扣次数', L7.snapshot(S, 3, 4).calls === 1);
}

console.log('\n【10】2026-11-26：面板取「最近活跃的真实会话」');
{
  // 面板是 HTTP 侧，拿不到 agent.id。以前读 (no-session) 桶，搜索都进真实桶之后
  // 面板永远显示 0/3。改成挑 at 最新的真实桶。
  const L8 = new SearchLedger();
  L8.record('sess-old', 'q', { docs: [] }, { cap: 3 });
  L8.bucket('sess-old').at = Date.now() - 60 * 1000; // 明确更早
  L8.record('sess-new', 'q', { docs: [] }, { cap: 3 });
  L8.bucket(undefined).at = Date.now() + 1000; // 全局桶就算「更新」也不该被选中
  const snap = L8.latestSnapshot(3, 4);
  ok('取的是最近活跃的真实会话', snap.sessionId === 'sess-new', String(snap.sessionId));
  ok('不会选中 (no-session)', snap.sessionId !== '(no-session)');
  ok('次数与上限对得上', snap.calls === 1 && snap.cap === 3, `${snap.calls}/${snap.cap}`);

  const L9 = new SearchLedger();
  L9.record(undefined, 'q', { docs: [] }, { cap: 3 });
  ok('没真实会话时退回全局桶', L9.latestSnapshot(3, 4).calls === 1);
  ok('退回时 sessionId 为 null', L9.latestSnapshot(3, 4).sessionId === null);
}

console.log('\n【11】2026-11-26：写入记忆清的是所有窗口的回放');
{
  const L10 = new SearchLedger();
  L10.record('win-a', '同一个词', { docs: [] }, { cap: 3 });
  L10.record('win-b', '同一个词', { docs: [] }, { cap: 3 });
  ok('清之前两个窗口都能回放', L10.replayOf('win-a', '同一个词') && L10.replayOf('win-b', '同一个词'));
  L10.clearReplays();
  ok('窗口 A 的回放清了', L10.replayOf('win-a', '同一个词') === null);
  ok('窗口 B 的回放也清了', L10.replayOf('win-b', '同一个词') === null);
  ok('次数不受影响', L10.snapshot('win-a', 3, 4).calls === 1);
}

console.log('\n【12】2026-11-26：回放 key 带检索范围和条数');
{
  const L11 = new SearchLedger();
  L11.record('s', '心跳', { docs: ['narrow'] }, { cap: 3, layers: ['l4', 'l2'], limit: 2 });
  ok('范围顺序不同也算同一个 key', L11.replayOf('s', '心跳', { layers: ['l2', 'l4'], limit: 2 }) !== null);
  ok('扩了层就不是同一个 key', L11.replayOf('s', '心跳', { layers: ['l2', 'l3', 'l4'], limit: 2 }) === null);
  ok('条数不同也不是同一个 key', L11.replayOf('s', '心跳', { layers: ['l2', 'l4'], limit: 10 }) === null);
  ok('窄结果不会被扩查拿去顶', L11.replayOf('s', '心跳', { layers: ['l3'], limit: 5 }) === null);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);