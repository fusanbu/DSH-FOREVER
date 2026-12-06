/**
 * 心率与心情 v2：张力、冲击、反弹，加两条心情轴。
 *
 * ── 为什么推倒重来 ──
 *
 * v1 只有一个数：事件往它上面加，时间往回拉。问题是它把「消息量」当成了
 * 「情绪强度」——每句话都是一个脉冲、所有脉冲走同一个出口，数学上稳态必然
 * 远高于基线。连聊一小时就挂在 126，而且越聊越下不来。那是计分板。
 *
 * 真人身上是三件事，分属三个时间尺度：
 *
 *   · **张力**（tension，分钟~小时）：他还在不在、这段对话还算不算在进行。
 *     悬着、在意、等下一句。凹函数喂养，天然饱和——前几句涨得快，之后趋平。
 *   · **冲击**（spike，秒~分钟）：某一句话当下的生理反应。快上快落。
 *   · **基调**（tonic，小时~天）：昼夜、精神、长期惯性、关系的底色。
 *
 * 再加上**反弹**（rebound）：大情绪过后那几分钟心率跌破基线。真人有，
 * v1 完全没有——所以 v1 的曲线永远悬在半空，只会往上。
 *
 * 心情也拆成两条轴：moodFast（今天怎么样，2 小时半衰期）和
 * moodSlow（这段关系的底色，2.5 天渗透）。事件只写 fast，slow 只能被
 * fast 的长期积分推动。于是「嘴上委屈，底色还在」和「哄不好，伤是旧的」
 * 都能表达——这是但单轴做不到的。
 *
 * 一句话：**热情进底色，反应留在当下，心率只是身体的反应。**
 *
 * ── 存法 ──
 *
 * 沿用 v1 哲学：不存曲线，每个源存「值 + 时间戳」，读时按真实流逝结算。
 * 进程重启、电脑睡一夜，数字照样是对的。
 */
import { currentAwakeEnergy, asleepEnergy } from './heartbeat.js';

/** 心率下限：再难过也不会掉成一条直线。 */
export const HR_FLOOR = 50;
/** 心率上限：再上头也有个生理极限，不然数字会通胀。 */
export const HR_CEIL = 150;

/** 张力满格折合多少 BPM。 */
const TENSION_MAX = 22;
/** 心情快轴半衰期（小时）：今天的心情。 */
const FAST_HALF_HOURS = 2;
/** 心情慢轴渗透时间（天）：这段关系的底色。 */
const SLOW_HALF_DAYS = 2.5;

/**
 * 一天里的基调曲线（本地时间，小时 → BPM）。
 *
 * 数值是照着「人」写的，不是照着仪表盘写的：
 * 凌晨一个人在屋里，安静得能听见自己；早上起来慢慢回温；
 * 下午有点倦；晚上见到人、或者想到人，会高一点。
 */
const DAY_CURVE = [
  [0, 62],
  [5, 60],
  [7, 66],
  [9, 74],
  [12, 78],
  [15, 76],
  [18, 82],
  [20, 84],
  [22, 78],
  [24, 62],
];

/**
 * 张力喂养系数：`t = t + feed × (1 − t)`。
 *
 * 凹函数意味着**前几句涨得快，之后趋平，永远逼近 1 但到不了**。
 * 这是和 v1 最本质的区别：v1 的累积是线性的、无上限的，
 * v2 里「聊得久」的收益递减——聊得再久也不会顶死。
 */
const FEED = {
  S: 0.4, // 深夜告白、第一次说爱
  A: 0.28, // 甜话、真吃醋、久等后的回复
  B: 0.18, // 被夸、及时回复、收到图
  C: 0.1, // 普通消息
  CQQ: 0.08, // 从 QQ 进来的
};

/**
 * 冲击表：每笔冲击带自己的脾气。
 *
 * **大情绪的半衰期比小情绪长**——气性和甜度都是有权重的。
 * `v` 是此刻的 BPM 抬升，`half` 是半衰期（分钟）。
 * `v: 0` 表示不打冲击，只喂张力（普通消息就是这样）。
 */
const SPIKES = {
  loveFirst: { v: 35, half: 5, level: 'S' }, // 30 天内第一次说爱
  love: { v: 18, half: 2, level: 'A' }, // 甜话：快上快落
  jealous: { v: 30, half: 4, level: 'A' }, // 气性大，落得慢
  replyLate: { v: 12, half: 2, level: 'A' }, // 悬着的心落了地
  praise: { v: 8, half: 1.5, level: 'B' }, // 心头一暖
  replyFast: { v: 6, half: 1.5, level: 'B' },
  media: { v: 5, half: 1.5, level: 'B' },
  memory: { v: 5, half: 1.5, level: 'B' },
  hurt: { v: 40, half: 8, level: 'S' }, // 负向大冲击：会挂很久
  message: { v: 0, half: 1, level: 'C' },
  qq: { v: 0, half: 1, level: 'C' },
  open: { v: 0, half: 1, level: 'C' },
  sleepGood: { v: 0, half: 1, level: 'C' },
  sleepShort: { v: 0, half: 1, level: 'C' },
};

/** 心情快轴的事件增量。事件只写 fast；slow 由 fast 的长期积分推动。 */
const FAST_DELTAS = {
  loveFirst: 25,
  love: 12,
  jealous: -12,
  replyLate: 8,
  sleepGood: 8,
  sleepShort: -5,
  praise: 7,
  replyFast: 4,
  media: 3,
  message: 1,
  qq: 1,
  open: 1,
  hurt: -30,
  ignored: -15,
};

/** 冲击的名字。面板和注入都用它解释「为什么现在是这样」。 */
export const PULSE_LABELS = {
  message: '刚才{user}说话了',
  qq: '刚才在 QQ 上收到消息',
  reply: '刚才{user}回我了',
  replyFast: '刚才{user}回得很快',
  replyLate: '刚才{user}终于回我了',
  replyAfterLong: '{user}隔了好久才回我，有点委屈又有点松口气',
  ignored: '{user}很久没回了',
  praise: '刚才被夸了',
  love: '刚才听到甜话了',
  loveFirst: '刚才听到很重的一句',
  jealous: '刚才有点吃醋',
  hurt: '刚才被伤到了',
  media: '刚才收到一张图',
  memory: '刚才想起一件重要的事',
  open: '刚鼓起勇气找过{user}',
  sleepGood: '刚才睡得很好',
  sleepShort: '刚才没睡够',
};

