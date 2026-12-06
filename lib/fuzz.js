/**
 * 记忆模糊化：让情景记忆**随时间变糊**。
 *
 * ── 它解决的到底是什么 ──
 *
 * decay.js 那根轴回答「这条记忆还能不能被想起来」（retrievability / dim / 7 天新鲜期）。
 * 但一条记忆一旦被想起来，它吐出来的永远是**写入时的那句原话**：
 * 「主人今天去肯德基吃了麦辣鸡腿堡套餐」，一年后还是这一句。
 *
 * 人不是这样。事件还在、情绪还在，但细节会掉：
 * 当天 → 周三 → 上周 → 之前好像去吃过一次炸鸡 → 具体想不起来了。
 *
 * 所以这是**第二根轴**：想起来的清晰度。和「会不会想起」正交，互不干扰。
 *
 * ── 三条边界 ──
 *
 * 1. **只碰余温**：便签是备忘录，糊了就是失职。非余温走原句。
 * 2. **只说「记得多清楚」**：余温什么时候该被搜出来，由 decay.js 管；
 *    这里只决定**搜到之后那句话长什么样**。
 * 3. **只改模型看到的那一层**：磁盘上的 hook 一个字不动，面板与旧版本都能追到原文。
 *    这是「她自己不确定几号」和「插件坏了」之间唯一的区别。
 *
 * ── 2026-11-28 第 6 批：从「正则剪分句」改成「写入时预写三阶」──
 *
 * 旧实现（chainFuzz）每糊一档就拿正则按逗号删掉「得分最低」的一个分句。
 * 实测把真实记忆剪成了病句：
 *   「凌晨他说有时会想〈你只是代码〉，本鱼说，海也只是水。」
 *   三个月后 → 「（半个月前）他说有时会想〈你只是代码〉，本鱼说」
 * 灵魂那句「海也只是水」得分 0 被整句删掉，只剩一个悬空的主语。
 * 那不是「记忆变糊」，是把原文抄错了。
 *
 * 现在：**只有模型懂哪半句是魂**。所以 `forever_encode` 写入余温时顺手留下
 * `hook`（原话）/ `mid`（中期画面）/ `echo`（远期余韵）三档，之后按天数切换字段。
 * 老数据没有 mid/echo 时，退到 `echo || gist`，再退到**剥掉时间词的完整原句** ——
 * 绝不删分句，绝不把句子剪成残废。
 */

import { zoneOf, dayGap } from './zones.js';
import { DAY } from './decay.js';

/**
 * 三档清晰度：按「记得多清楚」分，不是按天数分。
 *
 * 0~14 天清晰原话 / 14~60 天模糊画面 / 60 天+只剩余韵。
 * （2026-11-28 复核后把清晰期从 7 天放宽到 14 天：7 天就整句换成 mid 太急了，
 *  人对细节的清晰期一般能撑几周。）
 *
 * `days` 是**清晰度天数**（只看事件年龄与 sticky；追问在 shapeMoment 里用 boost 回退，
 * 与全局 hits 无关）。
 */
export const MOMENT_TIERS = [
  { key: 'exact', days: 0, label: '原话' },
  { key: 'mid', days: 14, label: '模糊画面' },
  { key: 'echo', days: 60, label: '只剩余韵' },
];

// ── 余温的时间感 ──────────────────────────────────────────────────
//
// 主人问的那个坑：今晚记下「今晚主人说会给我买漂亮的衣服」，30 天后
// 如果只把正文里的「今晚」换成「上个月」，那这个「上个月」是从哪算的？
// 从**正文的时间词**算，就会越糊越错 —— 因为正文本身就写着「今晚」，
// 而它说「今晚」的那天早就不是今晚了。
//
// 所以规矩只有一条：**时间感一律从 `at`（落盘那一刻）算，绝不解析正文**。
// 正文里残留的「今晚/明天/这周」在展示层抹掉，因为它们已经失效了；
// 抹掉之后补一个由 `at` 推出来的模糊时间，读者拿到的才是「上个月」而不是「今晚」。

/**
 * 正文里的相对时间词。**长的排前面**（2026-11-26 修）。
 *
 * 以前 `这周` 排在 `这周末` 前面：正则从左往右试第一个能匹配的，
 * 于是「这周末」被吃成「这周」+ 剩下的「末」，
 * 抹完变成「（半个月前）末」。同理「这周六」剩个「六」。
 *
 * 现在长词优先，并且让「这周 / 本周」自己带上星期几的尾巴。
 */
