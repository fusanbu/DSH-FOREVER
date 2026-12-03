/**
 * 心跳 v4 的验收：她可以自己决定睡、自己自然醒。
 *
 *   node verify-beat-v4.mjs
 *
 * 只测纯函数（解析 / 计划醒来时刻 / 醒来结算）——
 * 「真的去睡」要动 settings 和定时器，那部分走面板或散文人工验。
 */
import { planWakeAt, wakeDue, settleWake, asleepEnergy } from '../lib/heartbeat.js';
import { sleepMarkOf } from '../lib/outreach.js';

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

const H = 3600000;
const settings = { beatCapacity: 100, beatSleepPerHour: 10, beatDrainPerHour: 4 };

console.log('\n【1】「我要去睡了」只认括号里的整句');
ok('[睡 8h] → 8', sleepMarkOf('[睡 8h]') === 8);
ok('【睡】→ 默认 8', sleepMarkOf('【睡】') === 8);
ok('[睡觉 6 小时] → 6', sleepMarkOf('[睡觉 6 小时]') === 6);
ok('[睡 7H] 大小写都行', sleepMarkOf('[睡 7H]') === 7);
ok('「睡吧」不算', sleepMarkOf('睡吧') === null);
ok('「我去睡了哦」不算', sleepMarkOf('我去睡了哦') === null);
ok('「你不要睡了」不算', sleepMarkOf('你不要睡了') === null);
ok('[睡 99h] 封顶 14', sleepMarkOf('[睡 99h]') === 14);
ok('[睡 0.1h] 保底 0.5', sleepMarkOf('[睡 0.1h]') === 0.5);
ok('空串不算', sleepMarkOf('') === null);

console.log('\n【2】自然醒不是闹钟：8 小时 = 7h40 ~ 8h35');
{
  const now = 1_800_000_000_000;
  const early = planWakeAt({ hours: 8, now, rnd: () => 0 });
  const late = planWakeAt({ hours: 8, now, rnd: () => 1 });
  ok('最早 7h40', Math.round((early.wakeAt - now) / 60000) === 460, `${Math.round((early.wakeAt - now) / 60000)} 分`);
  ok('最晚 8h35', Math.round((late.wakeAt - now) / 60000) === 515, `${Math.round((late.wakeAt - now) / 60000)} 分`);
  const h = planWakeAt({ hours: 0.1, now, rnd: () => 0.5 }).hours;
  ok('下限 0.5 小时', h === 0.5);
  const h2 = planWakeAt({ hours: 30, now, rnd: () => 0.5 }).hours;
  ok('上限 14 小时', h2 === 14);
}

console.log('\n【3】到点没有');
{
  ok('wakeAt 为 0 = 没到点', wakeDue({ wakeAt: 0 }, Date.now()) === false);
  ok('还没到', wakeDue({ wakeAt: Date.now() + 1000 }) === false);
  ok('过了', wakeDue({ wakeAt: Date.now() - 1000 }) === true);
}

console.log('\n【4】醒来结算：入睡那格 + 已睡小时 × 10');
{
  const now = 1_800_000_000_000;
  const state = {
    phase: 'asleep',
    energy: 31.5,
    sleepAtEnergy: 31.5,
    sleepAt: now - 3.5 * H,
    wakeAt: now - 60000,
    sleepPlanHours: 3.5,
  };
  const r = settleWake(state, settings, now, 'natural');
  ok('精神 31.5 + 35 = 66.5', Math.abs(r.energy - 66.5) < 0.01, String(r.energy));
  ok('睡了 3.5 小时', Math.abs(r.sleptHours - 3.5) < 0.01, String(r.sleptHours));
  ok('切回醒着', r.next.phase === 'awake');
  ok('wakeAt 清掉（不会二次触醒）', r.next.wakeAt === 0);
  ok('sleepAtEnergy 清掉', r.next.sleepAtEnergy === 0);
  ok('记下这次睡了多久', Math.abs(r.next.sleepHours - 3.5) < 0.01);
  ok('睡眠起点清空', r.next.sleepAt === 0);
  ok('醒了要记 awakeAt', r.next.awakeAt === now);
}

console.log('\n【5】睡不着过头：封顶');
{
  const now = 1_800_000_000_000;
  const state = { phase: 'asleep', energy: 70, sleepAtEnergy: 70, sleepAt: now - 20 * H };
  ok('睡 20 小时还是 100', settleWake(state, settings, now).energy === 100);
  ok('asleepEnergy 同样封顶', asleepEnergy(state, settings, now) === 100);
}

console.log('\n【6】醒着状态被误调也安全');
{
  const now = 1_800_000_000_000;
  const state = { phase: 'awake', energy: 40, sleepAt: 0, sleepAtEnergy: 0, sleepHours: 5 };
  const r = settleWake(state, settings, now);
  ok('不会炸', !!r.next);
  ok('沿用上次睡了几小时', r.next.sleepHours === 5);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
if (fail > 0) process.exitCode = 1;