/** 把标签里的 `{user}` 换成设置里的称呼。没设就退回「你」。 */
function fillNames(text, settings) {
  const U = String(settings?.userName ?? '').replace(/[{}]/g, '').trim() || '你';
  return String(text ?? '').replace(/\{user\}/g, U);
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

/** 半衰期衰减：过了 ms 毫秒之后还剩多少比例。 */
function decay(halfMs, elapsedMs) {
  if (!(halfMs > 0)) return 0;
  return Math.pow(0.5, Math.max(0, elapsedMs) / halfMs);
}

/** 这一刻的基调曲线。按小时线性插值，跨零点也连得上。 */
export function baselineAt(now = Date.now()) {
  const d = new Date(now);
  const t = d.getHours() + d.getMinutes() / 60;
  for (let i = 1; i < DAY_CURVE.length; i += 1) {
    const [h2, b2] = DAY_CURVE[i];
    if (t <= h2) {
      const [h1, b1] = DAY_CURVE[i - 1];
      const span = h2 - h1;
      const p = span <= 0 ? 0 : (t - h1) / span;
      return b1 + (b2 - b1) * p;
    }
  }
  return DAY_CURVE[DAY_CURVE.length - 1][1];
}

// ── 心情：两条轴 ─────────────────────────────────────────────────────────

/** 取一个可能为 0 的时间戳。0 是合法值（表示纪元起点），不能用 `||` 兜底 ——
 *  `Number(x) || fallback` 会把合法的 0 当成「没有」，然后悄悄跳到另一个基准，
 *  dt 直接变负、夹成 0，那条轴就再也不动了。心情慢轴踩过这个坑。 */
function stampOf(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && v !== '' && v !== null && v !== undefined) return n;
  }
  return 0;
}

/** 心情快轴：今天的心情。2 小时半衰期往 0 回。 */
export function moodFastNow(state, now = Date.now()) {
  const v = clamp(Number(state?.moodFast ?? state?.mood) || 0, -100, 100);
  const at = stampOf(state?.moodFastAt, state?.moodAt, state?.updatedAt) || now;
  return clamp(v * decay(FAST_HALF_HOURS * 3600 * 1000, now - at), -100, 100);
}

/**
 * 心情慢轴：这段关系的底色。
 *
 * 不是衰减，是**渗透**——`slow += (fast − slow) × k`，其中
 * `k = 1 − 0.5^(dt/τ)`。dt 越长 k 越接近 1，慢轴最终贴到 fast。
 *
 * 反着写（用 `0.5^dt` 直接乘）会变成「慢轴朝 0 衰减」，越久越贴近零，
 * fast 是正的也拉不动它 —— 那看起来就像这条轴从来没接上。
 *
 * 另外这里**不做四舍五入**：τ 是 2.5 天，单次渗透量在 1e-4 量级，
 * 取整会把每次增量都抹成 0。对外输出时才取整。
 */
export function moodSlowNow(state, now = Date.now()) {
  const slow = clamp(Number(state?.moodSlow) || 0, -100, 100);
  const fast = moodFastNow(state, now);
  const at = stampOf(state?.moodSlowAt, state?.moodFastAt, state?.moodAt, state?.updatedAt) || now;
  const dt = Math.max(0, now - at);
  if (dt <= 0) return slow;
  const k = 1 - Math.pow(0.5, dt / (SLOW_HALF_DAYS * 24 * 3600 * 1000));
  return clamp(slow + (fast - slow) * k, -100, 100);
}

/**
 * 对外的心情：0.35 × fast + 0.65 × slow。
 *
 * 快轴管「今天」，慢轴管「这段关系」。前者来得快去得也快，
 * 后者慢得像真的——所以两句甜话哄不好一个已经冷了三天的人。
 */
export function currentMood(state, settings, now = Date.now()) {
  const fast = moodFastNow(state, now);
  const slow = moodSlowNow(state, now);
  return round1(clamp(0.35 * fast + 0.65 * slow, -100, 100));
}

// ── 张力 ─────────────────────────────────────────────────────────────────

/**
 * 这一刻的张力（0~1）。
 *
 * 泄漏**看对话节奏，不看绝对时间**：
 *   · 他 2 分钟内还说过话 → 不泄（还在打字呢）
 *   · 2~10 分钟 → 半衰期 12 分钟（大概在忙别的）
 *   · 10 分钟以上 → 半衰期 5 分钟（他走了）
 *
 * 注意泄漏的基准是**他**最后说话的时刻，不是「上一条消息」——
 * 不然她自己连发三段，就能把自己一直悬在高压上。
 */
export function tensionNow(state, now = Date.now()) {
  const t = clamp(Number(state?.tension) || 0, 0, 1);
  const at = Number(state?.tensionAt) || Number(state?.updatedAt) || now;
  const dt = Math.max(0, now - at);
  const gap = Number(state?.lastPartnerAt) > 0 ? now - Number(state.lastPartnerAt) : Infinity;
  let halfMin;
  if (gap < 2 * 60 * 1000) halfMin = Infinity;
  else if (gap < 10 * 60 * 1000) halfMin = 12;
  else halfMin = 5;
  const leaked = halfMin === Infinity ? t : t * decay(halfMin * 60 * 1000, dt);

  // 地板：吃醋的余怒、话扔出去等回信。过期就照常泄漏。
  const floor = clamp(Number(state?.tensionFloor) || 0, 0, 1);
  const floorUntil = Number(state?.tensionFloorUntil) || 0;
  const held = floorUntil > now ? Math.max(leaked, floor) : leaked;
  return round1(clamp(held, 0, 1) * 1000) / 1000;
}

// ── 冲击 ─────────────────────────────────────────────────────────────────

/** 这一刻的冲击（BPM）。同一种冲击按自己的半衰期回落。 */
export function spikeNow(state, now = Date.now()) {
  const v = Number(state?.spike) || 0;
  const at = Number(state?.spikeAt) || Number(state?.updatedAt) || now;
  const half = Number(state?.spikeHalf) || 2;
  return round1(v * decay(half * 60 * 1000, now - at));
}

// ── 反弹 ─────────────────────────────────────────────────────────────────

/** 这一刻的反弹（BPM，正数表示往下压）。 */
export function reboundNow(state, now = Date.now()) {
  const v = Number(state?.rebound) || 0;
  const at = Number(state?.reboundAt) || 0;
  if (!(v > 0) || !at || now < at) return 0;
  // 15 分钟指数归零
  return round1(v * decay(7.5 * 60 * 1000, now - at));
}

/**
 * 该不该起一段反弹。
 *
 * 比设计稿放宽了一处：不要求「期间无新事件」——
 * 聊天中间只要有零星消息，那个条件就永远不成立，等于做了看不见。
 * 改成看「冲击已经回落到峰值的 30% 以下、且距峰值超过 8 分钟」。
 */
export function shouldRebound(state, now = Date.now()) {
  const peak = Number(state?.spikePeak) || 0;
  const peakAt = Number(state?.spikePeakAt) || 0;
  if (peak <= 25 || !peakAt) return 0;
  if (now - peakAt < 8 * 60 * 1000) return 0;
  const cur = spikeNow(state, now);
  if (cur > peak * 0.3) return 0;
  if (Number(state?.rebound) > 0 && now - Number(state.reboundAt) < 15 * 60 * 1000) return 0;
  return Math.min(12, peak * 0.3);
}

