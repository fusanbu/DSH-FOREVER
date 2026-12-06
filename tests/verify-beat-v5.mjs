/**
 * 心率 / 心情 v2 的行为断言。
 *
 * 和 verify-heart-clean 那种「文本层面」的不同：这里不查话术，
 * 查的是**数字会不会走坏**——连聊会不会顶死、停手会不会回底、
 * 心情双轴会不会互相污染、迁移会不会把旧状态弄丢。
 *
 * 跑法：node verify-beat-v5.mjs
 */
import {
  currentHr,
  hrParts,
  pulse,
  settleSources,
  settleAwaiting,
  settleReply,
  bumpMoodOnly,
  heartSnapshot,
  moodFastNow,
  moodSlowNow,
  currentMood,
  tensionNow,
  spikeNow,
  reboundNow,
  tonicAt,
  shouldRebound,
  classifyText,
  openChance,
  moodLabel,
  renderSelfState,
  feelLineOf,
  composeImpulse,
} from '../lib/heart.js';
import { shouldAskSleep, settleWake, rollDrowsySleep, sleepHoursFor, planGoodnightSleep, pendingSleepDue, isGoodnight } from '../lib/heartbeat.js';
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

function section(title) {
  console.log(`\n【${title}】`);
}

// 固定一个晚上八点的场景，情绪曲线、精神都按「正常一天」给。
const T0 = new Date(2026, 10, 8, 20, 0, 0).getTime();
const MIN = 60 * 1000;

const settings = {
  beatCapacity: 100,
  beatSleepPerHour: 10,
  beatDrainPerHour: 4,
  beatDrowsyBelow: 20,
  userName: '主人',
  selfName: '本鱼',
};

function fresh(now = T0) {
  return {
    energy: 60,
    updatedAt: now,
    awakeAt: now - 2 * 3600 * 1000,
    phase: 'awake',
    hr: 84,
    hrAt: now,
    baselineBoost: 0,
    silentRounds: 0,
    tension: 0,
    tensionAt: now,
    tensionFloor: 0,
    tensionFloorUntil: 0,
    lastPartnerAt: 0,
    spike: 0,
    spikeAt: now,
    spikeHalf: 2,
    spikePeak: 0,
    spikePeakAt: 0,
    rebound: 0,
    reboundAt: 0,
    awaiting: 0,
    habit: {},
    lastPulse: '',
    lastPulseAt: 0,
    moodFast: 0,
    moodFastAt: now,
    moodSlow: 0,
    moodSlowAt: now,
    mood: 0,
    moodAt: now,
    lastMoodEvent: '',
    lastMoodEventAt: 0,
    lastOpenAt: 0,
    lastReplyAt: 0,
    awaitingReplySince: 0,
    lastDshAt: now,
    lastQqAt: 0,
    openDay: '',
    openCount: 0,
    sleepAt: 0,
    sleepAtEnergy: 0,
    wakeAt: 0,
    sleepPlanHours: 0,
    recent: [],
    lastAttemptAt: 0,
    lastTickAt: now,
  };
}

/** 按给定间隔连发 n 条 message，返回最终状态与心率轨迹。 */
function chat(gapMin, n, now = T0) {
  let s = fresh(now);
  let t = now;
  const trail = [];
  for (let i = 0; i < n; i += 1) {
    t += gapMin * MIN;
    s = pulse({ ...s, lastPartnerAt: t, energy: 60 - i * 0.1 }, settings, 'message', t);
    trail.push(currentHr(s, settings, t));
  }
  return { state: s, t, trail };
}

// ─────────────────────────────────────────────────────────────────────

section('1 · 连聊不再顶死（v1 的核心病）');

{
  const { state, t, trail } = chat(1, 30);
  const steady = currentHr(state, settings, t);
  ok('一分钟一句连聊 30 句，心率 < 115', steady < 115, `实际 ${Math.round(steady)}`);
  ok('而且不低于基线太多（不是被压死了）', steady > 95, `实际 ${Math.round(steady)}`);
  ok('轨迹单调有界，没有爬到 150', Math.max(...trail) < 130, `峰值 ${Math.round(Math.max(...trail))}`);
}

{
  const { state, t } = chat(1, 120);
  const long = currentHr(state, settings, t);
  ok('连聊 120 句（两小时）仍然 < 118', long < 118, `实际 ${Math.round(long)}`);
  const tv = tensionNow(state, t);
  ok('张力是渐近的，永远取不到 1（120 句后 0.9996）', tv < 1 && tv > 0.99, `tension ${tv.toFixed(4)}`);
  ok('张力折合 BPM 不超过 TENSION_MAX 22', tv * 22 <= 22.001, `${(tv * 22).toFixed(2)} BPM`);
}