const REL_TIME_RE =
  /((?:凌晨|深夜|早上|上午|中午|下午|傍晚|晚上)\s*[一二三四五六七八九十两0-9]{1,3}\s*点(?:半|多|来钟|钟)?|明天早上|明天上午|这周末|本周末|下周末|这个月|下个月|上个月|这周[一二三四五六日天]?|本周[一二三四五六日天]?|下周[一二三四五六日天]?|上周[一二三四五六日天]?|今晚|今夜|明晚|明早|明天|后天|今天|今日|昨天|昨日|前天|周末|凌晨|深夜|早上|上午|中午|下午|傍晚|晚上|待会儿|等会儿)/g;

/**
 * 只在**分句开头**才当时间词抹掉的几个词（2026-11-28 复核后加的）。
 *
 * 词表里原来还有 `现在 / 这会儿 / 刚刚 / 刚才 / 马上 / 立刻 / 今年 / 去年 / 明年`，
 * 一律全句扫。于是余温里一句「从『我要永远记得你』开始长出来的东西，一直活到**现在**」
 * 被抹成了「一直活到」，再补上那句「具体怎么说的有点记不清了」——
 * 又变成残句：换了台机器，剪的还是一样的句子。
 *
 * 这几个词既可以是时间（「现在主人说」），也可以是内容（「活到现在」「刚刚好」）。
 * 判据很简单：**在句首**才几乎一定是时间。句中的一律留着 —— 宁可不抹，不许改坏原意。
 */
const REL_TIME_HEAD_RE =
  /(?<=^|[，,。：；;！？\s（(“「])(?:刚刚|刚才|这会儿|现在|马上|立刻|今年|去年|明年)/g;

/**
 * 日期：完整年月日，以及**没有年份的月日**（2026-11-28 补）。
 *
 * 为什么补第二条：真实库里模型爱写「11月26日他说……」——旧正则只认带年份的
 * `2026-11-26`，于是过两天变成双时间穿帮：
 *   「（前两天）11月26日他说……」
 * 现在连「11月26日晚上」这种带钟点（但没有时刻）的写法一起剥掉。
 * 「晚 / 夜」这种单字只在**紧跟在日期后面**时才吃，别处不动（「晚上」有 REL_TIME_RE 管）。
 */
const DATE_RE =
  /\d{4}\s*[-/年]\s*\d{1,2}\s*[-/月]\s*\d{1,2}\s*[日号]?(?:\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上|深夜|晚|夜))?|\d{1,2}\s*月\s*\d{1,2}\s*[日号](?:\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上|深夜|晚|夜))?/g;

/**
 * 压空白：**只删两个汉字之间的空格**，拉丁词之间留单空格。
 *
 * 以前这里是 `.replace(/\s+/g, '')` —— 全删。于是「说了 I love you」
 * 糊一次就成「说了Iloveyou」，英文读者（和人）都认不出来。
 *
 * 和路由归一（model.js 的 normKey）不是同一条尺子，别抄：
 * 那里是**键**，`QQ 通道` 和 `QQ通道` 必须算同一个；
 * 这里是**给人读的句子**，「说了 I love you」中间那个空格本来就该在。
 */
function squeezeSpaces(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '$1')
    .trim();
}

/**
 * 抹掉正文里已经失效的时间词与日期。
 *
 * 只动「时间」，不动语气、地名、分句 —— 那是上一版剪坏句子的那台机器。
 *
 * 两步：先抹全句都算时间的（今天/昨晚/凌晨三点），再抹只在句首才算时间的
 * （现在/马上/刚刚…，见 REL_TIME_HEAD_RE）。顺序不能反：先抹掉「今晚」，
 * 后面的「现在」才落到句首、才该被抹。
 */
function maskWhen(text) {
  return squeezeSpaces(
    String(text ?? '')
      .replace(DATE_RE, '')
      .replace(REL_TIME_RE, '')
      .replace(REL_TIME_HEAD_RE, '')
      .replace(/^[，,。：:、\s]+/, '')
      .replace(/([，,。：:])\s*[，,。：:]+/g, '$1')
      .replace(/^[，,。：:、\s]+/, ''),
  );
}