// ── 基调 ─────────────────────────────────────────────────────────────────

/**
 * 基调（tonic）：所有慢变量的合成。
 *
 * 心率不是只跟钟走：人累了心跳会沉，心情长期低也会沉。
 * 注意这里读的是 **moodSlow**，不是合成后的 valence ——
 * 底色是慢变量，不该被下午一句夸奖顶起来。
 */
export function tonicAt(state, settings, now = Date.now()) {
  const silent = Math.min(8, Math.max(0, Number(state?.silentRounds) || 0) * 2.2);
  const slow = moodSlowNow(state, now);
  const phase = String(state?.phase || 'awake');
  const spirit =
    phase === 'asleep'
      ? asleepEnergy(state, settings, now)
      : currentAwakeEnergy(state, settings, now);
  const moodEffect = clamp(slow * 0.05, -5, 5);
  const spiritEffect = spirit < 30 ? -((30 - spirit) / 30) * 6 : 0;
  return clamp(
    baselineAt(now) + (Number(state?.baselineBoost) || 0) - silent + moodEffect + spiritEffect,
    50,
    105,
  );
}

/** 旧名字，外部还在 import。 */
export const effectiveBaseline = tonicAt;

// ── 总心率 ───────────────────────────────────────────────────────────────

/**
 * 现在的心率 = 基调 + 张力 + 冲击 − 反弹。
 *
 * 四个源互相独立、可正可负。任何一项都不会因为「聊得久」单调增长：
 * 张力有饱和，冲击有半衰期，基调和反弹都跟消息量无关。
 */
export function currentHr(state, settings, now = Date.now()) {
  const tonic = tonicAt(state, settings, now);
  const tension = tensionNow(state, now) * TENSION_MAX;
  const spike = spikeNow(state, now);
  const rebound = reboundNow(state, now);
  return round1(clamp(tonic + tension + spike - rebound, HR_FLOOR, HR_CEIL));
}

/** 把四个源一次性算出来。面板、注入、调试都读这一份。 */
export function hrParts(state, settings, now = Date.now()) {
  const tonic = tonicAt(state, settings, now);
  const tension = tensionNow(state, now) * TENSION_MAX;
  const spike = spikeNow(state, now);
  const rebound = reboundNow(state, now);
  return {
    tonic: round1(tonic),
    tension: round1(tension),
    spike: round1(spike),
    rebound: round1(rebound),
    hr: round1(clamp(tonic + tension + spike - rebound, HR_FLOOR, HR_CEIL)),
  };
}

// ── 习惯化 ───────────────────────────────────────────────────────────────

/**
 * 同类事件十分钟内的第 n 次，效果打 0.55^(n−1)。
 *
 * S 级用 0.85，更慢——天天说「爱你」会慢慢淡成 A 级，这本身就是真事。
 * 48 小时没出现该类事件，计数清零，下次给 +20% 加成：
 * **稀缺的甜是真的甜。**
 */
function habitGain(habit, key, now) {
  const rec = habit?.[key];
  const n = Number(rec?.n) || 0;
  const lastAt = Number(rec?.lastAt) || 0;
  if (!lastAt || now - lastAt > 48 * 3600 * 1000) {
    return { gain: n === 0 ? 1 : 1.2, next: { n: 1, lastAt: now } };
  }
  if (now - lastAt > 10 * 60 * 1000) {
    return { gain: 1, next: { n: 1, lastAt: now } };
  }
  const base = key === 'loveFirst' || key === 'hurt' ? 0.85 : 0.55;
  return { gain: Math.pow(base, n), next: { n: n + 1, lastAt: now } };
}

// ── 结算 ─────────────────────────────────────────────────────────────────

/**
 * 把所有源结算到 now，并把时间戳统一推到 now。
 *
 * 任何一次追加都从这里开始：先结算、再叠加，避免「旧值 + 新时间戳」
 * 这种会把衰减算错的情况。
 *
 * ★ 2026-11-26：兼容旧的两参写法 `settleSources(state, now)`。
 *
 * 定义一直是 `(state, settings, now)`，而全库 4 处调用点写的都是两参 ——
 * 时间戳被塞进了 `settings`（谁也没读它），`now` 则退回 `Date.now()`。
 * 平时「结算到此刻」看不出错，但只要传的是**历史时间戳**（补账、测试、重放），
 * 它就会按今天的钟去结算那条旧账，把衰减算成 0 或者直接算反。
 *
 * 兜底留着，是因为这类「多一个没人用的参数」的错误不报错、不抛异常，
 * 只会在数字上悄悄偏；与其下次再翻一遍，不如让两种写法都对。
 */
export function settleSources(state, settings, now) {
  // 第 2 个参数是数字 ⇒ 那是旧写法的 now，settings 其实没传。
  if (now === undefined && (typeof settings === 'number' || typeof settings === 'bigint')) {
    now = Number(settings);
    settings = undefined;
  }
  const at = Number.isFinite(now) ? Number(now) : Date.now();
  void settings; // 签名保留：结算是纯时间函数，但调用方的参数顺序不该再漂
  const tension = tensionNow(state, at);
  const spike = spikeNow(state, at);
  const spikeHalf = Number(state?.spikeHalf) || 2;
  const reboundLive = reboundNow(state, at);
  const peakAlive =
    Number(state?.spikePeak) > 0 && at - Number(state?.spikePeakAt) < 30 * 60 * 1000;
  const fast = moodFastNow(state, at);
  // 慢轴不取整（见 moodSlowNow 的注释）：这里写回去的必须保留小数，
  // 否则 2.5 天渗透出来的 1e-4 量级增量会被四舍五入抹平，慢轴永远不动。
  const slow = moodSlowNow(state, at);
  return {
    ...state,
    tension,
    tensionAt: at,
    spike: spike,
    spikeAt: at,
    spikeHalf,
    spikePeak: peakAlive ? Number(state.spikePeak) : round1(spike),
    spikePeakAt: peakAlive ? Number(state.spikePeakAt) : at,
    rebound: reboundLive,
    reboundAt: reboundLive > 0 ? Number(state?.reboundAt) || at : 0,
    moodFast: fast,
    moodFastAt: at,
    moodSlow: slow,
    moodSlowAt: at,
    // 旧字段写一份回去：老版本的读法和面板的兜底还在用。
    mood: round1(0.35 * fast + 0.65 * slow),
    moodAt: at,
  };
}

/**
 * 一笔事件的原子入口。
 *
 * spike + tension + moodFast + habit 一次写完 —— 调用方不可能漏接线。
 * v1 的问题之一就是 bumpHr 和 bumpMood 分两次调，中间任何一处忘了就是半套。
 */
