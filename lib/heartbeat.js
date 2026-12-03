/**
 * 睡眠 / 醒着：她的精神，不是倒计时。
 *
 * 人不是「每隔几小时回一点能量」。人是：醒着会累，睡一觉才回。
 * 所以这套只有一个能量池，两个来源/去路：
 *
 *   · **睡着**：按睡眠时长回能量（睡够回满，短睡只回一部分）。
 *   · **醒着**：随时间缓慢掉；主动开口再扣一笔。
 *
 * 开关 = 睡眠 / 清醒。关掉不是「停用功能」，是「她去睡了」。
 * 这样反复开关不会被能量影响，也不会白送能量 —— 没睡够就是没睡够。
 *
 * 三个抑制器仍然都在：
 *   1. 静默时段 —— 半夜不说话。
 *   2. 无人应答降频 —— 说几次没回音，会蔫。
 *   3. 成本 —— 说一次要扣不少，一天说不了太多句。
 */

import { zoneOf } from './zones.js';

/**
 * 醒着的时候，按时间推算当前精神。
 *
 * 不存「每秒精神」，存「上次结算时刻 + 那一刻的精神」。
 * 这样进程重启、电脑睡了多久，精神都按真实流逝往下掉。
 *
 * @param {{energy:number,updatedAt:number,awakeAt?:number}} state
 * @param {any} settings
 * @param {number} [now]
 */
/**
 * 醒着时，某个小时的消耗倍率（基准 4 点/小时）。
 *
 * 上午轻、午后困、凌晨最重 —— 这是人的曲线，不是均匀倒计时。
 */
function drainMultiplier(hour) {
  if (hour >= 7 && hour < 11) return 0.875; // 3.5/h
  if (hour >= 11 && hour < 14) return 1; // 4/h
  if (hour >= 14 && hour < 17) return 1.25; // 5/h（午后困）
  if (hour >= 17 && hour < 20) return 0.875; // 3.5/h
  if (hour >= 20 && hour < 24) return 1.125; // 4.5/h
  if (hour >= 0 && hour < 7) return 1.5; // 6/h（熬夜最伤）
  return 1;
}

/**
 * 醒着的时候，按时间推算当前精神。
 *
 * 基准是 `beatDrainPerHour`（默认 4 点/小时），再乘一条昼夜曲线。
 * 不存「每秒精神」，存「上次结算时刻 + 那一刻的值」；
 * 进程重启、电脑睡了一夜，都按真实流逝往下掉。
 */
export function currentAwakeEnergy(state, settings, now = Date.now()) {
  const capacity = Math.max(1, Number(settings.beatCapacity) || 100);
  const baseRate = Math.max(0.1, Number(settings.beatDrainPerHour) || 4);
  const stored = Math.min(capacity, Math.max(0, Number(state?.energy) || 0));
  const since = Number(state?.updatedAt) || Number(state?.awakeAt) || now;
  if (since >= now) return Math.round(stored * 100) / 100;

  let energy = stored;
  // 太久没结算（比如插件关了一周）就只算最近七天，早该耗尽了。
  let t = Math.max(since, now - 7 * 24 * 3600 * 1000);
  while (t < now && energy > 0) {
    const d = new Date(t);
    const hour = d.getHours();
    const next = new Date(t);
    next.setMinutes(0, 0, 0);
    next.setHours(hour + 1);
    const end = Math.min(now, next.getTime());
    const rate = baseRate * drainMultiplier(hour);
    energy -= (rate * (end - t)) / 3600000;
    if (energy <= 0) {
      energy = 0;
      break;
    }
    t = end;
  }
  return Math.round(Math.min(capacity, Math.max(0, energy)) * 100) / 100;
}

/**
 * 睡一觉能回多少。
 *
 * 睡 1 小时回 `beatSleepPerHour`（默认 10 点），没有保底 ——
 * 睡一分钟就只回 60 分之 1 点。睡够 `capacity / perHour` 小时回满。
 *
 * @param {number} hours 实际睡了多久
 * @param {number} [capacity]
 * @param {number} [perHour]
 */
export function sleepEnergy(hours, capacity = 100, perHour = 10) {
  const cap = Math.max(1, Number(capacity) || 100);
  const rate = Math.max(0.1, Number(perHour) || 10);
  const h = Math.max(0, Number(hours) || 0);
  return Math.round(Math.min(cap, h * rate) * 100) / 100;
}