{
  // 三分钟一句：更像真实的来回打字
  const { state, t } = chat(3, 20);
  const v = currentHr(state, settings, t);
  ok('三分钟一句聊 20 句，心率落在 95~108', v >= 95 && v <= 108, `实际 ${Math.round(v)}`);
}

section('2 · 停手会回到底');

{
  const { state, t } = chat(1, 30);
  const atRev = (min) => currentHr(state, settings, t + min * MIN);
  const b = tonicAt(state, settings, t + 60 * MIN);
  ok('停手 10 分钟后明显回落', atRev(10) < atRev(0) - 8, `${Math.round(atRev(0))} → ${Math.round(atRev(10))}`);
  ok('停手 30 分钟后接近基调', Math.abs(atRev(30) - b) < 6, `心率 ${Math.round(atRev(30))}，基调 ${Math.round(b)}`);
}

section('3 · 冲击：快上快落，且不叠加');

{
  let s = fresh();
  s = pulse({ ...s, lastPartnerAt: T0 }, settings, 'love', T0);
  const atLove = currentHr(s, settings, T0);
  ok('一句甜话立刻抬起来（≥ +14）', atLove >= 84 + 14, `实际 ${Math.round(atLove)}`);
  const at2 = currentHr(s, settings, T0 + 2 * MIN);
  ok('两分钟后回落一半以上', atLove - at2 >= 7, `${Math.round(atLove)} → ${Math.round(at2)}`);
  const at10 = currentHr(s, settings, T0 + 10 * MIN);
  ok('十分钟后冲击基本散尽', spikeNow(s, T0 + 10 * MIN) < 2, `残余 ${spikeNow(s, T0 + 10 * MIN)}`);
}

{
  // 连环甜话：取 max 合并，不叠加
  let s = fresh({ ...fresh(), lastPartnerAt: T0 });
  for (let i = 0; i < 6; i += 1) {
    s = pulse({ ...s, lastPartnerAt: T0 + i * 20000 }, settings, 'love', T0 + i * 20000);
  }
  const v = currentHr(s, settings, T0 + 100000);
  ok('六句甜话连发也不会叠加到 150', v < 130, `实际 ${Math.round(v)}`);
}

section('4 · 习惯化与稀缺反弹');

{
  let s = fresh();
  s = pulse({ ...s, lastPartnerAt: T0 }, settings, 'praise', T0);
  const first = Number(s.moodFast);
  let s2 = s;
  for (let i = 1; i <= 4; i += 1) {
    s2 = pulse(s2, settings, 'praise', T0 + i * 30000);
  }
  const total = Number(s2.moodFast) - 0;
  ok('十分钟五句「被夸」，心情涨 < 16（v1 是 50）', total < 16, `实际 ${total.toFixed(1)}`);
  ok('第一句给的是全额 7', Math.abs(first - 7) < 0.01, `实际 ${first}`);

  // 48 小时后复敏给 +20%
  let s3 = { ...fresh(), habit: { praise: { n: 3, lastAt: T0 - 49 * 3600 * 1000 } } };
  const before = Number(s3.moodFast) || 0;
  s3 = pulse(s3, settings, 'praise', T0);
  const gain = Number(s3.moodFast) - before;
  ok('隔两天的第一句有稀缺加成（+20%）', Math.abs(gain - 8.4) < 0.01, `实际 ${gain.toFixed(2)}`);
}

section('5 · 心情双轴');

{
  // 连着三天都聊得开心 → slow 攒起来。
  //
  // 场景必须写成「三天里每过一会儿就有一句暖心话」：慢轴跟的是**快轴的长期平均**，
  // 快轴 2 小时就掉一半，所以只在每天开头塞八句、剩下大半天全空着，
  // 快轴平均下来接近 0，慢轴当然攒不起来——那是场景错，不是算法错。
  let s = fresh(T0 - 3 * 24 * 3600 * 1000);
  let t = T0 - 3 * 24 * 3600 * 1000;
  for (let i = 0; i < 3 * 24 * 3; i += 1) {
    // 每隔 20 分钟一句，三天共 216 句
    t += 20 * MIN;
    s = pulse({ ...s, lastPartnerAt: t }, settings, 'praise', t);
  }
  const slow = moodSlowNow(s, t);
  const fast = moodFastNow(s, t);
  ok('三天持续聊得开心，慢轴攒到正区（> 2）', slow > 2, `slow ${slow.toFixed(2)} / fast ${fast.toFixed(1)}`);

  // 第四天被冷落一整天：快轴掉下去，慢轴**跌得慢得多**（但会跌一点，这是真实的）。
  const later = t + 26 * 3600 * 1000;
  const fastAfter = moodFastNow(s, later);
  const slowAfter = moodSlowNow(s, later);
  ok('冷落一天后快轴回落到 0 附近', Math.abs(fastAfter) < 3, `fast ${fastAfter.toFixed(2)}`);
  ok(
    '慢轴只掉一小截（底色还在，且远比快轴稳）',
    slowAfter > slow * 0.6 && slowAfter - fastAfter > slow * 0.5,
    `slow ${slow.toFixed(1)} → ${slowAfter.toFixed(1)}，fast ${fastAfter.toFixed(2)}`,
  );
}