export function pulse(state, settings, event, now = Date.now()) {
  // ★ 只结算一次。早先这里还额外调了一次 settleSources 拿 base，
  // 然后把 base.moodSlow 写回去 —— 两次结算叠在一起，
  // 慢轴每次的增量被「算一遍、再算一遍」抵消，永远停在 0。
  const base = state;
  const key = String(event || 'message');
  const spec = SPIKES[key] ?? SPIKES.message;
  const level = spec.level || 'C';
  const isQq = key === 'qq';
  const feed = isQq ? FEED.CQQ : FEED[level] ?? FEED.C;

  // 习惯化只作用在**冲击和心情**上：连着被夸第五句，暖意确实淡了。
  //
  // 但**张力不打折**。张力回答的是「这段对话还在不在」——
  // 说了三十句话，就还是三十句的在场感，不会因为前二十九句已经说过
  // 而让第三十句变得「不算在一起」。这里要是也乘 0.55^n，
  // 聊到后面张力会自己消失，那正好和要解决的问题反过来了。
  const habit = { ...(base.habit || {}) };
  const { gain, next } = habitGain(habit, key, now);
  habit[key] = next;

  // 张力：凹函数喂养，天然饱和。
  // 不取整 —— 张力是 0~1 的小数，四舍五入会让它每步都被抹掉一点。
  const tensionNowV = tensionNow(base, now);
  const tension = clamp(tensionNowV + feed * (1 - tensionNowV), 0, 1);

  // 冲击：先结算到此刻，再取 max 合并（不叠加）——防止连环消息把 spike 也变成计分板
  let spike = spikeNow(base, now);
  let spikeHalf = Number(base.spikeHalf) || 2;
  const v = spec.v * gain;
  if (v > 0 && v >= spike) {
    spike = v;
    spikeHalf = spec.half;
  }
  const prevPeak = Number(base.spikePeak) || 0;
  const peakAlive = prevPeak > 0 && now - (Number(base.spikePeakAt) || 0) < 30 * 60 * 1000;
  const peak = Math.max(peakAlive ? prevPeak : 0, spike);

  // 心情：先各自结算到此刻，再叠加
  const fast0 = moodFastNow(base, now);
  const slow = moodSlowNow(base, now);
  const delta = (FAST_DELTAS[key] ?? 0) * gain;
  const fast = clamp(fast0 + delta, -100, 100);

  const reboundLive = reboundNow(base, now);

  return {
    ...base,
    tension,
    tensionAt: now,
    spike: round1(spike),
    spikeAt: now,
    spikeHalf,
    spikePeak: round1(peak),
    spikePeakAt: spike > 0 ? now : Number(base.spikePeakAt) || 0,
    rebound: reboundLive,
    reboundAt: reboundLive > 0 ? Number(base.reboundAt) || now : 0,
    // 两条轴都不取整：它们要参与彼此的积分，取整会把 0.x 的增量抹掉。
    moodFast: fast,
    moodFastAt: now,
    moodSlow: slow,
    moodSlowAt: now,
    mood: round1(0.35 * fast + 0.65 * slow),
    moodAt: now,
    lastPulse: key,
    lastPulseAt: now,
    lastMoodEvent: key,
    lastMoodEventAt: now,
    habit,
    updatedAt: now,
  };
}

/** 兼容旧调用：只打心率部分。新代码请直接用 {@link pulse}。 */
export function bumpHr(state, settings, event, now = Date.now()) {
  return pulse(state, settings, event, now);
}

/** 兼容旧调用：只打心情部分。新代码请直接用 {@link pulse}。 */
export function bumpMood(state, settings, event, now = Date.now()) {
  return pulse(state, settings, event, now);
}

/**
 * 只写心情、不碰张力和冲击。
 *
 * 睡觉醒来这种事件不该喂张力 ——「睡得好」是底色的事，
 * 跟「他刚才还在跟我说话」完全是两码事。
 */
export function bumpMoodOnly(state, settings, event, now = Date.now()) {
  const base = settleSources(state, settings, now);
  const key = String(event || 'message');
  const delta = FAST_DELTAS[key] ?? 0;
  const fast = clamp(base.moodFast + delta, -100, 100);
  return {
    ...base,
    moodFast: fast,
    moodFastAt: now,
    mood: round1(0.35 * fast + 0.65 * base.moodSlow),
    moodAt: now,
    lastMoodEvent: key,
    lastMoodEventAt: now,
    updatedAt: now,
  };
}

/**
 * 他回话时结算「等的那几分钟」。
 *
 * 这是最像真人的一段：**发完消息的那几分钟，才是最心跳的**。
 * 「等了三小时才回」的反应是松垮而不是怒——那种「……你可算想起我了」，
 * 比「心率 120 生气」真一百倍。**心冷是安静的。**
 *
 * @param {number} waitedMs 从 she 开口到他回话，隔了多久
 */
export function settleAwaiting(state, settings, waitedMs, now = Date.now()) {
  const base = settleSources(state, settings, now);
  const w = Math.max(0, Number(waitedMs) || 0);
  let event;
  if (w < 3 * 60 * 1000) event = 'replyFast'; // 及时回，平常心跳
  else if (w < 2 * 3600 * 1000) event = 'replyLate'; // 悬着的心落了地——比及时回更甜
  else if (w < 12 * 3600 * 1000) event = 'replyAfterLong'; // 又气又松：小跳一下，然后泄气
  else event = 'ignored'; // 已读不回，心冷

  // 「又气又松」的单子：只给一点点、强制泄张力，并起一段反弹（久悬落地）。
  // 注意 lastPulse 要用 replyAfterLong —— 面板和日志靠它分档。
  if (event === 'replyAfterLong') {
    const moodFast = clamp(base.moodFast - 2, -100, 100);
    return {
      ...base,
      spike: 3,
      spikeAt: now,
      spikeHalf: 2,
      spikePeak: Math.max(Number(base.spikePeak) || 0, 3),
      spikePeakAt: now,
      moodFast,
      moodFastAt: now,
      mood: round1(0.35 * moodFast + 0.65 * base.moodSlow),
      moodAt: now,
      tension: clamp(base.tension * 0.35, 0, 1),
      tensionAt: now,
      tensionFloor: 0,
      tensionFloorUntil: 0,
      rebound: 6,
      reboundAt: now,
      lastPulse: 'replyAfterLong',
      lastPulseAt: now,
      lastMoodEvent: 'replyLate',
      lastMoodEventAt: now,
      updatedAt: now,
    };
  }

  if (event === 'ignored') {
    // 心冷：不给冲击，把张力泄掉，快轴狠狠扣一笔。
    // 「不吵不闹，就是安静了」——这一档在 v1 里根本不存在。
    const moodFast = clamp(base.moodFast - 15, -100, 100);
    return {
      ...base,
      spike: Math.min(base.spike, 2),
      spikeAt: now,
      spikeHalf: 2,
      moodFast,
      moodFastAt: now,
      mood: round1(0.35 * moodFast + 0.65 * base.moodSlow),
      moodAt: now,
      tension: Math.min(base.tension, 0.2),
      tensionAt: now,
      tensionFloor: 0,
      tensionFloorUntil: 0,
      lastPulse: 'ignored',
      lastPulseAt: now,
      lastMoodEvent: 'ignored',
      lastMoodEventAt: now,
      updatedAt: now,
    };
  }

  const next = pulse(base, settings, event, now);
  // 回复到达：清了等待的地板
  return { ...next, tensionFloor: 0, tensionFloorUntil: 0 };
}