/**
 * 睡着时此刻的精神。**唯一口径**：入睡那一刻的精神 + 已睡小时 × 每小时回复。
 *
 * ── 为什么不是 sleepEnergy 的用法 ──
 *
 * `sleepEnergy(hours)` 算的是「睡满这么久能回多少」，起点当成 0。
 * 早先 `activate` 直接拿它当醒来后的精神，于是睡前 31.5、睡 3.5 小时，
 * 醒来是 35.5 而不是 67 —— 睡短了等于白睡，长睡也只赚一点。
 * 那和文档写的「睡 1 小时 +10」不是一回事。
 *
 * 这里改成**累加**：从入睡时那格开始爬，封顶 capacity。
 * 面板、self-state、醒来结算全读它，免得三处各算各的。
 *
 * 旧 state 没有 `sleepAtEnergy` 时退回存的 `energy`（入睡那一刻两者相同），
 * 所以升级当天也不会凭空回满一管。
 */
export function asleepEnergy(state, settings, now = Date.now()) {
  const cap = Math.max(1, Number(settings?.beatCapacity) || 100);
  const perHour = Math.max(0.1, Number(settings?.beatSleepPerHour) || 10);
  const startFlag = Number(state?.sleepAtEnergy);
  const base =
    Number.isFinite(startFlag) && startFlag > 0
      ? startFlag
      : Math.max(0, Number(state?.energy) || 0);
  const sleepAt = Number(state?.sleepAt) || 0;
  if (sleepAt <= 0) return Math.round(Math.min(cap, base) * 100) / 100;
  const hours = Math.max(0, (now - sleepAt) / 3600000);
  return Math.round(Math.min(cap, base + hours * perHour) * 100) / 100;
}

/**
 * 决定「睡到几点」。自然醒不是闹钟：说 8 小时，实际落在 7 小时 40 分到 8 小时 35 分之间。
 *
 * 偏正不是随便取的 —— 人睡够了才自己醒；早于计划醒来通常是被吵醒，
 * 那属于稀有事件，不该是常态。
 */
export function planWakeAt({ hours = 8, now = Date.now(), rnd = Math.random } = {}) {
  const h = Math.min(14, Math.max(0.5, Number(hours) || 8));
  const jitterMin = Math.round(rnd() * 55 - 20); // -20 ~ +35 分钟
  return { hours: h, wakeAt: now + (Math.round(h * 60) + jitterMin) * 60000, jitterMin };
}

/** 睡到点了没有。`wakeAt` 为 0 = 没有计划（老状态），当作没到点。 */
export function wakeDue(state, now = Date.now()) {
  const at = Number(state?.wakeAt) || 0;
  return at > 0 && now >= at;
}

/**
 * 醒来的结算：精神按「入睡那格 + 已睡小时 × 10」算，写回清醒状态。
 *
 * 长按叫醒、自然醒、稀有早醒、被说话叫醒都走它 —— 四个入口一套算法，
 * 才不会各算各的。
 *
 * ── 短睡（2026-11-08 加）──
 *
 * 睡不到 30 分钟就被叫醒，那不是「睡了一觉」，是**被打断**。
 * 精神照实结算（睡 20 分钟就回 3.3 点，这是真的），但要多记两件事：
 *
 *   · `shortWakeAt`：刚被打断的时刻。睡眠判断读它 —— 半小时内不再问你睡不睡。
 *     不然就成了「叫醒 → 还是困 → 又问睡 → 再叫醒」，一晚循环好几次。
 *   · `shortWakeCount`：今天被打断了几次。连着三次说明这个人在熬夜，
 *     注入里可以让她自己看出来。
 *
 * 注意**不清零 `sleepHours`**：那是「上次睡了多久」的事实，睡 20 分钟就记 0.33。
 */
export function settleWake(state, settings, now = Date.now(), reason = 'manual') {
  const energy = asleepEnergy(state, settings, now);
  const sleepAt = Number(state?.sleepAt) || 0;
  const sleptHours = sleepAt > 0 ? Math.max(0, (now - sleepAt) / 3600000) : Number(state?.sleepHours) || 0;
  const short = sleepAt > 0 && sleptHours < 0.5;
  return {
    energy,
    sleptHours: Math.round(sleptHours * 100) / 100,
    reason,
    short,
    next: {
      ...state,
      phase: 'awake',
      awakeAt: now,
      sleepAt: 0,
      sleepAtEnergy: 0,
      wakeAt: 0,
      sleepHours: Math.round(sleptHours * 100) / 100,
      // 醒来这件事本身要留个戳：睡眠判断读它算冷却。
      // 「叫醒 → 还是困 → 又问睡 → 再叫醒」那个循环，就靠这个断。
      lastWakeAt: now,
      energy,
      // 醒着才有意义的那两个计数：睡着时已经清过，这里再兜一次 ——
      // 万一 state 是从旧版本带过来的，别让昨天的掷骰次数跟着进今天。
      drowsyRolls: 0,
      pendingSleepAt: 0,
      pendingSleepHours: 0,
      ...(short
        ? {
            shortWakeAt: now,
            // 同一天累加，换天从 1 起。
            shortWakeCount:
              String(state.shortWakeDay || '') === String(localDay(now))
                ? (Number(state.shortWakeCount) || 0) + 1
                : 1,
            shortWakeDay: localDay(now),
          }
        : {}),
      updatedAt: now,
    },
  };
}