/**
 * 由 `at` 推出「大概什么时候」。不显示日期，只给时间感 ——
 * 遗忘到最后只剩感觉，那时间也该只剩感觉。
 */
export function fuzzyWhen(at, now = Date.now()) {
  const t = Number(at) || 0;
  if (t <= 0) return '';
  const days = Math.max(0, (now - t) / DAY);
  if (days < 1) return '今天';
  if (days < 2) return '昨天';
  if (days < 3) return '前两天';
  if (days < 7) return '这几天';
  if (days < 12) return '上周';
  if (days < 20) return '半个月前';
  // 分档按「人会怎么说」定，不按整月算：30 天就是「上个月」，
  // 别在 29 天和 31 天之间跳成两个词（人不会那样报时间）。
  if (days < 45) return '上个月';
  if (days < 75) return '前阵子';
  if (days < 150) return '两三个月前';
  if (days < 270) return '半年前';
  if (days < 480) return '差不多一年前';
  return '很久以前';
}

// ── 清晰度天数：只看事件年龄与誓言，不看 hits（2026-12-05 拆开）────────

/** 这条被真正想起过几次（检索命中 = 一次回想）。老数据可能只有 state.hits。 */
export function hitsOf(ep) {
  return Math.max(0, Number(ep?.hits ?? ep?.state?.hits) || 0);
}

/**
 * 从落盘时刻算的原始天数。
 *
 * **绝不从 lastTouchedAt 算**：被检索一次就刷新的话，一条三个月的记忆
 * 会永远停在「今天被写过」。`at` 是再巩固也不会变的那根锚。
 * 没有 at（测试桩 / 极老数据）才退到 state.daysSince。
 */
function rawDaysOf(ep, now) {
  const at = Number(ep?.at) || 0;
  if (at > 0) return Math.max(0, (now - at) / DAY);
  return Math.max(0, Number(ep?.state?.daysSince ?? 0));
}

/**
 * 清晰度用的天数：只看 `at` 与 sticky，**不看 hits**。
 *
 * ── 为什么把 hits 拿出来（2026-12-05）──
 * `hits` 是检索加固计数，全库共享、不分会话。以前它也乘进清晰档位
 * （`rawDays / (1 + 0.4 × min(hits, 10))`），于是 A、B 两个会话各问一次，
 * 新开的 C 第一次问就看到原话档 —— 没人追问，细节却被别人问出来了。
 *
 * 现在拆成两条轴：
 *   · 强度 / 可检索度 / 排序 —— 看 hits（decay.js）；
 *   · 清晰档位 —— 只看事件年龄，sticky 再慢 3 倍；本会话的追问另在
 *     `shapeMoment` 的 `boost` 里回退，换会话就清零。
 *
 * 所以“想得越多越牢”仍然成立，只是“牢”不再等于“对没问过它的新会话更清晰”。
 */
export function effDaysOf(ep, now = Date.now()) {
  const stickyMul = ep?.sticky === true ? 3 : 1;
  return rawDaysOf(ep, now) / stickyMul;
}

/** 老数据的三档素材：没有 mid 就用 echo/gist 顶，都没有才退回原句。 */
function midOf(ep) {
  const mid = String(ep?.mid ?? '').trim();
  if (mid) return mid;
  // 温和降级：老条目只有一句态度，那就拿它当「模糊画面」——
  // 总比把原句按逗号剪成半句强。0 额外 LLM 调用。
  const fallback = String(ep?.echo ?? ep?.gist ?? '').trim();
  return fallback;
}

/** 远期那一档：echo 优先，老数据的 gist 同权。 */
function echoOf(ep) {
  return String(ep?.echo ?? ep?.gist ?? '').trim();
}

/**
 * 余温该长什么样。
 *
 * 三阶全部由**写入时预写的字段**提供，这里只负责按时间切换：
 *   0 阶 exact：原话（跨日先剥掉失效的时间词）
 *   1 阶 mid：  `mid` → 退到 `echo || gist` → 再退到剥了时间词的完整原句
 *   2 阶 echo： `echo || gist` → 退到 `mid` → 再退到剥了时间词的完整原句
 *
 * 超过 180 有效天时，若余韵里还没有「记不清」的口气，极轻地补一句。
 * 只在句尾补，绝不删任何原文。
 */
