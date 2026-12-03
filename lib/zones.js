/**
 * L3 两区：当下 / 余温。
 *
 * ── 2026-11-15 主人定：日记和近况**彻底删掉** ──
 *
 * 不是「改成别的」，是删。原话：「把 L3 区域的近况和日记都删了，并且会导致写他们的
 * 提示词也全删除了，只留余温和当下就可以了……等于收录 L3 的时候只要考虑值不值得
 * 写成余温或者是不是当下要记的」。
 *
 * ── 为什么删 ──
 *
 * 日记（注入 3 天）和近况（从起点算 10 天）是**两份清单**，每轮各占两行常驻。
 * 它们要解决的问题本来是「短期记忆别失忆」，但做出来的东西是：
 *   · 到点消失，不是慢慢变轻 —— 第 3 天的日记和第 1 天一样重，第 4 天整个没了；
 *   · 一直在注入，所以每轮都在提醒「你还有这些事」，越用越像待办本；
 *   · 和 L4 的边界一直靠文字解释（日记写人话、细节进档案），而边界靠解释就是没边界。
 *
 * 现在只剩两个抽屉，判据简单到不需要解释：
 *
 *   当下 present  几小时内会过去的事   「我先去吃饭了」     4 小时后自己消失
 *   余温 moment   关于「我们」的一句话  「他说，海也只是水」  不注入，靠检索/预取/心跳想起
 *
 * **写 L3 时只要回答一个问题**：这是「现在这一刻」，还是「一句值得留住的话」？
 * 两个都不是 → 它要么进 L4 档案，要么根本不该记。
 *
 * ── 这个文件只做纯判断 ──
 *
 * 分区、寿命、准入、排序、时间备注。不碰存储、不碰 IO。
 */

import { DAY } from './decay.js';

/** 两区。顺序 = 注入里的顺序，不是寿命顺序。 */
export const ZONES = ['present', 'moment'];

/**
 * 注入顺序：只有便签。
 *
 * 余温从来不注入 —— 它是「想起来才念」的东西，靠检索、预取和心跳捞。
 * 每轮都念的「一句情话」会变成背景噪音，那正是它当初被排除在注入外的原因。
 */
export const INJECT_ORDER = ['present'];

/** 区名（界面与注入里用）。 */
export const ZONE_LABEL = {
  present: '当下',
  moment: '余温',
};

/** 便签活多久：4 小时。吃饭、洗澡、下楼买东西都在这个量级。 */
export const PRESENT_TTL_MS = 4 * 60 * 60 * 1000;

/**
 * 各区每轮最多注入几条。余温是 0 —— 它不注入。
 */
export const ZONE_LIMITS = { present: 2, moment: 0 };

/**
 * 余温的单条字数上限。
 *
 * ── 2026-11-08 主人定：240 太长了 ──
 *
 * 余温是一条**一句话**，不是纪要。240 字足够装下十几个「做了什么」，
 * 这正是它被写成流水账的原因之一（2026-11-08 那条叠到 253 字、第 9 版）。
 * 60 字能把一整句话说完，又塞不进第二件事。
 */
export const MOMENT_MAX_LEN = 60;

/**
 * 两区规矩的**唯一权威**，一次给出「给人看 / 给模型看」都能用的说法。
 *
 * 规矩：**散文可以重复（模型只读得懂人话），但数字只许在这里填。**
 * 谁要在文案里说「4 小时」，就从这里算出来，别再手写。
 *
 * 返回值全部是「人话单位」（小时/字数），不是毫秒 —— 调用方拿到就能直接拼进句子。
 */
export function zoneRuleFacts() {
  return {
    /** 当下：几小时后过期 */
    presentHours: Math.round(PRESENT_TTL_MS / (60 * 60 * 1000)),
    /** 余温：一条最多几个字 */
    momentMaxLen: MOMENT_MAX_LEN,
    /** 各区每轮几条 */
    limits: { ...ZONE_LIMITS },
  };
}

/**
 * 一条钩子属于哪个区。
 *
 * 新数据直接读 `zone`；老数据只认一种：`track=milestone` → 余温
 * （2026-11-06 定，里程碑并进余温）。
 *
 * 返回 null 表示「这条不属于任何区」，调用方应当把它排除在注入与检索之外。
 * 2026-11-15 之后，日记/近况/待办的老条目全部落到这里 —— 它们不再有抽屉。
 */
export function zoneOf(ep) {
  if (!ep) return null;
  if (ZONES.includes(ep.zone)) return ep.zone;
  if (String(ep.track ?? '') === 'milestone') return 'moment';
  return null;
}

/** 便签是否已经过去。 */
export function presentExpired(ep, now = Date.now()) {
  const at = Number(ep?.at) || 0;
  const until = Number(ep?.expiresAt) > 0 ? Number(ep.expiresAt) : at + PRESENT_TTL_MS;
  return now > until;
}