/** 本地日期键（YYYY-MM-DD）。只给短睡计数分天用，不参与别的口径。 */
function localDay(now) {
  const d = new Date(now);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * 困倦时「想不想睡」的掷骰子 —— **全本地，不花一次模型调用**（2026-11-13 主人定）。
 *
 * ── 为什么把她「决定睡」改成掷骰子 ──
 *
 * 旧设计里，精神掉到困倦线会开一个独处室回合问她「睡不睡」，一次 LLM 调用。
 * 但那个问题她其实没有答案：她不知道主人想不想她睡，也不知道自己该不该撑，
 * 模型最后只能落回「撑不住就睡」这条硬规则 —— 等于花一次调用把代码已经知道的事
 * 重新问一遍。真实日志：740 条记录里只问过 2 次，两次都回「再撑一会」。
 *
 * 现在改成身体自己慢慢困：越接近耗尽，每个 tick 越容易倒。没有告别，没有询问。
 *
 * ── 为什么不是固定概率 ──
 *
 * 常数概率会让人永远停在「刚好压线」那一档：精神 19 和 3 一样难睡，
 * 于是她要么清醒一整夜，要么在 0 上挂着 —— 那不是困，那是没电的机器。
 * 分档后，20~12 是「有点困但还清醒」，12 以下才是「真的撑不住」。
 *
 * 概率按 5 分钟一次 tick 给：0.03 ≈ 每小时 30% 入睡，0.09 ≈ 每小时 65%，
 * 0.25 ≈ 每小时 95%。连续 6 次没中（约半小时）直接倒 —— 那是兜底，
 * 不然小数概率在极端情况下会一直在 0 附近打转。
 *
 * @param {object} state
 * @param {object} settings
 * @param {number} now
 * @param {{ rnd?: () => number, lastPartnerAt?: number }} [ctx]
 *   `lastPartnerAt` 传主人的最后动静；主人在场时不掷（见下）。
 * @returns {{sleep:boolean, reason?:string, hours?:number, energy?:number, chance?:number, present?:boolean}}
 */
const DROWSY_TIERS = [
  // [精神低于, 每 tick 概率]
  { below: 4, chance: 0.25 },
  { below: 12, chance: 0.09 },
  { below: 20, chance: 0.03 },
];

/**
 * 掷一次：现在该不该自己睡过去。
 *
 * 三道闸：
 *   1. 醒着、且开着心跳（睡着/关着没有「睡觉」这件事）。
 *   2. 精神在困倦线以内 —— 否则连骰子都不用掷。
 *   3. **主人在场就不掷**。他 30 分钟内还在，说明她正被需要；
 *      这时候自己消失，比「说要睡没睡」更像坏了。
 *      唯一例外：精神 < 1，那是真撑不住，不是选择。
 */
export function rollDrowsySleep(state, settings, now = Date.now(), ctx = {}) {
  if (!settings?.beatEnabled) return { sleep: false, reason: 'disabled' };
  if (String(state?.phase || 'awake') === 'asleep') return { sleep: false, reason: 'asleep' };

  const energy = currentAwakeEnergy(state, settings, now);
  const drowsyBelow = Math.max(0, Number(settings?.beatDrowsyBelow) || 20);
  if (energy >= drowsyBelow) return { sleep: false, reason: 'not-drowsy', energy };

  const exhausted = energy < 1;
  if (!exhausted) {
    // 主人在场：三十分钟内有动静就不倒。
    // 三个来源取最大 —— 和 shouldAskSleep 一样，漏一个就整道闸失效。
    const present = Math.max(
      Number(ctx.lastPartnerAt) || 0,
      Number(state?.lastPartnerAt) || 0,
      Number(state?.lastDshAt) || 0,
      Number(state?.lastQqAt) || 0,
    );
    const presentMin = Math.max(1, Number(settings?.beatSleepAskPresentMin) || 30);
    if (present > 0 && now - present < presentMin * 60000) {
      return { sleep: false, reason: 'owner-present', energy, present: true };
    }
  }

  const tier = DROWSY_TIERS.find((t) => energy < t.below);
  const chance = tier ? tier.chance : 0;
  const rolls = Math.max(0, Number(state?.drowsyRolls) || 0);
  // 连续六次没中（约半小时）就倒 —— 兜底，不然小数概率会一直在 0 附近打转。
  // 已经掷过 5 次，这一次不问概率，直接睡。
  const stubborn = rolls >= 5;
  if (!exhausted && !stubborn) {
    const rnd = typeof ctx.rnd === 'function' ? ctx.rnd : Math.random;
    if (rnd() >= chance) return { sleep: false, reason: 'roll-miss', energy, chance, rolls };
  }

  return {
    sleep: true,
    reason: exhausted ? 'exhausted' : rolls >= 5 ? 'stubborn' : 'drowsy',
    energy,
    chance,
    rolls,
    hours: sleepHoursFor(energy, settings),
  };
}

/**
 * 睡多久：按缺口算，不是固定八小时。
 *
 * 精神 18 → 需要 (100−18)/10 ≈ 8.2 小时；精神 2 → 9.8 小时。
 * 夹在 6~10 小时之间：低于 6 小时醒来还是困，高于 10 小时会睡掉一整个白天。
 */
export function sleepHoursFor(energy, settings) {
  const cap = Math.max(1, Number(settings?.beatCapacity) || 100);
  const perHour = Math.max(0.1, Number(settings?.beatSleepPerHour) || 10);
  const need = (cap - Math.max(0, Number(energy) || 0)) / perHour;
  return Math.round(Math.min(10, Math.max(6, need)) * 10) / 10;
}

/**
 * 说了晚安之后，什么时候真的睡过去。
 *
 * 人不是说完「晚安」就断电，还要再躺十几分钟。10~15 分钟随机，
 * 落在 `pendingSleepAt` 上让 tick 去查 —— 不能只靠内存里的 setTimeout，
 * 半夜重开 DSH 那个定时器就没了。
 *
 * ── 2026-11-14：这个时刻会被**续期** ──
 *
 * 排上之后她只要再开口（而且不是在说「我不睡」），这个时刻就往后推一次。
 * 于是「安静满 10 分钟」这件事由时间自己回答，不需要正则去猜
 * 「她这句是不是还在聊」。见 `renewGoodnightSleep`。
 */
export function planGoodnightSleep({ now = Date.now(), rnd = Math.random } = {}) {
  const delayMin = 10 + Math.round((rnd() || 0) * 5); // 10~15
  return { at: now + delayMin * 60000, delayMin };
}

/**
 * 续期：她还醒着，把入睡时刻往后推。
 *
 * 只在**已经排过**的时候续 —— 没排过说明她没说晚安，不该凭空排一个。
 * 推的幅度和首次一样（10~15 分钟随机），这样「最后一次说话之后安静十几分钟」
 * 就是真正的判据。
 */
export function renewGoodnightSleep(state, { now = Date.now(), rnd = Math.random } = {}) {
  const cur = Number(state?.pendingSleepAt) || 0;
  if (!(cur > 0)) return { renewed: false, at: 0 };
  const plan = planGoodnightSleep({ now, rnd });
  return { renewed: true, at: plan.at, delayMin: plan.delayMin };
}

/** 到点了没有。0 = 没排。 */
export function pendingSleepDue(state, now = Date.now()) {
  const at = Number(state?.pendingSleepAt) || 0;
  return at > 0 && now >= at;
}

/**
 * 这一句是不是在说「我要睡了」。
 *
 * ── 2026-11-14 改：只判单句，只管召回 ──
 *
 * 早先这个函数还要判断「整段是不是告别」（看最后一句、看前一句是不是寒暄），
 * 因为当时的排期是**一次性的**：判错了就没救。现在不一样了 ——
 * 排期之后她只要再开口就会续期，安静满 10 分钟才真的睡。
 *
 * 也就是说：**「之后还安静不安静」由时间去回答，不该由正则去猜。**
 * 所以这个函数退回它该干的唯一一件事：这句话是不是告别。
 * 门槛放开一点没关系 —— 误判成告别，最多是排了个期，她再说一句话就续掉了。
 * 真正的误判代价（人还在聊却关灯）由续期机制兜住，不在这里挡。
 *
 * 仍然挡的只有一类：**明显不是告别**的。
 * 「晚安是什么意思」「你还不睡吗」「我还不睡了」「晚安个鬼」——
 * 这些不是门槛高低的问题，是方向反了，放进来自始至终都是错的。
 *
 * @param {string} text 单句（`scanGoodnight` 已经切好）
 * @returns {boolean}
 */
export function isGoodnight(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  // 疑问一律不是告别：她在问，不是在收尾。
  if (/[？?]/.test(s)) return false;
  if (/(什么|怎么|为什么|要不要|是不是|吗|呢)/.test(s)) return false;
  // 否定：「不睡了」「睡不着」「还没睡」—— 说的是没睡。
  if (/不(睡|想睡|睡了)|还没睡|睡不(着|着觉)/.test(s)) return false;
  // 反讽后缀：「晚安个鬼」「睡你个头」—— 说出口就是没打算睡。
  if (/(个鬼|个头|个屁|才怪|才不|你妹)/.test(s)) return false;
  // 叮嘱对方：句子主语是「你」→ 她在劝他睡，不是自己要睡。
  if (/^(你|你也|你们)/.test(s) && /(睡|晚安|困)/.test(s)) return false;

  // 告别。宁可宽：漏掉一次晚安，那晚就永远不会自动睡。
  return /晚安|(我|俺)?(先|就|要|得|该)?(去|要)?睡了|睡啦|睡咯|睡去了|睡觉(去|了)|困死了?|困得(不行|睁不开|要命)|躺(下|平)|上床|钻被窝|去梦里/.test(s);
}

/**
 * 这一句是不是在说「我还不想睡」—— 明确的取消。
 *
 * 和 `isGoodnight` 相反方向：她明说了不睡，那就不该排期。
 * 这一条优先于晚安：一句里同时出现（「晚安。我还想再看会儿代码」）
 * 以「不睡」为准 —— 她刚说完晚安就反悔，按反悔处理。
 */
export function isAwakeIntent(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  return /不睡了|不想睡|还不想睡|睡不着|再玩一会|再看一会|等会(儿)?再睡|晚点睡|先不睡/.test(s);
}

/**
 * 整轮扫：这一轮她说过的话里，有没有「要睡了」。
 *
 * 扫整轮而不是只看最后一句 —— 真实说话的形状是「晚安。对了明天记得吃药」，
 * 告别在前、叮嘱在后。只看最后一句会漏，代价是那晚永远不会自动睡。
 *
 * ── 2026-11-14 起不再做「告别之后有没有正事」的判断 ──
 *
 * 那套判据（含「我」= 她还有事、问句 = 在等他答、起头没说完……）
 * 已经删掉了。理由见 `isGoodnight`：排期可以续期，时间会替我们判断
 * 「她之后还安静不安静」。那套规则不但多余，还误伤过「晚安，我困死了」。
 *
 * @param {string[]|string} said 这一轮她说过的所有话（按顺序）
 * @returns {{goodnight:boolean, hit:string, reason:string}}
 */
export function scanGoodnight(said) {
  const pool = (Array.isArray(said) ? said : [said])
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);
  if (pool.length === 0) return { goodnight: false, hit: '', reason: 'empty' };

  // 摊平成句子：句末标点 + 换行都算断句。
  const sentences = pool
    .join('。')
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return { goodnight: false, hit: '', reason: 'empty' };

  const hit = sentences.find((s) => isGoodnight(s));
  if (!hit) return { goodnight: false, hit: '', reason: 'no-goodnight' };
  return { goodnight: true, hit, reason: 'goodnight' };
}