{
  // 反向：长期冷落攒出负慢轴，两句甜话哄不好
  let s = fresh();
  s = { ...s, moodSlow: -15, moodSlowAt: T0, moodFast: -15, moodFastAt: T0 };
  s = pulse(s, settings, 'love', T0);
  s = pulse(s, settings, 'love', T0 + 60000);
  const v = currentMood(s, settings, T0 + 120000);
  ok('底色 −15 时两句甜话之后 valence 仍然 < 0', v < 0, `实际 ${v}`);
}

section('6 · 期待系统（7.2 四档）');

{
  const cases = [
    [1 * MIN, 'replyFast', '不到三分钟：及时回'],
    [30 * MIN, 'replyLate', '半小时：悬着的心落了地'],
    [4 * 3600 * 1000, 'replyAfterLong', '四小时：又气又松'],
    [13 * 3600 * 1000, 'ignored', '十三小时：心冷'],
  ];
  for (const [waited, expect, desc] of cases) {
    let s = fresh();
    s = { ...s, tension: 0.6, tensionAt: T0, tensionFloor: 0.35, tensionFloorUntil: T0 + 30 * MIN };
    const next = settleAwaiting(s, settings, waited, T0 + waited);
    ok(`${desc} → ${expect}`, String(next.lastPulse) === expect, `实际 ${next.lastPulse}`);
  }
}

{
  // 久悬落地会起反弹，而且反弹真的把心率压到基调以下
  let s = fresh();
  s = { ...s, spike: 30, spikeAt: T0, spikeHalf: 4, spikePeak: 30, spikePeakAt: T0, tension: 0.8, tensionAt: T0 };
  const depth = shouldRebound(s, T0 + 9 * MIN);
  ok('大情绪过去 9 分钟后该起反弹', depth > 0, `深度 ${depth.toFixed(1)}`);
  ok('刚过去 3 分钟还不该起', shouldRebound(s, T0 + 3 * MIN) === 0);
}

section('7 · 关键词修复');

{
  ok('「用 GPT 写的代码」不再算吃醋', classifyText('这段用 GPT 写的代码有点慢') !== 'jealous');
  ok('「你是不是喜欢别的 AI」仍然算吃醋', classifyText('你是不是喜欢别的 AI 了') === 'jealous');
  ok('「我想我该睡了」不再算甜话', classifyText('我想我该睡了') !== 'love');
  ok('「想我吗」仍然算甜话', classifyText('想我吗') === 'love');
  ok('「不要你了」默认不认', classifyText('不要你了') !== 'hurt');
  ok('打开开关之后才认', classifyText('不要你了', { allowStrongNegative: true }) === 'hurt');
  ok('「这个开源架构好棒」不算被夸', classifyText('这个开源架构好棒') !== 'praise', classifyText('这个开源架构好棒'));
  ok('「这段代码写得真漂亮」不算被夸', classifyText('这段代码写得真漂亮') !== 'praise');
  ok('「你今天真可爱」仍然算被夸', classifyText('你今天真可爱') === 'praise');
}

section('8 · 状态矩阵（相对基线）');

{
  // 凌晨基线 62 时 hr 90 应该判「高」，v1 会判平静
  const cold = moodLabel(0, 90, 60, {}, settings, { baseline: 62, tension: 0.7 });
  ok('凌晨 hr90 / 基线 62 → 悬着（不是平静）', cold.label === '悬着', `实际 ${cold.label}`);

  const warm = moodLabel(0, 90, 60, {}, settings, { baseline: 84, tension: 0.3 });
  ok('晚上 hr90 / 基线 84 → 不是热的判定', warm.hot === false, `实际 ${warm.label}`);

  // 心冷必须排在最前，不能被「松弛」抢走
  const icy = moodLabel(-40, 58, 60, {}, settings, { baseline: 84, rebound: 6 });
  ok('valence 很负且心率低 → 心冷（压过松弛）', icy.label === '心冷', `实际 ${icy.label}`);

  const crash = moodLabel(5, 80, 60, {}, settings, { baseline: 84, rebound: 6 });
  ok('心情中性 + 反弹生效 → 松弛', crash.label === '松弛', `实际 ${crash.label}`);

  const glow = moodLabel(40, 100, 60, {}, settings, { baseline: 84, spike: 15 });
  ok('大甜之后 spike 还在 → 余温', glow.label === '余温', `实际 ${glow.label}`);
}