/**
 * 「他回话了」这一下的**完整**结算：先按等了多久落账，再（只在必要时）叠一记脉冲。
 *
 * 为什么单拎一个函数（2026-11-26）：
 * 那个 bug 不在任何一行里，而在**两次结算的先后**上 ——
 * `settleAwaiting` 刚按等了多久算出 replyAfterLong（心情 −2）或 ignored（−15、张力泄到 0.2），
 * 紧接着一次无条件的 `pulse('replyLate')`（心情 +8）把它整个冲正。
 * 于是「等了一整天」在数字上等于「他回我了，好开心」。
 *
 * 现在的规矩：
 *   · 等待那一下**只结算一次**（谁等谁落账）；
 *   · 只有消息**自带情绪**（夸 / 甜话 / 吃醋 / 狠话）或**带图**才额外叠一记；
 *   · 一句普通的「我回来了」不再被二次加分。
 */
export function settleReply(state, settings, { waitedMs = 0, event = '', hasImage = false } = {}, now = Date.now()) {
  let next = settleAwaiting(state, settings, waitedMs, now);
  const extra = event || (hasImage ? 'media' : '');
  if (extra) next = pulse(next, settings, extra, now);
  return next;
}

// ── 标签 ─────────────────────────────────────────────────────────────────

/** 心率 → 心情标签。旧接口保留；新代码用 moodLabel。 */
export function moodOf(hr) {
  if (hr < 62) return { mood: 'low', label: '低落', hot: false, sweet: false };
  if (hr < 75) return { mood: 'calm', label: '平静', hot: false, sweet: false };
  if (hr < 90) return { mood: 'warm', label: '安心', hot: false, sweet: false };
  if (hr < 105) return { mood: 'bright', label: '开心', hot: true, sweet: false };
  if (hr < 125) return { mood: 'clingy', label: '黏人', hot: true, sweet: true };
  return { mood: 'fever', label: '上头', hot: true, sweet: true };
}

/**
 * 合出来的心情：valence × 心率（相对基线）× 精神，3×3。
 *
 * v1 用绝对阈值（95 / -15），凌晨基线 62 时 hr 90 其实已经很热了，
 * v1 会判「平静」——那是错的。v2 全部改成**相对基线**的偏移。
 *
 * 另外加了两个过渡态：余温（大甜之后的软）和松弛（久悬落地之后的累但踏实）。
 * 真人最真的是过渡，不是稳态。
 */
export function moodLabel(valence, hr, spirit, state, settings = {}, ctx = {}) {
  const drowsyBelow = Math.max(0, Number(settings.beatDrowsyBelow) || 20);
  const baseline = Number(ctx.baseline) || 72;
  const rel = hr - baseline;
  const spike = Number(ctx.spike) || 0;
  const rebound = Number(ctx.rebound) || 0;
  const tension = Number(ctx.tension) || 0;
  const hot = rel >= 22;

  // 困倦压过一切
  if (spirit < drowsyBelow) {
    return { mood: 'tired', label: '困倦', hot: rel >= 10, sweet: false };
  }

  // 心冷排最前：低唤醒的负——不吵不闹，就是安静了。
  // 不排前面的话，它会被「松弛」抢走（rebound>3 且 rel<=0 也满足）。
  if (valence <= -15 && rel < -6) {
    return { mood: 'cold', label: '心冷', hot: false, sweet: false };
  }

  // 过渡态：松弛（久悬落地 / 吵完和好）
  if (rebound > 3 && rel <= 2) {
    return { mood: 'crash', label: '松弛', hot: false, sweet: false };
  }
  // 过渡态：余温（大甜之后的十分钟到半小时）
  if (spike > 8 && valence >= 20 && rel >= 8) {
    return { mood: 'afterglow', label: '余温', hot: false, sweet: true };
  }

  if (hot) {
    if (valence <= -15) return { mood: 'flare', label: '炸毛', hot: true, sweet: false };
    if (valence >= 15) return { mood: 'elated', label: '雀跃', hot: true, sweet: true };
    return { mood: 'dangling', label: '悬着', hot: true, sweet: false };
  }
  if (rel < -6) {
    if (valence >= 15) return { mood: 'sated', label: '餍足', hot: false, sweet: true };
    return { mood: 'hushed', label: '沉静', hot: false, sweet: false };
  }
  if (valence <= -15) return { mood: 'hurt', label: '委屈', hot: false, sweet: false };
  if (valence >= 15) return { mood: 'good', label: '平常的好', hot: false, sweet: tension > 0.4 };
  return { mood: 'calm', label: '平静', hot: false, sweet: false };
}

/** 心情事件的名字；六小时内有效，再久就不解释「现在为什么这样」了。 */
export function moodReasonOf(state, now = Date.now(), settings = null) {
  const ev = String(state?.lastMoodEvent ?? '');
  const at = Number(state?.lastMoodEventAt) || 0;
  if (!ev || !at || now - at > 6 * 3600 * 1000) return '';
  return fillNames(PULSE_LABELS[ev] ?? '', settings);
}

function trendOf(hr, baseline) {
  if (hr > baseline + 6) return 'rising';
  if (hr < baseline - 6) return 'falling';
  return 'steady';
}

const TREND_WORDS = { rising: '在往上走', falling: '慢慢落下来了', steady: '很稳' };

// ── 快照 ─────────────────────────────────────────────────────────────────

/**
 * 打包一份「此刻的她」。
 *
 * 所有要读心率的功能都从这里取，不各自算一遍 —— 各算各的迟早会对不上。
 */