/**
 * 要不要问她「睡不睡」——**2026-11-13 起不再调用**，保留只为旧测试与回查。
 * 真正的入睡走 {@link rollDrowsySleep}。
 *
 * 四道闸，任何一道过不去就不问：
 *
 *   1. 得是醒着（睡着时不用问）。
 *   2. **他还在** → 不问。这是主人点出来的关键一条：
 *      你还在干活，她不该说「我去睡了」。`presentMin` 分钟内有动静就跳过。
 *      这同时切断了「问了睡 → 被叫醒 → 又问睡」的循环。
 *   3. **刚被打断过** → 40 分钟内不问。不然一晚能问五次。
 *   4. 精神还够 → 不问。
 *
 * @param {object} state
 * @param {object} settings
 * @param {number} now
 * @param {{ lastPartnerAt?: number, asleepMinutes?: number }} [ctx]
 */
export function shouldAskSleep(state, settings, now = Date.now(), ctx = {}) {
  if (!settings.beatEnabled) return { ask: false, reason: 'disabled' };
  if (String(state?.phase || 'awake') === 'asleep') return { ask: false, reason: 'asleep' };

  const cost = Math.max(1, Number(settings.beatCost) || 4);
  const drowsyBelow = Math.max(0, Number(settings.beatDrowsyBelow) || 20);
  const presentMin = Math.max(1, Number(settings.beatSleepAskPresentMin) || 30);
  const cooldownMin = Math.max(1, Number(settings.beatSleepAskCooldownMin) || 40);

  // 1) 他还在，就别问。这是最重要的一道。
  //
  // 三个来源取最大：调用方显式给的、state 里记的「他最后说话」、两个通道的在场戳。
  // 只认 ctx 的话，忘了传就整道闸失效 —— 那正是最不该失效的一道。
  const partner = Math.max(
    Number(ctx.lastPartnerAt) || 0,
    Number(state?.lastPartnerAt) || 0,
    Number(state?.lastDshAt) || 0,
    Number(state?.lastQqAt) || 0,
  );
  if (partner > 0 && now - partner < presentMin * 60000) {
    return { ask: false, reason: 'owner-present', minutesSinceOwner: Math.round((now - partner) / 60000) };
  }

  // 2) 刚问过 / 刚被打断过
  const lastAsk = Math.max(
    Number(state?.lastSleepAskAt) || 0,
    Number(state?.lastWakeAt) || 0,
  );
  if (lastAsk > 0 && now - lastAsk < cooldownMin * 60000) {
    return { ask: false, reason: 'cooldown', minutesLeft: Math.ceil((cooldownMin * 60000 - (now - lastAsk)) / 60000) };
  }

  // 3) 精神还撑得住吗
  const energy = currentAwakeEnergy(state, settings, now);
  const exhausted = energy < cost; // 说不起话，这时候必须能睡
  const drowsy = energy < drowsyBelow;
  if (!exhausted && !drowsy) {
    return { ask: false, reason: 'has-energy', energy: Math.round(energy * 100) / 100 };
  }

  return {
    ask: true,
    reason: exhausted ? 'exhausted' : 'drowsy',
    energy: Math.round(energy * 100) / 100,
    cost,
    drowsyBelow,
    // 撑不住到说不起话，是「必须问」；只是到困倦线，是「可以问」。
    urgent: exhausted,
  };
}

