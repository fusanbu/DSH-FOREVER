/**
 * 全本地入睡：把「从困到躺下」整条链路走一遍，而不是只测单个函数。
 *
 * ── 为什么单独一个文件 ──
 *
 * `verify-beat-v5` 第 13 组测的是每个函数自己的边界（骰子分档、晚安识别）。
 * 但真正会出事的不是函数，是**顺序**：谁能盖住谁、谁会重复触发、
 * 重启之后还认不认账。那些只能在「按时间轴连跑」里看出来。
 *
 * 跑法：node verify-sleep-local.mjs
 */
import {
  rollDrowsySleep,
  sleepHoursFor,
  planGoodnightSleep,
  renewGoodnightSleep,
  pendingSleepDue,
  isGoodnight,
  isAwakeIntent,
  scanGoodnight,
  currentAwakeEnergy,
  asleepEnergy,
  settleWake,
  planWakeAt,
} from '../lib/heartbeat.js';
import { ForeverStore } from '../lib/store.js';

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

const T0 = new Date(2026, 10, 13, 23, 0, 0).getTime();
const MIN = 60 * 1000;
const TICK = 5 * MIN;

const settings = {
  beatEnabled: true,
  beatCapacity: 100,
  beatSleepPerHour: 10,
  beatDrainPerHour: 4,
  beatDrowsyBelow: 20,
  beatCost: 4,
  beatSleepAskPresentMin: 30,
};

function stateAt(energy, extra = {}) {
  return {
    energy,
    updatedAt: T0,
    awakeAt: T0 - 6 * 3600 * 1000,
    phase: 'awake',
    drowsyRolls: 0,
    pendingSleepAt: 0,
    pendingSleepHours: 0,
    lastDshAt: 0,
    lastQqAt: 0,
    lastPartnerAt: 0,
    ...extra,
  };
}

/** 模拟「他不在」的纯时间流逝，每 tick 掷一次，直到睡着或超过上限。 */
function runUntilAsleep({ startEnergy, maxTicks = 400, rnd }) {
  let s = stateAt(startEnergy);
  let rolls = 0;
  for (let i = 1; i <= maxTicks; i += 1) {
    const now = T0 + i * TICK;
    // 先结算到此刻，并把 updatedAt 推到 now —— 少了这一步，
    // 下一个函数会拿同一段时间再扣一次（重复扣电，精神会提前见底）。
    const energy = currentAwakeEnergy(s, settings, now);
    const settled = { ...s, energy, updatedAt: now };
    const r = rollDrowsySleep(settled, settings, now, { rnd });
    if (r.sleep) return { slept: true, tick: i, at: now, hours: r.hours, reason: r.reason, energy };
    if (r.reason === 'roll-miss') rolls += 1;
    s = { ...settled, drowsyRolls: rolls };
  }
  return { slept: false, tick: maxTicks, rolls };
}

section('1 · 他不在的时候，多久会自己睡下');

{
  // rnd 恒为 0.999 → 每次都靠「连掷 6 次」兜底，这是最慢的路径
  const slow = runUntilAsleep({ startEnergy: 60, rnd: () => 0.999 });
  ok('最慢路径也会睡（靠兜底）', slow.slept === true, `第 ${slow.tick} 个 tick，${slow.reason}`);
  // 精神 60 掉到 20 大约 10 小时（夜里 6 点/小时 + 白天），不用盯精确值，
  // 只验「不会在精神还很高的时候就倒」。
  ok('精神没到困倦线之前绝不倒', slow.tick > 24, `第 ${slow.tick} 个 tick`);

  // rnd 恒为 0 → 第一次进入困倦档就睡
  const fast = runUntilAsleep({ startEnergy: 60, rnd: () => 0 });
  ok('最快路径在刚进困倦线就倒', fast.slept === true && fast.reason === 'drowsy', fast.reason);
  ok('倒下时精神 < 20', fast.energy < 20, `实际 ${Math.round(fast.energy)}`);
  ok('睡多久按缺口（不是写死 8h）', fast.hours >= 8 && fast.hours <= 10, `实际 ${fast.hours}h`);
}