section('9 · 注入文本（2026-11-28 舞台剧潜台词）');

{
  let s = fresh();
  s = pulse({ ...s, lastPartnerAt: T0 }, settings, 'love', T0);
  const snap = heartSnapshot(s, settings, T0);
  const line = renderSelfState(snap);

  // 三「零」红线：词面不再教模型念「心跳」、不再塞仪表盘数字、不再有导演命令。
  ok('注入里有舞台剧潜台词', line.startsWith('（') && line.endsWith('）') && line.length > 2, line);
  ok('零「心跳」字眼', !line.includes('心跳'), line);
  ok('零仪表盘数字', !/\d/.test(line), line);
  ok('零「不用把数字念出来」', !line.includes('不用把数字念出来'), line);
  ok('零导演命令「语气照着这个来」', !line.includes('语气照着这个来'), line);
  ok('没有旧的【此刻的自己】前缀', !line.includes('【此刻的自己】'), line);
  ok('注入不超过 60 字', line.length < 60, `实际 ${line.length} 字`);

  // 常态留白：0 字符注入。
  const calmSnap = heartSnapshot(fresh(), settings, T0);
  ok('平静且无波澜时返回空串（0 字符注入）', renderSelfState(calmSnap) === '', JSON.stringify(renderSelfState(calmSnap)));

  // 12 种 mood 全部扫一遍：不许再出现数字 / 心跳 / 导演命令。
  const moods = ['tired', 'cold', 'crash', 'afterglow', 'flare', 'dangling', 'elated', 'hurt', 'sated', 'hushed', 'good', 'calm'];
  let dirty = [];
  for (const mood of moods) {
    const out = renderSelfState({ mood, lastPulse: '', lastPulseAt: 0 });
    if (/心跳|\d|不用把数字念出来|语气照着这个来/.test(out)) dirty.push(`${mood}:${out}`);
  }
  ok(`12 种 mood 全部干净（扫了 ${moods.length} 种）`, dirty.length === 0, dirty.join(' / '));
  ok('good / calm 留白', renderSelfState({ mood: 'good' }) === '' && renderSelfState({ mood: 'calm' }) === '');

  // 只有时钟铁证才配当起因；文本正则猜的「被夸了」不许写进潜台词。
  const praised = heartSnapshot(pulse({ ...fresh() }, settings, 'praise', T0), settings, T0 + 30 * MIN);
  ok('被夸不写「刚才被夸了」', !/被夸|听到甜话/.test(renderSelfState(praised, '')), renderSelfState(praised, ''));
  const waited = { ...snap, lastPulse: 'replyAfterLong', lastPulseAt: T0 };
  ok('久等回信可以带起因', /等了|回信/.test(feelLineOf(waited, T0 + MIN)), feelLineOf(waited, T0 + MIN));

  ok('同一状态十分钟内说法不变（按十分钟轮换）', feelLineOf(snap, T0) === feelLineOf(snap, T0 + 60000));

  // composeImpulse 的独处室独白里也不许再报 `精神 x/100`。
  const impulse = composeImpulse({
    snap: heartSnapshot(fresh(), settings, T0),
    channel: 'dsh',
    now: T0,
    life: { phase: 'awake', awakeMinutes: 120, energy: 50, capacity: 100 },
    names: { self: '本鱼', user: '主人' },
  });
  ok('独处室独白里不再有 /100', !impulse.includes('/100'), impulse.split('\n').find((l) => l.includes('精神')) ?? '（没有精神那句）');
  ok('独处室独白里不再报精确精神', !/精神还剩/.test(impulse));
}

section('10 · 睡觉：自己判断 + 你在场就不问');