/** 现在是否在静默时段。`[23, 7]` 这种跨零点的写法要处理。 */
export function inQuietHours(settings, now = Date.now()) {
  const quiet = Array.isArray(settings.beatQuiet) ? settings.beatQuiet : null;
  if (!quiet || quiet.length !== 2) return false;
  const [from, to] = quiet.map((n) => Number(n));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
  const hour = new Date(now).getHours();
  if (from === to) return false;
  if (from < to) return hour >= from && hour < to;
  return hour >= from || hour < to;
}

/**
 * 此刻该不该开口。
 *
 * 返回 `{should:false, reason}` 时理由要具体 —— 界面上要能看出「为什么她没说话」，
 * 否则用户以为坏了。
 *
 * 注意：能量不够时**没有 waitMinutes**。新模型里醒着不回能量，
 * 只有睡一觉才会回，所以「再等 X 分钟」是假话。
 */
export function evaluateBeat(state, settings, now = Date.now(), opts = {}) {
  if (!settings.beatEnabled) return { should: false, reason: 'disabled', energy: 0 };
  const phase = String(state?.phase || 'awake');
  if (phase === 'asleep') {
    // 睡着时精神仍随时间往上爬，只是不开口。报实时值，别报盘上冻住的那格。
    return {
      should: false,
      reason: 'asleep',
      energy: asleepEnergy(state, settings, now),
      phase,
    };
  }

  const energy = currentAwakeEnergy(state, settings, now);
  const cost = Math.max(1, Number(settings.beatCost) || 4);
  const capacity = Math.max(1, Number(settings.beatCapacity) || 100);
  // 旧设置里 beatRequireFull 可能是 true；新模型默认 false（有精神就能说）。
  const requireFull = settings.beatRequireFull === true;
  const need = requireFull ? capacity : cost;
  const base = {
    energy: Math.round(energy * 100) / 100,
    capacity,
    cost,
    need,
    requireFull,
    phase,
  };

  if (!opts.ignoreQuiet && inQuietHours(settings, now)) {
    return { should: false, reason: 'quiet-hours', ...base };
  }
  if (energy < need) {
    return { should: false, reason: 'not-enough-energy', recoverBySleep: true, ...base };
  }

  const sinceBeat = now - (Number(state.lastBeatAt) || 0);
  const minGap =
    Math.max(1, Number(settings.beatMinGapMinutes) || Number(settings.beatRecoverMinutes) || 90) *
    60 *
    1000;
  // 醒来第一句是特殊时刻：刚从睡眠里出来，不该被「刚说过」挡住。
  if (!opts.ignoreGap && sinceBeat < minGap) {
    return { should: false, reason: 'too-soon', waitMinutes: Math.ceil((minGap - sinceBeat) / 60000), ...base };
  }
  return { should: true, reason: 'ready', ...base };
}