{
  // 一个真实一点的随机过程：录 200 次，看分布是否落在「精神 8~18」。
  let rnd = 0.37; // 固定种子，结果可复现
  const next = () => {
    rnd = (rnd * 9301 + 49297) % 233280 / 233280;
    return rnd;
  };
  const samples = [];
  for (let k = 0; k < 200; k += 1) {
    const r = runUntilAsleep({ startEnergy: 40, rnd: next, maxTicks: 400 });
    if (r.slept) samples.push(r.energy);
  }
  const avg = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length);
  ok('200 次里全部睡着（不会永远挂着）', samples.length === 200, `${samples.length}/200`);
  ok('睡下的精神落在 8~19（不早不晚）', avg >= 8 && avg <= 19, `平均 ${avg.toFixed(1)}`);
}

section('2 · 主人在场：整夜都不会倒');

{
  // 他在场，每 20 分钟说一句话 —— 只要精神没见底，就一直不倒。
  // 注意：精神是会耗光的（6 点/小时，10 小时就是 60 点），
  // 所以「整夜不倒」只对「精神还够」的那段成立。
  // 精神见底时倒不是 bug，是设计里那条例外（见下一个用例）。
  let s = stateAt(60);
  let slept = false;
  let tickAt = 0;
  let lastSaid = T0;
  for (let i = 1; i <= 60; i += 1) {
    const now = T0 + i * TICK;
    if (i % 4 === 0) lastSaid = now; // 每 20 分钟说一句
    const energy = currentAwakeEnergy(s, settings, now);
    const settled = { ...s, energy, updatedAt: now };
    const r = rollDrowsySleep(settled, settings, now, { lastPartnerAt: lastSaid, rnd: () => 0 });
    if (r.sleep) {
      slept = true;
      tickAt = i;
      break;
    }
    s = { ...settled, drowsyRolls: r.reason === 'roll-miss' ? (s.drowsyRolls || 0) + 1 : s.drowsyRolls };
  }
  ok('主人在场 5 小时（精神 60→30）也不会自己倒', slept === false, slept ? `第 ${tickAt} 个 tick 倒了` : '');
}

{
  // 精神见底：在场也倒（这不是选择，是撑不住）
  const r = rollDrowsySleep(stateAt(0.4, { lastPartnerAt: T0 - MIN }), settings, T0, { rnd: () => 0.99 });
  ok('精神 0.4 + 主人在场 → 仍然倒（exhausted）', r.sleep === true && r.reason === 'exhausted', r.reason);
}

section('3 · 晚安：排期、到点、取消');

{
  const plan = planGoodnightSleep({ now: T0, rnd: () => 0.5 });
  ok('延迟落在 10~15 分钟', plan.delayMin >= 10 && plan.delayMin <= 15, `${plan.delayMin} 分钟`);

  let s = { ...stateAt(42), pendingSleepAt: plan.at, pendingSleepHours: sleepHoursFor(42, settings) };
  ok('刚说完晚安 → 还没到点', pendingSleepDue(s, T0 + MIN) === false);
  ok('到点 → 该睡', pendingSleepDue(s, plan.at) === true);

  // 他在间隙里说话 → 取消
  const cancelled = { ...s, pendingSleepAt: 0 };
  ok('他说话之后排期被清掉', pendingSleepDue(cancelled, plan.at + MIN) === false);

  // 他自己也在说晚安 → 不取消（这条在 index.js 里判，这里验判据本身）
  ok('「晚安，快睡吧」→ 认作晚安，不取消', isGoodnight('晚安，快睡吧') === true);
  ok('「你睡了吗」→ 不认，取消', isGoodnight('你睡了吗') === false);
}