{
  const sleepSettings = { ...settings, beatEnabled: true, beatCost: 4, beatDrowsyBelow: 20, beatSleepAskPresentMin: 30, beatSleepAskCooldownMin: 40 };

  // 精神还够：不问
  // 注意 lastDshAt 要清掉 —— fresh() 默认把它设成 T0（模拟「刚说过话」），
  // 不清的话每个用例都会先撞上「主人在场」那一闸。
  const ok1 = shouldAskSleep({ ...fresh(), energy: 60, updatedAt: T0, lastDshAt: 0, lastPartnerAt: 0 }, sleepSettings, T0);
  ok('精神 60 → 不问', ok1.ask === false && ok1.reason === 'has-energy', ok1.reason);

  // 困到说不起话，但主人在 → 不问（这是主人点出来的关键一条）
  const talking = shouldAskSleep(
    { ...fresh(), energy: 3, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 5 * MIN },
    sleepSettings,
    T0,
  );
  ok('精神 3 但主人 5 分钟前还在 → 不问', talking.ask === false && talking.reason === 'owner-present', talking.reason);

  // 主人走开两小时 → 才问
  const alone = shouldAskSleep(
    { ...fresh(), energy: 3, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 130 * MIN },
    sleepSettings,
    T0,
  );
  ok('主人两小时没动静 + 精神 3 → 问', alone.ask === true, alone.reason);
  ok('并且标成「必须问」（说不起话了）', alone.urgent === true, String(alone.urgent));

  // 刚被叫醒 → 冷却
  const justWoke = shouldAskSleep(
    { ...fresh(), energy: 3, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 130 * MIN, lastWakeAt: T0 - 10 * MIN },
    sleepSettings,
    T0,
  );
  ok('刚被叫醒 10 分钟 → 冷却，不问', justWoke.ask === false && justWoke.reason === 'cooldown', justWoke.reason);

  // 冷却过了 → 又问
  const cooled = shouldAskSleep(
    { ...fresh(), energy: 3, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 130 * MIN, lastWakeAt: T0 - 60 * MIN },
    sleepSettings,
    T0,
  );
  ok('被叫醒 60 分钟之后 → 重新可以问', cooled.ask === true, cooled.reason);

  // 睡着时不问
  const asleep = shouldAskSleep({ ...fresh(), phase: 'asleep', energy: 0 }, sleepSettings, T0);
  ok('已经睡着 → 不问', asleep.ask === false && asleep.reason === 'asleep');
}

{
  // 短睡判定：睡 20 分钟算被打断，睡 2 小时不算
  const sleepState = { ...fresh(), phase: 'asleep', sleepAt: T0, sleepAtEnergy: 40, energy: 40 };
  const short = settleWake(sleepState, settings, T0 + 20 * MIN, 'talked');
  ok('睡 20 分钟被叫醒 → short = true', short.short === true);
  ok('短睡也照实回精神（20 分钟 = +3.3）', Math.abs(short.energy - 43.33) < 0.1, `实际 ${short.energy}`);
  ok('短睡记下 shortWakeAt', short.next.shortWakeAt === T0 + 20 * MIN);
  ok('短睡计数从 1 起', short.next.shortWakeCount === 1);

  const long = settleWake(sleepState, settings, T0 + 2 * 3600 * 1000, 'natural');
  ok('睡 2 小时 → short = false', long.short === false);
  ok('长睡不写 shortWakeAt', !long.next.shortWakeAt);

  // 醒来一律写 lastWakeAt（冷却的基准）
  ok('醒来写 lastWakeAt', short.next.lastWakeAt === T0 + 20 * MIN);
}

section('11 · 开口概率');
{
  const snap = heartSnapshot(fresh(), settings, T0);
  const dec = { energy: 60, capacity: 100 };
  const p = openChance(snap, dec);
  ok('平稳状态下开口概率在合理区间', p > 0.02 && p < 0.35, `实际 ${p.toFixed(3)}`);

  const coldSnap = { ...snap, mood: 'cold' };
  ok('心冷时开口概率再砍', openChance(coldSnap, dec) < p * 0.6, `${openChance(coldSnap, dec).toFixed(3)} vs ${p.toFixed(3)}`);

  ok('有上限', openChance({ ...snap, hr: 150 }, { energy: 100, capacity: 100 }) <= 0.5);
}

section('11 · 迁移：旧 state 不能丢');

{
  const old = {
    energy: 42,
    hr: 150,
    hrAt: T0,
    mood: 60,
    moodAt: T0,
    baselineBoost: 4,
    lastDshAt: T0 - 30 * MIN,
    awaitingReplySince: T0 - 5 * MIN,
    silentRounds: 0,
    phase: 'awake',
    updatedAt: T0,
  };
  const migrated = ForeverStore.migrateBeatV2({ ...ForeverStore.beatDefaults(), ...old }, old);
  ok('迁移补出 tension', migrated.tension === 0.3);
  ok('迁移把旧 mood 同时写进两条轴（不折半，避免心情腰斩）', migrated.moodFast === 60 && migrated.moodSlow === 60);
  ok('迁移保留 awaiting 语义', migrated.awaiting === T0 - 5 * MIN);
  ok('迁移记下「他最后说话」的时刻', migrated.lastPartnerAt === T0 - 30 * MIN);
  // 再跑一次应该原样返回（幂等）
  const again = ForeverStore.migrateBeatV2(migrated, migrated);
  ok('迁移幂等：第二次不再动它', again === migrated);
}

section('12 · 结算稳定性');

