/**
 * TurnGuard 的断言 —— 钉死 2026-11-14/15 那场「门被顶死一整天」。
 *
 * 症状：`sleep-skip: busy-turn` 连跳 183 次，一条 `roll-miss` 都没有，
 * 精神从 39 一路掉到 0 也没睡。
 *
 * 那次的直接原因是一个整数计数器：`claimed` 加一、`turn-stopping` 减一。
 * 宿主里只要有一次收尾没回来（中断 / dispose / 重复 claimed），
 * 数字就永久挂住，保底的门被顶死。
 *
 * 跑法：node verify-turn-guard.mjs
 */
import { TurnGuard, TURN_STALE_MS } from '../lib/turn-guard.js';

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail ? `　${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? `　${detail}` : ''}`);
  }
}
function section(t) {
  console.log(`\n【${t}】`);
}

const T0 = new Date(2026, 10, 15, 14, 0, 0).getTime();

/** 可控时钟 */
function clock(start = T0) {
  let t = start;
  return { now: () => t, tick: (ms) => { t += ms; }, set: (v) => { t = v; } };
}

section('1 · 基本：开始 / 收尾');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  ok('初始状态不忙', g.busy() === false && g.count() === 0);
  g.begin('s1');
  ok('开始之后是忙的', g.busy() === true && g.count() === 1);
  g.end('s1');
  ok('收尾之后不忙了', g.busy() === false);
  ok('没记录过也能收尾（无害）', (() => { g.end('nobody'); return g.count() === 0; })());
}

section('2 · 幂等：重复 claimed 不累积（宿主真实会这样）');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  // 同一个会话 claimed 了三次 —— 用旧计数器就是 3，收尾一次还剩 2，永远归不了零
  g.begin('s1'); c.tick(1000);
  g.begin('s1'); c.tick(1000);
  g.begin('s1');
  ok('重复开始只算一个', g.count() === 1, `实际 ${g.count()}`);
  g.end('s1');
  ok('收尾一次就归零（不会剩 2）', g.count() === 0);
  ok('并且真的可以睡了', g.canSleep({ energy: 15 }).allowed === true);
}

section('3 · 超时失效：收尾事件丢了也不卡死（这次事故的核心）');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('s1');
  ok('刚开始是忙的', g.busy() === true);

  // 假设收尾事件永远没回来（中断 / dispose）
  c.tick(TURN_STALE_MS - 1000);
  ok('还没到超时线 → 仍然算忙', g.busy() === true, `过了 ${Math.round((TURN_STALE_MS - 1000) / 60000)} 分钟`);

  c.tick(2000); // 越过超时线
  ok('超过 30 分钟 → 自动失效，不忙了', g.busy() === false);
  ok('失效之后可以入睡（门不再被顶死）', g.canSleep({ energy: 15 }).allowed === true);
  ok('超时的记录被清掉了', g.count() === 0);
}

{
  // 复现事故：一个挂住的回合 + 精神见底
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('ghost');
  // 精神掉到 0，但回合还没超时
  const gate = g.canSleep({ energy: 0 });
  ok('精神 0 + 有回合在跑 → 仍然允许睡（见底不看门）', gate.allowed === true && gate.reason === 'dying', gate.reason);
}

section('4 · 见底无条件：任何闸都不该挡住它');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('s1');
  ok('精神 0.5 < 1 → dying，允许', g.canSleep({ energy: 0.5 }).reason === 'dying');
  ok('精神 0.99 → dying', g.canSleep({ energy: 0.99 }).reason === 'dying');
  // 边界：正好 1 不算见底
  ok('精神 1.0 → 不算见底（仍被门挡住）', g.canSleep({ energy: 1 }).reason === 'busy-turn');
  ok('精神 50 + 有回合 → 忙', g.canSleep({ energy: 50 }).reason === 'busy-turn');
  ok('精神 50 + 没回合 → 可以', (() => { g.clear(); return g.canSleep({ energy: 50 }).allowed === true; })());
}

section('5 · force（主人主动叫她说话）永远不准睡');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  ok('force + 空闲 → 仍不许睡', g.canSleep({ force: true, energy: 50 }).allowed === false);
  ok('并且 reason 是 forced', g.canSleep({ force: true, energy: 50 }).reason === 'forced');
  // 见底也不行 —— 那是「主人叫她」这一下的语义，不是她自己决定
  ok('force + 见底 → 也不许（主人主动叫她）', g.canSleep({ force: true, energy: 0 }).allowed === false);
}

section('6 · 多会话：各算各的');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('a');
  g.begin('b');
  ok('两个会话都在跑 = 2', g.count() === 2);
  g.end('a');
  ok('收尾一个还剩一个', g.count() === 1 && g.busy() === true);
  ok('还剩一个就不能睡', g.canSleep({ energy: 50 }).allowed === false);
  g.end('b');
  ok('都收尾了就能睡', g.canSleep({ energy: 50 }).allowed === true);
}

{
  // 会话 A 挂住超时，会话 B 刚开 —— 只清 A，B 仍然算忙
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('stuck');
  c.tick(TURN_STALE_MS + 1000);
  g.begin('fresh');
  ok('老的那个超时被清、新的还算忙', g.count() === 1 && g.busy() === true);
  ok('这时候仍然不能睡', g.canSleep({ energy: 50 }).reason === 'busy-turn');
}

section('7 · clear：插件卸载时的清场');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('a'); g.begin('b');
  g.clear();
  ok('clear() 全部清掉', g.count() === 0);
}

section('8 · 脏数据不炸');

{
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin(''); // 空 id
  ok('空 sessionId 也不炸', g.count() === 1);
  g.end('');
  ok('空 id 也能收尾', g.count() === 0);
  g.begin(null);
  ok('null 也能处理', g.count() === 1);
  g.clear();
  ok('clear(undefined) 清全部', g.count() === 0);
}

{
  // 时钟倒退（系统改时间）不该把记录卡死
  const c = clock();
  const g = new TurnGuard({ now: c.now });
  g.begin('s1');
  c.tick(-10 * 60 * 1000); // 时间往回跳
  ok('时钟倒退不炸', Number.isFinite(g.count()));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