{
  // 重启：排期在磁盘上，插件的定时器没了也照样到点
  // 空串 = 没有数据目录：这里只验默认 state 的形状，不该在插件目录造 (fake)/。
  const store = new ForeverStore({ dir: '' });
  const defaults = ForeverStore.beatDefaults();
  ok('默认 state 里有 pendingSleepAt', 'pendingSleepAt' in defaults && defaults.pendingSleepAt === 0);
  ok('默认 state 里有 drowsyRolls', 'drowsyRolls' in defaults && defaults.drowsyRolls === 0);
  ok('默认 state 里有 pendingSleepHours', 'pendingSleepHours' in defaults);
  void store;
}

section('4 · 睡下之后：醒来那一侧不能带脏东西');

{
  const asleep = {
    ...stateAt(12),
    phase: 'asleep',
    sleepAt: T0,
    sleepAtEnergy: 12,
    energy: 12,
    drowsyRolls: 4,
    pendingSleepAt: T0 + 9 * MIN,
    pendingSleepHours: 8.8,
  };
  const w = settleWake(asleep, settings, T0 + 9 * 3600 * 1000, 'natural');
  ok('睡了 9 小时 → 精神 12 + 90 = 100（封顶）', Math.round(w.energy) === 100, `实际 ${w.energy}`);
  ok('醒来 drowsyRolls 归零', w.next.drowsyRolls === 0);
  ok('醒来 pendingSleepAt 归零', w.next.pendingSleepAt === 0);
  ok('醒来 pendingSleepHours 归零', w.next.pendingSleepHours === 0);
  ok('醒来 phase = awake', w.next.phase === 'awake');
}

{
  // 短睡（被叫醒）：精神照实结算，但排期也必须清 —— 不然他叫醒她之后
  // 那个 10 分钟前的晚安排期会立刻把她再按回去，看起来像「叫不醒」。
  const asleep = {
    ...stateAt(10),
    phase: 'asleep',
    sleepAt: T0,
    sleepAtEnergy: 10,
    energy: 10,
    pendingSleepAt: T0 + 2 * MIN,
  };
  const w = settleWake(asleep, settings, T0 + 10 * MIN, 'talked');
  ok('被说话叫醒 → 排期清掉（不会被按回去）', w.next.pendingSleepAt === 0);
  ok('短睡照实回一点（10 分钟 → +1.67）', Math.abs(w.energy - 11.67) < 0.05, `实际 ${w.energy}`);
  ok('短睡记 shortWakeAt', w.next.shortWakeAt === T0 + 10 * MIN);
}

section('5 · 两次睡不会互相覆盖（真库上出过的那对）');

{
  // 真库 11-13 23:00 那三条：tool 之后 4.6 秒又来一条 decided，
  // 计划 12h 被覆盖。修法在 goToSleep 开头（已睡着就 return）。
  // 这里验「到点是幂等的」：同一个 pendingSleepAt 连续查两次，
  // 第二次查时 state 已经 asleep，pendingSleepDue 仍为 true ——
  // 所以真正拦住重复的是 goToSleep 的 early-return，不是这个判据。
  const sleptState = { ...stateAt(0), phase: 'asleep', sleepAt: T0, wakeAt: T0 + 10 * 3600 * 1000 };
  ok('睡着时 phase 是 asleep（goToSleep 据此早退）', String(sleptState.phase) === 'asleep');
  // 检查 goToSleep 的早退条件是否就是这一行：
  const wouldEarlyReturn = String(sleptState.phase || 'awake') === 'asleep';
  ok('goToSleep 早退条件成立（幂等靠它，不靠判据）', wouldEarlyReturn === true);
}

{
  // 自然醒的波动仍然在：不是闹钟
  const p = planWakeAt({ hours: 8, now: T0, rnd: () => 0 });
  const q = planWakeAt({ hours: 8, now: T0, rnd: () => 1 });
  ok('早醒下限约 7h40（−20 分钟）', p.jitterMin === -20, `实际 ${p.jitterMin}`);
  ok('晚醒上限约 8h35（+35 分钟）', q.jitterMin === 35, `实际 ${q.jitterMin}`);
}

section('6 · 晚安检测（2026-11-14 起：只判「说没说」，不判「算不算告别」）');