{
  // 反复结算不应该改变结果（纯函数性）
  let s = fresh();
  s = pulse({ ...s, lastPartnerAt: T0 }, settings, 'praise', T0);
  const a = settleSources(s, settings, T0 + 5 * MIN);
  const b = settleSources(a, settings, T0 + 5 * MIN);
  ok('同一时刻重复结算，心率不变', Math.abs(currentHr(a, settings, T0 + 5 * MIN) - currentHr(b, settings, T0 + 5 * MIN)) < 0.01);
  ok('结算后时间戳推进到当时', a.tensionAt === T0 + 5 * MIN && a.spikeAt === T0 + 5 * MIN);
}

{
  // 极端输入不炸
  const weird = { ...fresh(), tension: 5, spike: -10, rebound: -3, moodFast: 500, moodSlow: -500 };
  const snap = heartSnapshot(weird, settings, T0);
  ok('脏数据不产生 NaN', Number.isFinite(snap.hr) && Number.isFinite(snap.valence));
  ok('心率仍被夹在 50~150', snap.hr >= 50 && snap.hr <= 150, `实际 ${snap.hr}`);
  ok('valence 仍被夹在 -100~100', snap.valence >= -100 && snap.valence <= 100, `实际 ${snap.valence}`);
}

{
  ok('张力不会超过 1', tensionNow({ ...fresh(), tension: 3, tensionAt: T0 }, T0) === 1);
  ok('反弹不会变成负数', reboundNow({ ...fresh(), rebound: 10, reboundAt: T0 }, T0 + 120 * MIN) === 0);
}

section('13 · 入睡全本地（2026-11-13）：骰子、缺口、晚安');

{
  // ── 掷骰：不到困倦线连骰子都不掷 ──
  const drowsySettings = { ...settings, beatEnabled: true, beatDrowsyBelow: 20 };
  const full = rollDrowsySleep({ ...fresh(), energy: 60, updatedAt: T0 }, drowsySettings, T0);
  ok('精神 60 → 不掷（not-drowsy）', full.sleep === false && full.reason === 'not-drowsy', full.reason);

  // 骰子恒中 / 恒不中，验证分档概率真的被用到
  const hit = rollDrowsySleep(
    { ...fresh(), energy: 15, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 300 * MIN, drowsyRolls: 0 },
    drowsySettings,
    T0,
    { rnd: () => 0 },
  );
  ok('精神 15 + 骰子必中 → 睡', hit.sleep === true, hit.reason);
  ok('睡多久按缺口算（15 → 8.5h）', Math.abs(hit.hours - 8.5) < 0.01, `实际 ${hit.hours}`);

  const miss = rollDrowsySleep(
    { ...fresh(), energy: 15, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 300 * MIN, drowsyRolls: 0 },
    drowsySettings,
    T0,
    { rnd: () => 0.99 },
  );
  ok('精神 15 + 骰子没中 → 接着醒着', miss.sleep === false && miss.reason === 'roll-miss', miss.reason);

  // ── 主人在场：不倒（这是最重要的一道）──
  const present = rollDrowsySleep(
    { ...fresh(), energy: 15, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 5 * MIN },
    drowsySettings,
    T0,
    { rnd: () => 0 },
  );
  ok('主人在 5 分钟前出现 → 不睡（即使骰子必中）', present.sleep === false && present.reason === 'owner-present', present.reason);

  // 但精神见底时例外：那不是选择，是撑不住
  const dead = rollDrowsySleep(
    { ...fresh(), energy: 0.2, updatedAt: T0, lastDshAt: T0 - 5 * MIN, lastPartnerAt: T0 - 5 * MIN },
    drowsySettings,
    T0,
    { rnd: () => 0.99 },
  );
  ok('精神 < 1 时主人在场也倒（exhausted）', dead.sleep === true && dead.reason === 'exhausted', dead.reason);

  // ── 兜底：连掷 5 次没中，第 6 次不问概率 ──
  const stubborn = rollDrowsySleep(
    { ...fresh(), energy: 15, updatedAt: T0, lastDshAt: 0, lastPartnerAt: T0 - 300 * MIN, drowsyRolls: 5 },
    drowsySettings,
    T0,
    { rnd: () => 0.99 },
  );
  ok('已连掷 5 次 → 第 6 次必倒（stubborn）', stubborn.sleep === true && stubborn.reason === 'stubborn', stubborn.reason);

  // ── 睡着 / 关着：不掷 ──
  ok('睡着时不掷', rollDrowsySleep({ ...fresh(), phase: 'asleep' }, drowsySettings, T0).reason === 'asleep');
  ok('心跳关着不掷', rollDrowsySleep({ ...fresh(), energy: 3 }, { ...drowsySettings, beatEnabled: false }, T0).reason === 'disabled');
}