// ── 有效期（双时态的第二根轴，2026-11-06）──────────────────────────
//
// 和上面的「寿命」是**两件事**，别弄混：
//   寿命  → 这条记录还该不该占上下文（4 小时），过期就看不见。
//   有效期 → 这条**事实还成不成立**。过期了不消失，留在原地打〔已过时〕，
//           因为「他这周在出差」下周虽然不对了，但它解释了过去，也有用。
//
// 只认显式的 validUntil。**不拿「多久没动」硬猜失效** ——
// 那是寿命的活，猜错会把好记录标死。

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 把 `2026-11-07` / ISO 串 / 时间戳解析成毫秒。
 *
 * 只给日期时按**当天 23:59:59.999（本地）**算 —— 「有效到 7 号」的意思是 7 号那天还算数。
 * 注意不能 `new Date('2026-11-07')`：那按 UTC 解析，在东八区会提前 8 小时失效。
 */
export function parseValidUntil(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const s = String(value).trim();
  if (s === '') return 0;
  const m = DATE_ONLY.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
    return Number.isNaN(d.getTime()) ? 0 : d.getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

/** 显式有效期；0 表示「没设，不判定失效」。 */
export function validUntilOf(ep) {
  return Number(ep?.validUntil) > 0 ? Number(ep.validUntil) : 0;
}

/**
 * 这条事实是不是已经失效（墓碑态：还在，但别再当现在用）。
 *
 * 只认显式 `validUntil`。以前这里还接了一条「惦记太久没做也算失效」，
 * 待办区取消后那条规矩没有了载体 —— 它属于「待办」，而待办已经搬回档案里。
 */
export function factExpired(ep, now = Date.now()) {
  const until = validUntilOf(ep);
  if (until > 0) return now > until;
  return false;
}

/**
 * 这条钩子**现在还该不该参与注入和检索**。
 *
 * 三道判据，缺一个就会出现「它明明已经过去了还在冒头」：
 *   · 分区已废（`zoneOf` 为 null）—— 日记 / 近况 / 待办的老条目都在这里；
 *   · 已经收工（`open === false`）—— 转存完的便签不该再当「此刻」，
 *     它已经进了档案，再注入一遍就是同一件事说两遍；
 *   · 当下过期 —— 4 小时之后的事不叫「刚才」。
 *
 * 余温不受「过期」影响：它不是便签。
 */
export function isLive(ep, now = Date.now()) {
  const zone = zoneOf(ep);
  if (zone === null) return false;
  if (ep?.open === false) return false;
  if (zone === 'present') return !presentExpired(ep, now);
  return true;
}

/**
 * 这条现在该不该进注入。
 *
 * 余温永远 false —— 它不是「没到时间」，是**设计上就不注入**。
 */
export function injectable(ep, now = Date.now()) {
  // 收工 / 过期 / 废区，判据统一走 isLive，别在三个地方各写一半。
  if (!isLive(ep, now)) return false;
  return zoneOf(ep) === 'present';
}

/**
 * 注入排序：承诺先（`不可淡` 是誓言，不该被普通条目挤掉），
 * 然后已经失效的排最末（墓碑：它值得被看见一次好纠正，但预算该先给还成立的事实），
 * 再按「跨度越久越靠前」，最后**同一档里最新的在前**。
 *
 * ★ 2026-11-26 修的是最后一档。以前同天了就返回 0，排序于是保持文件追加顺序
 * （最老的在前），而注入只取前 2 条 —— 结果「当下」里永远是**最老的两条**，
 * 刚说「我去吃饭了」反而被挤掉。这不是丢数据，是丢了「此刻」。
 */
export function compareForInjection(a, b) {
  const sa = a?.sticky === true ? 0 : 1;
  const sb = b?.sticky === true ? 0 : 1;
  if (sa !== sb) return sa - sb;
  const expired = (e) => (factExpired(e) ? 1 : 0);
  const ea = expired(a);
  const eb = expired(b);
  if (ea !== eb) return ea - eb;
  // daysSince 在 foldEpisode 之后挂在 `state` 上；也兼容调用方直接放在顶层的情况。
  const age = (e) => Number(e?.daysSince ?? e?.state?.daysSince) || 0;
  const ga = age(a);
  const gb = age(b);
  if (ga !== gb) return gb - ga;
  // 同一档：最新被记下的那条在前（`at` 是记录时刻，再巩固也不变）。
  return atOf(b) - atOf(a);
}

// ── 时间备注（2026-11-08）──────────────────────────────────────────
//
// 两个区都带时间，但不是同一种时间。主人定的口径：
//
//   当下  → **多久以前**。跨夜不许报「613 分钟前」，要报「昨晚十一点多」。
//   余温  → **模糊时间感**（见 fuzz.js 的 fuzzyWhen），不显示日期。
//
// 取字段的铁律：用 `at`（这条**被记下**的那一刻）。
//   · 不用 `day` —— 那是文件归属日，跨零点写的条会挂到第二天头上。
//   · 不用 `lastTouchedAt` —— 检索一次就刷新，永远显年轻。
//   · `at` 在再巩固时不变（store.appendEpisode 只在缺失时兜底），所以它是稳的锚。

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

/**
 * 这条**被记下**的时刻。
 *
 * 首选 `at`。没有 at 的老条目退到 `day`（按当天中午算 —— 中午不会跨日，
 * 至少不会像零点那样把「昨晚」串成「今天」），最后才是 lastTouchedAt。
 * 有 at 就绝不看 day：`day` 是文件归属日，跨零点写的条会挂错天。
 */
export function atOf(ep) {
  const at = Number(ep?.at) || 0;
  if (at > 0) return at;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ep?.day ?? ''));
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0).getTime();
  return Number(ep?.lastTouchedAt) || 0;
}