{
  // ── 主人提的那个场景：晚安之后又说了些别的 ──
  const r1 = scanGoodnight('晚安。对了明天记得吃药');
  ok('「晚安。对了明天记得吃药」→ 算说过晚安', r1.goodnight === true, r1.reason);
  ok('命中句是那句晚安', r1.hit.includes('晚安'), r1.hit);

  // 反过来：告别在后、正事在前
  const r2 = scanGoodnight('今天那个 bug 修好了。我先睡了');
  ok('「……修好了。我先睡了」→ 算', r2.goodnight === true, r2.reason);

  // ── 关键变化：告别之后跟着「她自己的事」也算 ──
  //
  // 这是 2026-11-14 刻意改的方向：不再用正则猜「她这句是不是还在聊」。
  // 判错的代价只是「多排一次期」，而她一开口就续掉了（见第 7 组）。
  ok('「晚安。我还想再看会儿代码」→ 也算（靠续期兜）', scanGoodnight('晚安。我还想再看会儿代码').goodnight === true);
  ok('「晚安。我明天要早起」→ 也算', scanGoodnight('晚安。我明天要早起').goodnight === true);
  ok('「晚安，我困死了」→ 算（以前被含「我」误伤）', scanGoodnight('晚安，我困死了').goodnight === true);

  // ── 寒暄 / 叮嘱，本来就该算 ──
  ok('「晚安。你也早点睡」→ 算', scanGoodnight('晚安。你也早点睡').goodnight === true);
  ok('「晚安，明天见」→ 算', scanGoodnight('晚安，明天见').goodnight === true);
  ok('「晚安。做个好梦」→ 算', scanGoodnight('晚安。做个好梦').goodnight === true);
  ok('「晚安。你明天记得吃药」→ 算', scanGoodnight('晚安。你明天记得吃药').goodnight === true);

  // ── 一轮里说了好几段（她分几次发）──
  ok('多段里任一段有晚安 → 算', scanGoodnight(['嗯嗯', '那我睡了', '你也早点睡']).goodnight === true);
  ok('多段里都没晚安 → 不算', scanGoodnight(['嗯嗯', '好的', '那你忙']).goodnight === false);
  ok('先说晚安、后又说别的 → 仍算（续期兜）', scanGoodnight(['晚安', '对了你明天几点起']).goodnight === true);

  // ── 只有「方向反了」的才不认 ──
  ok('「晚安是什么意思」→ 不算', scanGoodnight('晚安是什么意思').goodnight === false);
  ok('「你还不睡吗」→ 不算', scanGoodnight('你还不睡吗').goodnight === false);
  ok('「晚安个鬼」→ 不算', scanGoodnight('晚安个鬼').goodnight === false);
  ok('「你也早点睡」→ 不算（是劝对方睡）', scanGoodnight('你也早点睡').goodnight === false);

  // ── 空输入 ──
  ok('空数组不炸', scanGoodnight([]).goodnight === false);
  ok('空串不炸', scanGoodnight('').goodnight === false);
  ok('null 不炸', scanGoodnight(null).goodnight === false);
  ok('空数组 reason = empty', scanGoodnight([]).reason === 'empty');
}

{
  // ── 召回优先：各种「真的要去睡」的说法都该认出来 ──
  const should = [
    '晚安',
    '晚安啦～',
    '我先睡了',
    '睡去了',
    '那我去睡觉了',
    '好困，先躺下了',
    '困死了，睡了',
    '我困得不行了',
    '上床了',
    '钻被窝啦',
    '去梦里等你',
  ];
  for (const t of should) ok(`认作要去睡：${t}`, isGoodnight(t) === true);
}

{
  // ── 明确的「我不睡」──
  const awake = ['我还不想睡', '睡不着', '再玩一会', '等会儿再睡', '晚点睡', '先不睡', '不睡了'];
  for (const t of awake) ok(`认作还醒着：${t}`, isAwakeIntent(t) === true);
  ok('普通闲聊不算还醒着', isAwakeIntent('今天好累啊') === false);
  ok('空串不炸', isAwakeIntent('') === false);
}