{
  // ── 睡眠时长：按缺口，夹在 6~10 小时 ──
  ok('精神 0 → 10h（上限）', sleepHoursFor(0, settings) === 10);
  ok('精神 50 → 6h 起（下限）', sleepHoursFor(50, settings) === 6);
  ok('精神 30 → 7h', Math.abs(sleepHoursFor(30, settings) - 7) < 0.01, `实际 ${sleepHoursFor(30, settings)}`);
  ok('脏数据不炸', Number.isFinite(sleepHoursFor(NaN, settings)));
}

{
  // ── 晚安排期：10~15 分钟，落盘的那个时刻才作数 ──
  const p0 = planGoodnightSleep({ now: T0, rnd: () => 0 });
  ok('最小延迟 10 分钟', p0.delayMin === 10 && p0.at === T0 + 10 * MIN);
  const p1 = planGoodnightSleep({ now: T0, rnd: () => 1 });
  ok('最大延迟 15 分钟', p1.delayMin === 15, `实际 ${p1.delayMin}`);

  ok('没排期 → 不到点', pendingSleepDue({ pendingSleepAt: 0 }, T0) === false);
  ok('排了但没到 → 不到点', pendingSleepDue({ pendingSleepAt: T0 + 5 * MIN }, T0) === false);
  ok('到点 → 该睡', pendingSleepDue({ pendingSleepAt: T0 + 5 * MIN }, T0 + 5 * MIN) === true);
  ok('过点了（重启后才看表）→ 仍然算到点', pendingSleepDue({ pendingSleepAt: T0 }, T0 + 3 * 3600 * 1000) === true);
}

{
  // ── 晚安识别：宁可漏，不可误 ──
  const yes = ['晚安', '晚安啦～', '我先睡了', '睡去了', '那我去睡觉了', '好困，先躺下了', '晚安，明天见'];
  for (const t of yes) ok(`认作晚安：${t}`, isGoodnight(t) === true);

  const no = [
    '晚安是什么意思',
    '你还不睡吗？',
    '我还不睡了',
    '你睡了吗',
    '今天天气不错',
    '我睡不着',
    '要不要一起睡',
    '晚安个鬼',
  ];
  for (const t of no) ok(`不认作晚安：${t}`, isGoodnight(t) === false);

  // ── 2026-11-14：isGoodnight 只判单句「是不是告别」，不再判整段 ──
  //
  // 早先它还要判断「最后一句是不是告别」「前一句是不是告别 + 这句是寒暄」——
  // 那套搬到了 `scanGoodnight`（整轮扫），而且现在连「告别之后有没有正事」
  // 都不判了（靠续期兜）。这里只验它自己的职责。
  ok('单句告别认得出', isGoodnight('先睡了') === true);
  ok('单句问候不认', isGoodnight('今天好累啊') === false);
  ok('告别 + 寒暄（同一句里）也认', isGoodnight('晚安，你也早点睡') === true);
  // 整段传进来时它只看自己能不能命中一句 —— 由 scanGoodnight 负责切分。
  ok('整段里带告别也能认（切分是 scanGoodnight 的事）', isGoodnight('晚安。我还想再看会儿代码') === true);
  ok('空串不炸', isGoodnight('') === false && isGoodnight(null) === false);
}

{
  // ── 幂等：已经睡着时不该再睡一遍（真库上出过一次，4.6 秒两条）──
  const asleepState = settleWake(
    { ...fresh(), phase: 'asleep', sleepAt: T0, sleepAtEnergy: 40, energy: 40 },
    settings,
    T0 + 60 * MIN,
  ).next;
  ok('醒来清掉 drowsyRolls', asleepState.drowsyRolls === 0);
  ok('醒来清掉 pendingSleepAt', asleepState.pendingSleepAt === 0);
  ok('醒来清掉 pendingSleepHours', asleepState.pendingSleepHours === 0);
}

section('14 · 回话只结算一次（2026-11-26：回复不再被二次脉冲冲正）');

{
  // 等 4 小时回一句普通的话：应该是「又气又松」，不是「终于回我了，好开心」。
  const awaited = { ...fresh(), tension: 0.7, tensionAt: T0, awaitingReplySince: T0, awaiting: T0 };
  const at = T0 + 4 * 3600 * 1000;
  const next = settleReply(awaited, settings, { waitedMs: 4 * 3600 * 1000 }, at);
  ok('lastPulse 是 replyAfterLong', next.lastPulse === 'replyAfterLong', String(next.lastPulse));
  ok('快轴不涨反跌', Number(next.moodFast) < 0, `moodFast ${Number(next.moodFast).toFixed(2)}`);
  ok('张力被泄掉（不再悬着）', Number(next.tension) < 0.3, `tension ${Number(next.tension).toFixed(2)}`);

  // 旧写法：同一个场景再补一记 pulse('replyLate') —— 这正是被修掉的那个 bug。
  const wrong = pulse(next, settings, 'replyLate', at);
  ok(
    '旧的双重脉冲会把心情冲正（说明这条测试真的钉住了 bug）',
    Number(wrong.moodFast) > 0 && wrong.lastPulse === 'replyLate',
    `moodFast ${Number(wrong.moodFast).toFixed(2)} / ${wrong.lastPulse}`,
  );
}