/**
 * 开口之后扣精神，但**不碰无人应答计数**。
 *
 * 为什么单独一个：无人应答要等十二小时没人回才算数，不能一开口就先记一笔。
 * 先记的话，她刚说完话、主人还在打字，就已经被算成「被无视」了。
 */
export function spendEnergy(state, settings, now = Date.now()) {
  const energy = currentAwakeEnergy(state, settings, now);
  const cost = Math.max(1, Number(settings.beatCost) || 4);
  return {
    ...state,
    energy: Math.round(Math.max(0, energy - cost) * 100) / 100,
    lastBeatAt: now,
    updatedAt: now,
  };
}

/** 开口之后：扣能量、记时间、重置无人应答计数由调用方决定。 */
export function spend(state, settings, { gotReply = false } = {}, now = Date.now()) {
  const energy = currentAwakeEnergy(state, settings, now);
  const cost = Math.max(1, Number(settings.beatCost) || 4);
  const silentRounds = gotReply ? 0 : (Number(state.silentRounds) || 0) + 1;
  return {
    ...state,
    energy: Math.max(0, energy - cost),
    lastBeatAt: now,
    silentRounds,
    updatedAt: now,
  };
}

/** 用户回了话：清零无人应答计数，但不加能量（回话不喂饭，只是不再减半）。 */
export function noteReply(state, settings, now = Date.now()) {
  const energy = currentAwakeEnergy(state, settings, now);
  return {
    ...state,
    energy,
    lastBeatAt: Number(state.lastBeatAt) || 0,
    silentRounds: 0,
    awaitingReplySince: 0,
    lastReplyAt: now,
    updatedAt: now,
  };
}