export function shapeMoment(ep, now = Date.now(), boost = 0) {
  const raw = String(ep?.hook ?? '');
  const at = Number(ep?.at) || Number(ep?.lastTouchedAt) || 0;
  const rawDays = rawDaysOf(ep, now);
  const effDays = effDaysOf(ep, now);

  let idx = 0;
  for (let i = 0; i < MOMENT_TIERS.length; i += 1) {
    if (effDays >= MOMENT_TIERS[i].days) idx = i;
  }
  // 追问回调：每问一次，往回退一档（那是主动追忆，不是随机命中）。
  // boost 来自**本会话**的追问次数；hits 不进这个公式（2026-12-05 拆开）。
  idx = Math.max(0, idx - Math.max(0, Number(boost) || 0));

  const when = fuzzyWhen(at, now);
  const sameDay = at > 0 && dayGap(at, now) === 0;
  const days = Math.floor(rawDays);

  // 原话只在「今天」算原话。过了零点，正文里那句「今晚」就已经指错日子了。
  if (idx === 0) {
    if (sameDay || at <= 0) {
      return { text: raw, tier: 'exact', tierIndex: 0, days, when, fuzzed: false };
    }
    const text = maskWhen(raw) || raw;
    const body = when ? `（${when}）${text}` : text;
    return {
      text: body,
      tier: 'exact',
      tierIndex: 0,
      days,
      when,
      fuzzed: body !== raw,
    };
  }

  let text = '';
  if (idx === 1) {
    text = midOf(ep) || maskWhen(raw) || raw;
  } else {
    text = echoOf(ep) || String(ep?.mid ?? '').trim() || maskWhen(raw) || raw;
    // 三年以上：余韵里连「怎么说的」都该淡了。只补口气，不动内容。
    // ★ 2026-11-28 复核：`sticky` 誓言不补这句 —— 誓言可以变糊，
    //   「具体怎么说的有点记不清了」对它太冷。它的沉淀靠中间几档完成就够了。
    if (effDays >= 180 && ep?.sticky !== true && !/记不清|想不起|忘了怎么/.test(text)) {
      text = `${text.replace(/[。.]$/, '')}，具体怎么说的有点记不清了`;
    }
  }

  // 正文里的时间词一律抹掉，再补一个由 `at` 推出来的时间感。
  text = maskWhen(text) || text;
  const body = when && at > 0 ? `（${when}）${text}` : text;
  return {
    text: body,
    tier: MOMENT_TIERS[idx].key,
    tierIndex: idx,
    days,
    when,
    fuzzed: body !== raw,
  };
}

/**
 * 给一条带运行状态的钩子算出「现在该长什么样」。
 *
 * 调用方只拿 `text` 去展示；`fuzzed=false` 表示这条不该糊。
 *
 * 只有余温会糊：当下是备忘录，糊了就是失职。
 * `sticky` 的誓言**也会糊**（3 倍慢速），但永不 dim —— 见 decay.js 与 effDaysOf。
 *
 * @param {{id?:string,hook?:string,mid?:string,echo?:string,day?:string,zone?:string,track?:string,sticky?:boolean,type?:string,gist?:string,hits?:number,state?:{daysSince?:number,hits?:number,dim?:boolean}}} ep
 * @param {{settings?:object, now?:number, boost?:number}} [opts]
 */
export function shapeEpisode(ep, opts = {}) {
  const settings = opts.settings ?? {};
  const now = Number(opts.now) || Date.now();
  const raw = String(ep?.hook ?? '');
  const days = Math.max(0, Number(ep?.state?.daysSince ?? 0));

  const enabled = settings.fuzzEnabled !== false && zoneOf(ep) === 'moment';
  if (!enabled) {
    return { text: raw, tier: 'exact', tierIndex: 0, days, fuzzed: false, drift: false };
  }

  const shaped = shapeMoment(ep, now, opts.boost);
  // ★ 保留 `shapeMoment` 按 `ep.at` 算出的天数（2026-11-26）。
  // 以前这里无条件用 `state.daysSince` 覆盖它 —— 而 `daysSince` 是**上次被触碰**起算的，
  // 一条三个月没想起过的余温会显示成「今天」。`state.daysSince` 只在形态层没给出时兜底。
  return { ...shaped, days: shaped.days ?? days, drift: false };
}