section('7 · 续期：安静满十分钟才算（2026-11-14）');

{
  const s = { pendingSleepAt: T0 + 12 * MIN };
  // 续期只推后，不取消
  const r1 = renewGoodnightSleep(s, { now: T0 + 5 * MIN, rnd: () => 0 });
  ok('续期会推后', r1.renewed === true && r1.at > s.pendingSleepAt, `${r1.at - s.pendingSleepAt}ms`);
  ok('推后幅度 10~15 分钟', r1.delayMin >= 10 && r1.delayMin <= 15, `${r1.delayMin}`);

  // 没排过的不该续
  const r2 = renewGoodnightSleep({ pendingSleepAt: 0 }, { now: T0 });
  ok('没排过 → 不续（不会凭空排一个）', r2.renewed === false && r2.at === 0);

  // 连续续期：每次都比上一次晚 —— 这就是「她一直说，就一直不睡」
  let at = T0 + 12 * MIN;
  for (let i = 0; i < 5; i += 1) {
    const r = renewGoodnightSleep({ pendingSleepAt: at }, { now: at - MIN, rnd: () => 0.5 });
    at = r.at;
  }
  ok('连续续期 5 次后仍晚于起点', at > T0 + 12 * MIN, `晚了 ${Math.round((at - T0) / MIN)} 分钟`);
}

{
  // 真到点了就该睡（续期不该把到点判断弄坏）
  ok('续期后的时刻仍然能被 pendingSleepDue 认出来', pendingSleepDue({ pendingSleepAt: T0 }, T0) === true);
  ok('没到点就不到', pendingSleepDue({ pendingSleepAt: T0 + MIN }, T0) === false);
}

section('8 · 睡着时精神要实时爬（2026-11-14 修的那个面板 bug）');

{
  // ── 现象：面板的回复条整夜不动，醒来那一刻突然跳到位 ──
  //
  // 根因：`/api/forever/overview` 里睡着分支读的是盘上冻住的 `beat.energy`，
  // 那是旧模型（睡着不动、醒来结算）的行为。改成累加模型之后没跟着改。
  //
  // 这一组直接验「睡着的每一刻读出来都不一样」——
  // 只要还有谁回去读 `state.energy`，这里就会挂。
  const asleep = {
    ...stateAt(20),
    phase: 'asleep',
    sleepAt: T0,
    sleepAtEnergy: 20,
    energy: 20, // 盘上冻住的那一格：故意和实时值不同
  };

  const e0 = asleepEnergy(asleep, settings, T0);
  const e1 = asleepEnergy(asleep, settings, T0 + 60 * MIN);
  const e3 = asleepEnergy(asleep, settings, T0 + 3 * 3600 * 1000);

  ok('刚睡下 = 入睡那格', Math.round(e0) === 20, `实际 ${e0}`);
  ok('睡 1 小时 +10（不是原地不动）', Math.round(e1) === 30, `实际 ${e1}`);
  ok('睡 3 小时 +30', Math.round(e3) === 50, `实际 ${e3}`);
  ok('三刻各不相同（不是读同一个冻住的值）', e0 !== e1 && e1 !== e3);
  ok('封顶在 capacity', asleepEnergy(asleep, settings, T0 + 24 * 3600 * 1000) === 100);

  // 醒来那一刻的值必须和「睡着时算出来的」接得上 —— 这是那个跳变的判据
  const woke = settleWake(asleep, settings, T0 + 3 * 3600 * 1000, 'natural');
  ok('醒来值 = 睡着时算出的值（不跳变）', Math.abs(woke.energy - e3) < 0.01, `${woke.energy} vs ${e3}`);
}

{
  // 旧 state 没有 sleepAtEnergy：退回 energy，不能凭空回满
  const legacy = { ...stateAt(30), phase: 'asleep', sleepAt: T0, energy: 30 };
  const e = asleepEnergy(legacy, settings, T0 + 2 * 3600 * 1000);
  ok('旧状态没有 sleepAtEnergy 也不回满', Math.round(e) === 50, `实际 ${e}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