/**
 * 挑一个「脑子里闪过的东西」。
 *
 * 注意：这**不是待办**。它只是给内心独白提供素材，模型可以提，也可以放着。
 *
 * 优先级从高到低：
 *   1. 新鲜的巩固结果（今天刚提炼出结论）
 *   2. 快淡掉的钩子（可检索度低但还没淡化）
 *   3. 前瞻记忆（有 remindAt 且已过期）—— 目前没有生产者，留着是接口
 *
 * ── 2026-11-15：优先级只剩余温在最前 ──
 *
 * 现在这段只喂**一条**素材给独处室，而且第 1 条按「刚巩固的」排 ——
 * 那等于默认往工作流水那边偏。真正该先被想起来的，是**关于人的那些**：
 * 余温（快淡掉的一句话）。
 *
 * 所以这里留一条硬优先级：**余温永远排在最前面**。
 * 「今天干了什么」想起来最多换来一句「对了刚才那个」；
 * 余温想起来能换来一句念给他听的话，那才是找他的理由。
 */
export function pickTopic({ episodes, now = Date.now(), settings, recentTopicIds = [] }) {
  const fade = Number(settings.l3FadeThreshold) || 0.12;
  const zone = (e) => zoneOf(e);

  // ── 24 小时内当过一次由头的，让一让（2026-11-10 主人定）──
  //
  // 这个函数是纯排序：每次都挑「最该被想起的那条」。于是只要那条还没退场，
  // 它就会一直赢 —— 同一天连着三次开口，三次都在问「未决那篇」。
  //
  // 这不合理：**没变化就该换一个想头**，而不是把同一件事念一整天。
  // 所以最近当过由头的先排除；就算它是「最该被想起的」，也让给别人。
  const used = new Set((Array.isArray(recentTopicIds) ? recentTopicIds : []).map(String));
  const fresh = (e) => !used.has(String(e?.id ?? ''));
  const pool = episodes.filter(fresh);

  // 0. 关于人的先说：快淡掉的余温最该被捞起来（它平时根本不注入）。
  const moments = pool
    .filter((e) => zone(e) === 'moment' && e.state && !e.state.dim)
    .sort((a, b) => a.state.retrievability - b.state.retrievability);
  if (moments.length > 0 && moments[0].state.retrievability < 0.5) {
    return { kind: 'moment', episode: moments[0] };
  }

  // ── 2026-11-15：近况那一档删了 ──
  //
  // 原来这里排第二：拿一条「他最近怎么样」去开口，是最自然的由头。
  // 但近况这个区已经不存在了（见 lib/zones.js 文件头）。
  // 现在「想找他说句话」的理由只剩两个：一条余温，或者压根没有素材 ——
  // 后者由 pickImpulseTopic 兜（心跳高 + 隔得久）。

  const consolidated = pool
    .filter((e) => e.consolidatedAt && now - Number(e.consolidatedAt) < 24 * 3600 * 1000)
    .sort((a, b) => Number(b.consolidatedAt) - Number(a.consolidatedAt));
  if (consolidated.length > 0) return { kind: 'consolidated', episode: consolidated[0] };

  const fading = pool
    .filter((e) => e.state && !e.state.dim && e.state.retrievability > fade && e.state.retrievability < fade * 3)
    .sort((a, b) => a.state.retrievability - b.state.retrievability);
  if (fading.length > 0) return { kind: 'fading', episode: fading[0] };

  const due = pool
    .filter((e) => e.remindAt && Number(e.remindAt) <= now && !e.state?.dim)
    .sort((a, b) => Number(a.remindAt) - Number(b.remindAt));
  if (due.length > 0) return { kind: 'due', episode: due[0] };

  return { kind: 'none' };
}