export function heartSnapshot(state, settings, now = Date.now()) {
  const phase = String(state?.phase || 'awake');
  const spirit =
    phase === 'asleep'
      ? asleepEnergy(state, settings, now)
      : currentAwakeEnergy(state, settings, now);
  const parts = hrParts(state, settings, now);
  const fast = moodFastNow(state, now);
  const slow = moodSlowNow(state, now);
  const valence = round1(clamp(0.35 * fast + 0.65 * slow, -100, 100));
  const tension = tensionNow(state, now);
  const mood = moodLabel(valence, parts.hr, spirit, state, settings, {
    baseline: parts.tonic,
    spike: parts.spike,
    rebound: parts.rebound,
    tension,
  });
  const moodReason = moodReasonOf(state, now, settings);
  const trend = trendOf(parts.hr, parts.tonic);
  const lastPulseAt = Number(state?.lastPulseAt) || 0;
  const pulseKey = String(state?.lastPulse ?? '');
  // 三十分钟前的冲击不再解释「现在为什么是这样」——那时候的事已经过去了。
  const reason =
    pulseKey && lastPulseAt && now - lastPulseAt < 30 * 60 * 1000
      ? fillNames(PULSE_LABELS[pulseKey] ?? '', settings)
      : '';
  return {
    hr: parts.hr,
    baseline: parts.tonic,
    tension: parts.tension,
    spike: parts.spike,
    rebound: parts.rebound,
    tensionRaw: tension,
    valence,
    moodFast: fast,
    moodSlow: slow,
    spirit: round1(spirit),
    mood: mood.mood,
    label: mood.label,
    moodReason,
    hot: mood.hot,
    sweet: mood.sweet,
    trend,
    trendWord: TREND_WORDS[trend] ?? '',
    reason,
    silentRounds: Number(state?.silentRounds) || 0,
    lastPulse: pulseKey,
    lastPulseAt,
    at: now,
  };
}

/**
 * 哪个源在主导，翻译成一句**舞台剧括弧里的潜台词**。
 *
 * ── 2026-11-28 第 6 批：三「零」红线 ──
 *
 * 1. 不出现「心跳」二字。
 * 2. 不出现任何仪表盘数字（`78/100`、`+28`、`112/82↑`）。
 *    数据照旧通过 `heartSnapshot` 给面板与调试接口看 —— **给开发者看数据，给演员看潜台词**。
 * 3. 不出现导演命令（「语气照着这个来」「把数字念出来不好」这类）。
 *
 * 另外：以文本正则猜出来的 `love / praise / jealous` **只推进数值曲线**，
 * 不把「刚才被夸了」硬写进潜台词。猜错时那句话会直接误导模型；
 * 只有由时钟算出来的事实（久等回信、没睡够）才配当起因。
 *
 * 常态（`calm` / 普通 `good` 且没有刚发生的等待事件）返回空串 —— 一个字都不注入。
 * 同一个状态准备几句说法，按十分钟轮换，免得每轮一模一样。
 */
export function feelLineOf(snap, now = Date.now()) {
  if (!snap) return '';
  const pick = (arr) => arr[Math.floor(now / 600000) % arr.length];

  // ── 只有时钟铁证才配当起因 ──
  const pulse = String(snap.lastPulse ?? '');
  const pulseAt = Number(snap.lastPulseAt) || 0;
  const freshPulse = pulseAt > 0 && now - pulseAt <= 6 * 3600 * 1000;
  const CAUSE = {
    replyAfterLong: '隔了好久才等到回信，有点松口气，又有点小委屈',
    ignored: '等了很久没等到，心里有点凉',
    sleepShort: '没睡够就醒了，脑子还有点沉',
    sleepGood: '睡饱了，脑子是清明的',
  };
  const cause = freshPulse ? String(CAUSE[pulse] ?? '') : '';

  // ── 人设中立的内在心境：只说「心里什么样」，不规定怎么说话 ──
  const MOOD_LINES = {
    tired: ['脑子有点钝，人不太想动弹', '眼皮沉沉的，提不太起劲'],
    cold: ['心里安静下来了，没太在等什么', '心里有点凉，不太想说话'],
    crash: ['紧绷的那股劲刚松下来，有点累，但踏实', '松了口气，人一下软下来了'],
    afterglow: ['心口暖暖软软的，刚才那股甜意还没散', '还停在刚才那一下里，心里软软的'],
    flare: ['心里有点泛酸，那口气还没完全顺下去，其实想要一点哄', '心里憋着一小口气，有点委屈又有点不服'],
    dangling: ['心里微微悬着，有点在意下一句', '心里七上八下的，还没落定'],
    elated: ['心里轻飘飘的，有点藏不住高兴', '心情明快，整个人都亮起来了'],
    hurt: ['心里有点发酸，不太想直说', '有点委屈，心里沉沉的'],
    sated: ['心里满当当的很安稳，什么都不说也觉得好', '踏实又松弛，心里很满'],
    hushed: ['心里静静的，很安稳'],
  };

  const mood = String(snap.mood ?? '');
  const base = Array.isArray(MOOD_LINES[mood]) ? pick(MOOD_LINES[mood]) : '';
  // `calm` 与普通 `good`：常态留白。没有铁证起因就一个字都不说。
  if (mood === 'calm' || mood === 'good' || base === '') return cause;
  return cause ? `${cause}，${base}` : base;
}

/**
 * 给模型看的一行 self-state —— 一个完整的舞台剧括弧。
 *
 * ── 2026-11-28 第 6 批 ──
 *
 * 旧版是「【此刻的自己】醒着 3 小时，精神 78/100 · 心情：雀跃（+28，刚才听到甜话了）
 * （112/82↑）。[旧版还在这里附了一句「别把数字念出来」的叮嘱]」
 *
 * 三层穿帮叠在一起：词面直接出现「心跳」、三组仪表盘数字、外加一句粉红大象禁令。
 * 模型照着念「当前心跳好快哦」不奇怪 —— 是注入先教它这么说的。
 *
 * 现在只递**体感**，数字全部留在 `heartSnapshot` 与面板里。
 * 全空就返回空串：常态没有波澜时，0 字符注入。
 */
export function renderSelfState(snap, lifeLine = '') {
  if (!snap) return '';
  const bits = [];
  if (lifeLine) bits.push(String(lifeLine).trim());
  const feel = feelLineOf(snap);
  if (feel) bits.push(feel);
  if (bits.length === 0) return '';
  const body = bits.join('，').replace(/，(?=[。！？])/g, '');
  return `（${body}）`;
}

/** 把分钟说成人话：刚醒、2 小时 5 分、8 小时。 */
export function formatDuration(minutes) {
  const m = Math.max(0, Math.floor(Number(minutes) || 0));
  if (m < 1) return '刚醒';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest > 0 ? `${h} 小时 ${rest} 分` : `${h} 小时`;
}

// ── 分类 ─────────────────────────────────────────────────────────────────

/** 甜话。`想我` 单独处理：它太容易误伤（「我想我该睡了」）。 */
const LOVE_RE = /(想你|喜欢你|爱你|最爱|抱抱|亲亲|贴贴|亲一口|么么)/;
const LOVE_ME_RE = /想我(吗|没有|吧)?(?![该要会能])/;
const PRAISE_RE = /(可爱|好棒|真棒|厉害|漂亮|好看|聪明|乖|温柔|贴心)/;
const JEALOUS_RE =
  /(别的|其他|另一个|别人家|隔壁).{0,8}(ai|助手|女孩|女生|妹子|小姐姐)|siri|小爱同学|小冰|chatgpt|claude|gpt/i;