/** 本地日历日差：b 比 a 晚几天（跨零点算一天）。 */
export function dayGap(a, b) {
  const d1 = new Date(Number(a) || 0);
  const d2 = new Date(Number(b) || 0);
  const u1 = Date.UTC(d1.getFullYear(), d1.getMonth(), d1.getDate());
  const u2 = Date.UTC(d2.getFullYear(), d2.getMonth(), d2.getDate());
  return Math.round((u2 - u1) / DAY);
}

/** 一天里的时段。 */
export function partOfDay(hour) {
  const h = Number(hour) || 0;
  if (h < 5) return '凌晨';
  if (h < 9) return '早上';
  if (h < 11) return '上午';
  if (h < 13) return '中午';
  if (h < 17) return '下午';
  if (h < 19) return '傍晚';
  if (h < 23) return '晚上';
  return '深夜';
}

/** 十二小时制的「点」，带「多」的语气：23 → 十一点多。 */
export function clockWord(ms) {
  const h = new Date(Number(ms) || 0).getHours();
  const h12 = ((h + 11) % 12) + 1;
  return `${CN_NUM[h12]}点多`;
}

/**
 * 日期怎么说：今天 / 昨天 / 前天 / 10-31（跨年补年份）。
 *
 * 未来时间（dueAt）也走这里：日差算不出正数时只给「M-D」。
 */
export function dateWord(ts, now = Date.now()) {
  const t = Number(ts) || 0;
  if (t <= 0) return '';
  const gap = dayGap(t, now);
  if (gap === 0) return '今天';
  if (gap === 1) return '昨天';
  if (gap === 2) return '前天';
  const d = new Date(t);
  const md = `${d.getMonth() + 1}-${d.getDate()}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return sameYear ? md : `${d.getFullYear()}-${md}`;
}

/** 当下：多久以前。超一小时先报相对，跨了零点就报「昨晚十一点多」。 */
export function presentNote(ep, now = Date.now()) {
  const at = atOf(ep);
  if (at <= 0) return '';
  const mins = Math.max(0, Math.round((now - at) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const gap = dayGap(at, now);
  if (gap === 0) {
    const hours = Math.floor(mins / 60);
    return hours <= 5 ? `${hours} 小时前` : `今天${partOfDay(new Date(at).getHours())}`;
  }
  if (gap === 1) {
    const part = partOfDay(new Date(at).getHours());
    return part === '晚上' || part === '深夜' ? `昨晚${clockWord(at)}` : `昨天${part}${clockWord(at)}`;
  }
  if (gap === 2) return `前天${partOfDay(new Date(at).getHours())}`;
  return `${dateWord(at, now)} ${partOfDay(new Date(at).getHours())}`;
}

/**
 * 一条钩子现在该带什么时间备注（注入里用）。
 *
 * 余温返回空串 —— 它的时间感在模糊层（fuzz.js），不走这里。
 */
export function timeNoteOf(ep, now = Date.now()) {
  const zone = zoneOf(ep);
  if (zone === 'present') return presentNote(ep, now);
  return '';
}

/** 一条钩子该显示成什么样的小标签（注入里用）。 */
export function tagOf(ep, now = Date.now()) {
  const zone = zoneOf(ep);
  // 余温本来就不注入；它是「那一刻的氛围」，不该被日期打成过时。
  if (zone === 'moment') return '';
  // 墓碑优先于其它标签 —— 一条已经失效的事实，先说「它不对了」，别让人当现在用。
  if (factExpired(ep, now)) return '〔已过时〕';
  return timeNoteOf(ep, now);
}