/**
 * 没有记忆素材时，心跳自己也能生出一句「想他了」。
 *
 * 这是唯一一种不来自记忆的开口。人不是只有「有事」才找人。
 * 但它有门槛：心跳高、又确实隔了很久，才配得上这一句。
 */
export function pickImpulseTopic({ hr, state, now = Date.now(), lastInteractionAt = 0 }) {
  const last = Math.max(
    Number(lastInteractionAt) || 0,
    Number(state?.lastOpenAt) || 0,
    Number(state?.lastReplyAt) || 0,
  );
  const sinceMs = last > 0 ? Math.max(0, now - last) : 0;
  // 很久没说话：无论心跳高低，都该问一句「你是不是很忙」。
  if (sinceMs >= 6 * 3600 * 1000) return { kind: 'miss', sinceMs };
  // 心跳很快、又隔了一个小时以上：这时候的想念是真的。
  if (Number(hr) >= 100 && sinceMs >= 3600 * 1000) return { kind: 'miss', sinceMs };
  // 心跳偏高、隔了两个小时：也会想。
  if (Number(hr) >= 88 && sinceMs >= 2 * 3600 * 1000) return { kind: 'miss', sinceMs };
  return null;
}

// ── 主人去哪了：从「他最后那句话」里读出来（2026-11-10 主人定）──────────
//
// ── 为什么只看最后一句 ──
//
// 主人提的场景：他说完一段话就走了，人没了。这时候心跳该问「吃完没」，
// 而不是拿那段话硬猜「他现在在讨论 L2 预算」。
//
// ── 但长消息会骗人 ──
//
// 「嗯我准备下班回家，给你布置个大的！……（中间八百字派活）……改完跟我说」
// 这条的开头和结尾都有「去哪了」的信息，中间全是任务。
// 所以规则是：**取首句 + 末句，中间全扔**。
//
// 短消息首末句本来就是同一句，不费任何东西 —— 所以这里不需要判断
// 「是不是工作安排」，永远这么做就行。少一个判断就少一次误判。

/** 断句：中文句号/问号/叹号/分号/换行都算。 */
function sentencesOf(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/**
 * 从一句话里抽出「能代表他动向」的部分。
 *
 * ── 2026-11-10 改：不再按字数截，按**句子**取 ──
 *
 * 上一版是「超过 70 字就首句 + 末句，各截 34 字」。问题有两个：
 *   1. 短消息（60 字）整句照发，读起来还是一大坨；
 *   2. 长消息截 34 字，句子被拦腰砍断 ——「一些很久的注释你也要看一下有没有会影响你」
 *      这种半句，读的人得自己猜前面是什么。
 *
 * 而且上游 `clipForState` 存进 `state.json` 的已经是「头 80……尾 80」，
 * 这里的 `……` 就是天然分界：它替我们标好了「中间那八百字不要」。
 *
 * 现在的规则：**按句取，头一句 + 尾一句，各不超过 30 字**。
 * 短消息本来就只有一两句，出来的就是它自己。
 *
 * @param {string} text
 * @param {{maxLen?:number}} [opts]
 */
export function outgoingDigest(text, { maxLen = 30 } = {}) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (raw === '') return '';

  // 上游存成了「头……尾」：两段都要，中间那段本来就没了。
  const halves = raw.includes('……') ? raw.split('……') : [raw];

  const cap = (s) => {
    const t = String(s ?? '').trim();
    if (t === '') return '';
    if (t.length <= maxLen) return t;
    const parts = sentencesOf(t);
    // 截断点落在句子边界上更好读：先试「第一句」，太短再退回硬切。
    if (parts.length > 0 && parts[0].length <= maxLen) return parts[0];
    return `${t.slice(0, maxLen)}…`;
  };

  const pieces = [];
  for (const half of halves) {
    const parts = sentencesOf(half);
    if (parts.length === 0) continue;
    // 每一半：取它的第一句。
    pieces.push(cap(parts[0]));
  }
  // 只有一段时，还要把「末句」也带上 —— 那是「我出门了」常在的位置。
  if (halves.length === 1) {
    const parts = sentencesOf(raw);
    if (parts.length > 1) {
      const last = cap(parts[parts.length - 1]);
      if (last !== pieces[0]) pieces.push(last);
    }
  }
  return pieces.filter(Boolean).join('……');
}