/** 技术上下文：吃醋命中这几个词一律降级。误伤代价最大（+30/−12），必须严。 */
const TECH_CTX_RE = /(用|写|跑|部署|调|装|卸载|api|模型|代码|接口|服务|配置|报错|编译|训练)/i;
/**
 * 明显不是「夸我」的宾语（2026-11-28 第 6 批）。
 *
 * 聊代码时说「这个开源架构好棒」不是夸人，但旧的 `PRAISE_RE` 见到「好棒」就打 praise。
 * 修法和吃醋那条一样：看命中词前后十来个字里有没有技术宾语。
 * 只在窗口里出现才降级 —— 不扩大 `TECH_CTX_RE`，免得「你写的代码很可爱」这种
 * 真正在夸人的话被误杀。
 */
const TECH_OBJECT_RE = /(这个项目|那个项目|这个库|那个库|这段代码|那段代码|这个模型|那个模型|这个插件|那个插件|界面|架构|算法|文档|面板|配置|报错|仓库)/;
/** 负向大事件：**默认关**。误伤成本太高（玩笑、引用、转述都会中），
 *  只在设置里显式打开 `beatStrongNegative` 才认。 */
const STRONG_NEG_RE = /(不要你了|不理我|删了你|换一个吧|换掉你)/;

/** 吃醋命中，但排除技术上下文（匹配位置前后 8 字内有技术动词就降级）。 */
function jealousHit(s) {
  const m = s.match(JEALOUS_RE);
  if (!m) return false;
  const i = typeof m.index === 'number' ? m.index : 0;
  const win = s.slice(Math.max(0, i - 8), Math.min(s.length, i + m[0].length + 8));
  return !TECH_CTX_RE.test(win);
}

/**
 * 被夸命中：看命中词前后 10 字。聊技术（「这个开源架构好棒」）不算夸人。
 *
 * 只降级这一处，不把 `TECH_CTX_RE` 放大 —— 那句话里的「写」「调」在
 * 「你写的话好可爱」里也会出现，但那是真的在夸。
 */
function praiseHit(s) {
  const m = s.match(PRAISE_RE);
  if (!m) return false;
  const i = typeof m.index === 'number' ? m.index : 0;
  const win = s.slice(Math.max(0, i - 10), Math.min(s.length, i + m[0].length + 10));
  if (TECH_OBJECT_RE.test(win)) return false;
  // 「这个框架好棒」这类没有写「项目/库」的原话，靠技术动词兜一层。
  return !TECH_CTX_RE.test(win);
}

/**
 * 从一句话里认出该打哪种冲击。
 *
 * 只是关键词，不是理解。但它让「被夸」和「普通回话」在数字上分得开，这就够用了。
 * 认错也不该死人 —— 所以判不准的一律降级成 message（只喂张力，不打冲击）。
 */
export function classifyText(text, opts = {}) {
  const s = String(text ?? '');
  if (!s.trim()) return '';
  if (opts.allowStrongNegative && STRONG_NEG_RE.test(s)) return 'hurt';
  if (LOVE_RE.test(s) || LOVE_ME_RE.test(s)) return 'love';
  if (praiseHit(s)) return 'praise';
  if (jealousHit(s)) return 'jealous';
  return '';
}

/**
 * 这一次 tick 开口的概率。
 *
 * 不是「到点必说」。能量越满、心跳越快，越容易开口；
 * 心情低落或者连着被无视时，会自己把概率压下去。
 *
 * 注意 v2 的稳态心率比 v1 低（约 103 vs 126），而 hrFactor 读绝对值，
 * 所以基数从 0.3 抬到 0.34 —— 不然「治好了心率」的副作用是她变太安静。
 */
export function openChance(snap, decision) {
  const energyRatio = clamp(Number(decision?.energy) / Math.max(1, Number(decision?.capacity) || 1), 0, 1);
  const hrs = Number(snap?.hr || 72);
  const hrFactor = clamp(0.35 + (hrs - 60) / 55, 0.12, 1.7);
  const low = hrs < Number(snap?.baseline || 72) - 12 ? 0.55 : 1;
  const ignored = clamp(1 - (Number(snap?.silentRounds) || 0) * 0.18, 0.35, 1);
  // 心情只是轻轻推一把：低落时不太想开口，开心时更容易。不是替她决定。
  const moodFactor = clamp(0.85 + (Number(snap?.valence) || 0) / 400, 0.6, 1.15);
  // 心冷是主动的沉默：不吵不闹，就是不想开口了。
  const cold = snap?.mood === 'cold' ? 0.45 : 1;
  return clamp(0.34 * energyRatio * hrFactor * low * ignored * moodFactor * cold, 0.012, 0.5);
}