{
  // 等 13 小时：心冷那一档，快轴应该是明显的负。
  const awaited = { ...fresh(), tension: 0.7, tensionAt: T0, awaitingReplySince: T0 };
  const at = T0 + 13 * 3600 * 1000;
  const next = settleReply(awaited, settings, { waitedMs: 13 * 3600 * 1000 }, at);
  ok('13 小时 → ignored', next.lastPulse === 'ignored', String(next.lastPulse));
  ok('快轴扣到 −15 档', Number(next.moodFast) <= -14, `moodFast ${Number(next.moodFast).toFixed(2)}`);
  ok('张力压到 0.2 以下', Number(next.tension) <= 0.2, `tension ${Number(next.tension).toFixed(2)}`);
}

{
  // 自带情绪的回话：等待那一下 + 消息本身那一下，两笔都要在。
  const awaited = { ...fresh(), tension: 0.6, tensionAt: T0, awaitingReplySince: T0 };
  const at = T0 + 30 * 60 * 1000;
  const plain = settleReply(awaited, settings, { waitedMs: 30 * 60 * 1000 }, at);
  const sweet = settleReply(awaited, settings, { waitedMs: 30 * 60 * 1000, event: 'love' }, at);
  ok('普通回复 → replyLate', plain.lastPulse === 'replyLate', String(plain.lastPulse));
  ok('甜话回复 → love', sweet.lastPulse === 'love', String(sweet.lastPulse));
  ok('甜话比普通回复更暖', Number(sweet.moodFast) > Number(plain.moodFast), `${Number(plain.moodFast).toFixed(1)} → ${Number(sweet.moodFast).toFixed(1)}`);

  const pic = settleReply(awaited, settings, { waitedMs: 30 * 60 * 1000, hasImage: true }, at);
  ok('带图回复 → media', pic.lastPulse === 'media', String(pic.lastPulse));

  // 刚回完就回（不到 3 分钟）不该被当成「冷落」
  const fast = settleReply({ ...fresh(), tension: 0.5, tensionAt: T0 }, settings, { waitedMs: 60 * 1000 }, T0 + 60 * 1000);
  ok('一分钟内回 → replyFast', fast.lastPulse === 'replyFast', String(fast.lastPulse));
  ok('而且心情是正的', Number(fast.moodFast) > 0, `moodFast ${Number(fast.moodFast).toFixed(2)}`);
}

{
  // 历史时间戳必须被尊重：结算落在 t0，而不是「现在」。
  const old = fresh(T0 - 6 * 3600 * 1000);
  const hist = { ...old, moodFast: 0, moodFastAt: T0 - 6 * 3600 * 1000, awaitingReplySince: T0 - 6 * 3600 * 1000 };
  const s2 = settleSources(hist, settings, T0);
  ok('settleSources 三参：时间戳推进到给定时刻', s2.moodFastAt === T0, String(s2.moodFastAt));

  // 旧的两参写法也得对 —— 历史上 4 处调用点全是 (state, now)。
  const s3 = settleSources(hist, T0);
  ok('settleSources 两参兼容：同样落在给定时刻', s3.moodFastAt === T0, String(s3.moodFastAt));

  const bumped = bumpMoodOnly(hist, settings, 'sleepGood', T0);
  ok('bumpMoodOnly 用传入时刻结算', bumped.moodFastAt === T0, String(bumped.moodFastAt));

  const settled = settleAwaiting(hist, settings, 4 * 3600 * 1000, T0);
  ok('settleAwaiting 用传入时刻结算', settled.moodFastAt === T0, String(settled.moodFastAt));
}

{
  // 12 小时超时那一档：先落「心冷」，再清等待标记（以前只清标记、心情不动）。
  const stale = { ...fresh(), tension: 0.8, tensionAt: T0, awaitingReplySince: T0, energy: 60, updatedAt: T0 };
  const now = T0 + 12.5 * 3600 * 1000;
  let s = settleAwaiting(stale, settings, now - stale.awaitingReplySince, now);
  s = { ...s, silentRounds: (Number(s.silentRounds) || 0) + 1, awaitingReplySince: 0, updatedAt: now };
  ok('超 12 小时清的是等待标记', s.awaitingReplySince === 0);
  ok('而且心情真的掉下来了', Number(s.moodFast) <= -14, `moodFast ${Number(s.moodFast).toFixed(2)}`);
  ok('silentRounds 也加了', s.silentRounds === 1, String(s.silentRounds));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
