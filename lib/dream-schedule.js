/**
 * 做梦的排期：**只回答「到点了没有」**，不负责做梦。
 *
 * ── 为什么不自己调模型 ──
 *
 * 宿主到点就调一次模型去整理，等于多了一个不受监督的写者 ——
 * 铁律（单一写者 + 提案制）当场破。所以这里只算一个布尔值，
 * 把它塞进注入里；真正做梦发生在**我的回合**，产出仍然是提案。
 *
 * 代价是「到点」和「真做」之间可能隔几个小时。一周一次的整理，不急。
 *
 * ── 两个门槛 ──
 *
 * 1. 距上一场梦 >= everyDays 天；
 * 2. 已经过了当天的 atHour 点（默认凌晨 4 点，那会儿没人说话，正好闭馆）。
 *
 * 另外库里东西太少就不提醒 —— 新装第一次就弹「该做梦了」是噪音。
 */
export const DREAM_DEFAULTS = { dreamEnabled: false, dreamEveryDays: 7, dreamAtHour: 4 };

const DAY = 86400000;

const int = (v, def, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
};

/**
 * 现在该不该做梦。
 *
 * @param {object} settings
 * @param {{lastAt?:number, now?:number, docs?:number}} input
 * @returns {{due:boolean, reason:string, nextAt?:number, waitDays?:number, lastAt?:number}}
 */
export function dreamDueAt(settings, { lastAt = 0, now = Date.now(), docs = 0 } = {}) {
  if (!settings?.dreamEnabled) return { due: false, reason: 'disabled' };

  const everyDays = int(settings.dreamEveryDays, DREAM_DEFAULTS.dreamEveryDays, 1, 90);
  const atHour = int(settings.dreamAtHour, DREAM_DEFAULTS.dreamAtHour, 0, 23);

  // 库太空的时候提醒没有意义：扫一遍什么也挑不出来。
  if (Number(docs) < 5) return { due: false, reason: 'not-enough-content' };

  const since = Number(lastAt) > 0 ? now - Number(lastAt) : Infinity;
  if (since < everyDays * DAY) {
    const nextAt = Number(lastAt) + everyDays * DAY;
    return {
      due: false,
      reason: 'too-soon',
      nextAt,
      waitDays: Math.max(1, Math.ceil((nextAt - now) / DAY)),
    };
  }

  // 到日子了，但还没到钟点：今晚过了 4 点再说。
  const today = new Date(now);
  today.setHours(atHour, 0, 0, 0);
  if (now < today.getTime()) return { due: false, reason: 'before-hour', nextAt: today.getTime() };

  return { due: true, reason: 'due', lastAt: Number(lastAt) || 0 };
}

/**
 * 到点时注入的那一段。**这段就是梦的说明书**，所以它只在到点那几天出现。
 *
 * ── 为什么把流程放这儿，而不是常驻在工具描述里 ──
 *
 * 一周做一次梦，工具描述却每轮都要付钱。按需注入才是对的：
 * 代码知道「到点了」，就把正文递到眼前；平时一个字都不发。
 *
 * 有人主动喊「做个梦」的时候没有这段 —— 那个场景由 `scan` 的返回值补上，
 * 反正无论如何都得先 scan，方法跟着结果走正好。
 */
export function renderDreamNudge(state) {
  if (!state?.due) return '';
  const last = Number(state.lastAt) || 0;
  const since = last > 0 ? `上一场梦在 ${Math.floor((Date.now() - last) / DAY)} 天前` : '还没做过梦';
  return [
    '# 该做梦了',
    `${since}。挑个空档扫一遍：\`forever_dream action=scan\`（只读，不动任何东西）。`,
    '两步：scan 出线索 → 挑最值钱的 3~5 条，`action=propose` 写成提案。',
    '· body 是**成品**（改完那句话），不是「我打算怎么改」。',
    '· 检测器只给线索，判断是你的：它说错了就 `action=skip` 记一句为什么不提。',
    '· **梦里不许改任何东西** —— 写入只走对方点「确定」。',
    '· 提多了对方不会审，等于没提；没发现也可交差。',
    '',
    '七个检测器各管一件事（报告里每个都会说「扫了多少、报了多少」）：',
    '· stale-episode  钩子里还写着「明天/下周」这种相对时间',
    '· dead-route     这篇档案的触发词一次都没被撞过',
    '· route-conflict 两篇抢同一个触发词，后写的那条静默失效',
    '· duplicate-doc  两篇讲的是同一件事',
    '· contract-echo  L1 里这句话，在功能说明里已经有主了',
    '· dead-assertion **档案里提到的本插件工具名 / 文件名，源码里还有没有**（这条最该看：它抓的是「曾经是真的、现在不是了」）',
    '· orphan-hook    钩子和它指向的档案脱节了',
    '不做也不会坏，只是库会慢慢积灰。',
  ].join('\n');
}