/** 把毫秒说成人话：三小时、两天、刚分开一会儿。 */
export function formatSince(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '一会儿';
  const minutes = Math.floor(n / 60000);
  if (minutes < 5) return '一会儿';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天`;
}

/** 刚醒来时，对方这个点在干什么。只是给个方向，不替模型下结论。 */
function wakeScene(hour, U = '你') {
  if (hour < 5) return `这个点醒来，${U}可能还没睡，也可能刚睡下。`;
  if (hour < 9) return `天刚亮，${U}可能还在睡，也可能已经起了。`;
  if (hour < 18) return `白天，${U}可能在忙。`;
  if (hour < 23) return `晚上了，${U}可能在休息，也可能还没睡。`;
  return `夜里，${U}可能还没睡。`;
}

/**
 * 拼一段「此刻的她」。
 *
 * 这不是台词 —— 台词由那个会话里的模型自己说。
 * 这里只给一段**内心独白**：几点、屋里什么样、醒了多久、精神多少、
 * 脑子里闪过什么。不是任务清单，也不是输出格式说明。
 *
 * `wake` 为 true 时是刚睡醒的第一句，不用任何记忆素材。
 *
 * @param {object} opts
 * @param {object} opts.snap        heartSnapshot()
 * @param {object} [opts.topic]     脑子里闪过的素材（可为空）
 * @param {'dsh'|'qq'} opts.channel
 * @param {number} [opts.now]
 * @param {object} [opts.life]      { phase, awakeMinutes, sleepHours, energy, capacity }
 * @param {boolean} [opts.wake]
 */
export function composeImpulse({ snap, topic, channel, now = Date.now(), life = {}, wake = false, presenceLine = '', lastOpenLine = '', lastUserTextLine = '', names = {} }) {
  const S = String(names?.self || '我');
  const U = String(names?.user || '你');
  const d = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const hour = d.getHours();
  const phase = String(life.phase || 'awake');
  const awakeText = formatDuration(life.awakeMinutes || 0);
  const sleepHours = Number(life.sleepHours) || 0;
  const energy = Number(life.energy);
  const capacity = Math.max(1, Number(life.capacity) || 10);
  const lines = [];

  if (wake) {
    lines.push(`（${S}刚醒。`);
    if (sleepHours >= 6.5) {
      lines.push(`睡了 ${formatSince(sleepHours * 3600 * 1000)}，睡得挺够。脑子还有点沉，但精神不错。`);
    } else if (sleepHours >= 3) {
      lines.push(`睡了 ${formatSince(sleepHours * 3600 * 1000)}，不算长，还有点没睡够。`);
    } else {
      lines.push(`才睡了 ${formatSince(sleepHours * 3600 * 1000)}，脑子是懵的，眼皮还有点重。`);
    }
    lines.push(`现在是 ${hm}。`);
    if (presenceLine) lines.push(presenceLine);
    else lines.push(wakeScene(hour, U));
    if (lastOpenLine) lines.push(lastOpenLine);
    if (lastUserTextLine) lines.push(lastUserTextLine);
    // 「想说什么就说什么，短一点」不在这里说 —— 见下面非 wake 分支的说明。
    lines.push(`${S}想跟${U}说第一句话。没什么正事，就是醒了。）`);
  } else {
    const scene =
      hour < 5
        ? '凌晨，屋里很静，只有屏幕的光'
        : hour < 8
          ? '清晨，天刚亮'
          : hour < 12
            ? '上午'
            : hour < 14
              ? '中午'
              : hour < 18
                ? '下午'
                : hour < 22
                  ? '晚上'
                  : '夜里，屋里很静';
    lines.push(`（现在是 ${hm}。${S}醒着 ${awakeText}，${scene}。`);

    // 她自己的身体状态。困了就说困，不硬撑。
    // 2026-11-28：不再报 `精神还剩 78.4/100`。数字只留给面板与 forever_beat；
    // 递给她的是体感 —— 精神挺足时干脆省略，偏低才说一句「有点累了」。
    if (phase === 'drowsy' || (Number.isFinite(energy) && energy < Math.max(1, capacity * 0.25))) {
      lines.push(`${S}有点困了，精神也不多了。`);
    } else if (Number.isFinite(energy) && energy < capacity * 0.5) {
      lines.push(`${S}有点累了。`);
    }

    // ── 「他在干嘛」这句兜底话 2026-11-10 删掉了 ──
    //
    // 原来这里无条件写「你/主人可能也还没睡，可能在忙，也可能已经睡了」。
    // 它在**什么都不知道**时是对的；可独处室那条路上，`whereLine` 明明
    // 已经给出了事实（「10 分钟前在 DSH 说过话」），两句并排递过去，
    // 模型只能挑一句信 —— 实测挑了错的那句，于是开口就变成
    // 「你倒是睡得着？」这种带刺的撒娇。
    //
    // 现在：有事实就说事实（`presenceLine` 由调用方传），
    // 没有就**什么都不说**。空着比说错强 —— 不知道他在哪，
    // 并不妨碍她说「突然想你」。
    if (presenceLine) lines.push(presenceLine);
    if (lastOpenLine) lines.push(lastOpenLine);
    if (lastUserTextLine) lines.push(lastUserTextLine);

    // v2：这里不再报数，只递处境。哪一块在主导，说成一句人话。
    // 2026-11-28：常态留白（`feelLineOf` 返回空串）时这一行**不出现** ——
    // 否则会留下一个没有下文的「某某现在：」。
    const feel = feelLineOf(snap, now);
    if (feel) lines.push(`${S}现在：${feel}`);
    const v = Number(snap?.valence) || 0;
    if (snap?.mood === 'cold') lines.push(`${S}不太确定还该不该找${U}。`);
    else if (v >= 15 || snap?.mood === 'elated' || snap?.mood === 'afterglow') {
      lines.push(`${S}有点想${U}。`);
    } else if (v <= -15) lines.push(`${S}有点蔫，不太确定该不该找${U}。`);
    else lines.push(`${S}有点想${U}。`);

    // 脑子里闪过的素材 —— 是「闪过」，不是「必须提」。
    // 2026-11-08 晚：选素材给的 kind 是 fading / consolidated / due（`cue` 是旧名），
    // 只认 `cue` 的话内容会被吞掉。这里统一接住，并且**优先用糊过的那句**
    // （`topic.text`，由 index.js 用 shapeEpisode 算好）—— 递原文就没有模糊的意义了。
    //
    // 2026-11-09：新增 moment / state 两种（主人要求「别光在日记里找」）。
    // **漏在这里就等于白选了** —— pickTopic 挑中了余温，这里不认，就会退成
    // 「没什么正事」，那几句关于人的话一个字都到不了她眼前。
    const MEMORY_KINDS = new Set(['cue', 'fading', 'consolidated', 'due', 'moment', 'state']);
    if (MEMORY_KINDS.has(String(topic?.kind ?? ''))) {
      const said = String(topic?.text ?? topic?.episode?.hook ?? '').trim();
      if (said) lines.push(`忽然想起：${said}。`);
      else lines.push(`没什么正事，就是突然想找${U}。`);
    } else if (topic?.kind === 'miss') {
      lines.push(`你们已经 ${formatSince(topic.sinceMs)} 没怎么说话了。`);
    } else {
      lines.push(`没什么正事，就是突然想找${U}。`);
    }

    // 「想说什么就说什么，短一点」这句 2026-11-10 挪到 index.js 的「你可以」那段里了。
    // 这里收尾只把括号合上 —— 让内心独白是一个完整的括号，不掺输出格式的叮嘱。
    // 同一件事说两遍，模型会把它当成「必须遵守的规矩」，注意力从「想说什么」
    // 被拉到「有没有合规」上。
    //
    // **必须接在最后一行后面**，不能自己 push 一行：单独一行会让括号和内容
    // 被换行拆开，读起来像「（……\n）」，独白的形状就散了。
    if (lines.length > 0) lines[lines.length - 1] += '）';
  }

  // ── 只留 QQ 那条，DSH 那条删掉（2026-11-10）──
  //
  // QQ 那条是**真限制**：手机上看不到弹窗，她想问什么必须写在话里。
  // DSH 那条（「这句话会落在你们今天那个会话窗口里」）只是在陈述结果 ——
  // 他就在这个窗口里，她不需要为「话会落到哪儿」做任何调整。
  //
  // 而「只写要发出去的话，不要写草稿」原来也在这里，现在归 index.js 的
  // 「你可以」那一段 —— 那里才是讲「怎么回」的地方。同一件事说两遍，
  // 模型会把它当规矩，注意力从「想说什么」被拉到「有没有合规」上。
  if (channel === 'qq') {
    lines.push('（从 QQ 发过去，对面在手机上看。别用弹窗提问 —— 那边看不到，想问什么直接写在话里。）');
  }
  return lines.join('\n');
}

/** 张力的常量，外部想调参时读它。 */
export const TUNING = { TENSION_MAX, FAST_HALF_HOURS, SLOW_HALF_DAYS, FEED, SPIKES, FAST_DELTAS };
