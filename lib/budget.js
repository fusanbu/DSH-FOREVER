/**
 * 检索预算：一回合最多查几次、查过什么、medium 档吃了多少。
 *
 * ── 为什么要它 ──
 *
 * `forever_search` 一次是 1~2ms 本地扫描，但**结果是要进上下文的**。模型连刷五次、
 * 每次捞五六篇摘要加摘录，一轮的预算就被吃掉小半。mnemon 那边一轮只给 2 次
 * Recall，超了直接返回一段明确解释 —— 这里给 4 次（我们检索更便宜），但一样要设上限。
 *
 * ── 额度按「轮」给（2026-11-26 修）──
 *
 * 闸门拦的是「模型这一轮里连刷检索」，不是「这台机器今天用了几次」。所以
 * 新的一轮一开始（`noteTurn` 看到轮次编号变了）就把 calls / medium 清零。
 *
 * 为什么不是收到 `agent/inbox/claimed` 就清：同一轮里消息可能被 claim 多次
 * （用户连发几条），按事件清等于连发两条白送一轮额度。所以只认「编号变了」。
 *
 * `replays`（同词回放）反过来**按窗口**留：同一个窗口里查过的词，下一轮再问
 * 还是回放、不扣次数 —— 除非这期间有人写入了新记忆，旧答案就不算数了。
 * 写入是跨窗口共享的（QQ、面板、另一个窗口都算），所以 `clearReplays()` 清的是
 * **所有窗口**的回放表，不是当前这一个。
 * 回放 key 还带检索范围（layers 排序后）和条数：窄查的结果不能拿去顶宽查。
 *
 * ── 为什么不落盘 ──
 *
 * 预算和回放表都是**进程内**的东西，进程重启就该清零。写文件反而会带来
 * 「昨天查过算不算」这种说不清的问题。所以纯内存，插件重载即归零。
 *
 * ── 空结果为什么要分三种 ──
 *
 * 这是 mnemon 最值得抄的一处设计。「没查到」和「没查」在模型眼里长得一模一样，
 * 于是它会把「预算已关」误读成「不存在」，然后开始编。
 * 所以本模块把 allEmpty 拆成：
 *   miss      —— 真的查了，什么都没匹配到
 *   budget    —— 预算已关，这次**没查**
 *   replay    —— 这个查询本回合查过了，**回放了上次的结果**，没有再查
 */
import { normKey } from './model.js';

/** 一场会话最多留多少条回执事件。它是「本回合记忆栏」的数据源，不是审计日志。 */
const MAX_EVENTS = 40;

/** 一场会话留几份预取清单（够回看最近几轮就行）。 */
const MAX_PREFETCH = 20;

/**
 * 一场会话留几轮的起止窗口（够回看最近几轮就行）。
 *
 * 为什么必须留：回合装饰槽只给**轮次编号**，不给开始时间；而工具事件只带
 * 「什么时候落的账」，不带轮次号。两边唯一的共同坐标就是时间 ——
 * 所以在宿主宣告「第 N 轮开始 / 结束」那一刻记个窗口，查询时用窗口把事件圈出来。
 *
 * 不留它的后果（2026-11-06 主人报的「旧的回合也显示最新这一轮」）：
 * 所有历史回合的 `since` 都退回「现在 - 2 分钟」，最近的那批账被一圈圈重复端走。
 */
const MAX_TURNS = 40;

/**
 * 预取比 turn 的 claim 早几百毫秒到几秒是正常的（它是在消息进收件箱那一刻算的），
 * 所以按窗口圈事件时，起点往前放宽这么多。
 */
const TURN_LEAD_MS = 5000;

/**
 * 预取清单归属到哪一轮的判定窗口。
 *
 * 预取是在**用户消息进收件箱**那一刻算的，而 turn 的开始时间就是那前后 ——
 * 前后差几百毫秒到几秒都正常。早先写成 `at >= since`，结果预取永远略早于 turnStart，
 * 一条都显示不出来。所以改成「离 turnStart 最近且在这个窗口内」。
 */
const PREFETCH_WINDOW_MS = 120000;

/**
 * 把宿主的 turn 归一成字符串编号。
 *
 * 宿主递给前端的 `turn` 是 TurnLocation 对象，递给生命周期事件的是数字 ——
 * 直接 `String(turn)` 会把对象变成 `[object Object]`，于是**所有轮次共用一个窗口**，
 * 表现和「窗口没记上」一模一样。所以两端都先剥一层。
 */
function turnIdOf(turn) {
  if (turn === undefined || turn === null) return null;
  if (typeof turn === 'object') {
    const v = turn.turn ?? turn.id ?? turn.no ?? turn.index;
    return v === undefined || v === null || v === '' ? null : String(v);
  }
  return String(turn);
}

/** 一场会话的检索账本。 */
export class SearchLedger {
  constructor() {
    /** 会话 id → { calls, medium, replays, events, at } */
    this.sessions = new Map();
    /**
     * turn 编号 → { sid, at }。
     *
     * 为什么需要：`agent/turn-stopping` 的 payload 只有 `{ turn, signal }`，
     * **没有 agent**。早先直接拿 `payload?.agent?.id` 当 sessionId，于是终点全写进
     * `(no-session)` 桶，真正的窗口永远 end=0、右边界放开到「现在」——
     * 每个历史回合都圈到之后所有事件（2026-11-08 主人又报「所有回合显示一样」）。
     * 这里按 turn 反查起点记下的会话。
     */
    this.turnSessions = new Map();
  }

  static key(sessionId) {
    return String(sessionId ?? '') || '(no-session)';
  }

  /**
   * 取（或建）一场会话的账本。
   * 顺手做个上限：超过 200 场会话就把最老的清掉，免得长跑进程里无限涨。
   */
  bucket(sessionId) {
    const key = SearchLedger.key(sessionId);
    let b = this.sessions.get(key);
    if (!b) {
      b = {
        calls: 0,
        medium: 0,
        // 上一个轮次的编号。额度按轮清，判断依据就是它变没变（见 noteTurn）。
        lastTurn: null,
        replays: new Map(),
        events: [],
        prefetches: [],
        turns: [],
        asks: new Map(),
        at: Date.now(),
      };
      this.sessions.set(key, b);
      if (this.sessions.size > 200) {
        const oldest = [...this.sessions.entries()].sort((x, y) => x[1].at - y[1].at)[0];
        if (oldest) this.sessions.delete(oldest[0]);
      }
    }
    return b;
  }

  /**
   * 记一条「这一轮动过记忆」。
   *
   * 这是给「回合记忆栏」用的：用户在对话里看不见记忆在工作，记忆系统就约等于不存在。
   * 事件只留最近 {@link MAX_EVENTS} 条 —— 它是回执不是审计日志，久了没人看。
   *
   * @param {string|undefined} sessionId
   * @param {'search'|'read'|'encode'|'consolidate'|'habit'} kind
   * @param {{label:string, detail?:string, rel?:string}} info
   */
  note(sessionId, kind, info) {
    const b = this.bucket(sessionId);
    b.at = Date.now();
    b.events.push({ at: b.at, kind, label: String(info?.label ?? ''), detail: String(info?.detail ?? ''), rel: info?.rel ?? null });
    if (b.events.length > MAX_EVENTS) b.events.splice(0, b.events.length - MAX_EVENTS);
    // 预取之后我真的去读了那篇 —— 标记一下，前端据此把它从「没用到」换成高亮。
    // 只标**最近那一份**：它是当前这轮的清单，往前翻的历史轮次不该被后来的读取点亮。
    if (kind === 'read' && info?.rel) {
      const latest = b.prefetches[b.prefetches.length - 1];
      if (latest) {
        const hit = latest.items.find((it) => it.rel === info.rel);
        if (hit && !latest.used.includes(hit.rel)) latest.used.push(hit.rel);
      }
    }
  }

  /**
   * 记下「这一轮系统递到我面前的是哪几篇」。
   *
   * 它和 events 分开存：events 是**我做了什么**，这份是**系统给了什么**。
   * 混在一起会让回执读起来像「我也检索了」，而预取是我没主动做过的事。
   */
  prefetchNote(sessionId, items, via) {
    const b = this.bucket(sessionId);
    const rec = {
      at: Date.now(),
      via: via ?? null,
      items: (Array.isArray(items) ? items : []).map((it) => ({
        rel: String(it?.rel ?? ''),
        title: String(it?.title ?? ''),
      })),
      used: [],
    };
    b.prefetches.push(rec);
    if (b.prefetches.length > MAX_PREFETCH) b.prefetches.splice(0, b.prefetches.length - MAX_PREFETCH);
    return rec;
  }

  /** 取「属于这一轮」的预取清单（按离 turnStart 最近来认领）。 */
  prefetchOf(sessionId, { since = 0 } = {}) {
    const list = this.bucket(sessionId).prefetches;
    if (list.length === 0) return null;
    if (since <= 0) return list[list.length - 1];
    let best = null;
    let bestGap = Infinity;
    for (const rec of list) {
      if (rec.items.length === 0) continue;
      const gap = Math.abs(rec.at - since);
      if (gap <= PREFETCH_WINDOW_MS && gap < bestGap) {
        bestGap = gap;
        best = rec;
      }
    }
    return best;
  }

  /** 取最近的事件（倒序）。since 用来只拿「本轮开始之后」的。 */
  activityOf(sessionId, { since = 0, limit = 8 } = {}) {
    const primary = this.bucket(sessionId).events;
    // 工具侧有时拿不到会话 id，事件会落在 '(no-session)' 桶里；
    // 前端却带着真实 sessionId 来问。桶对不上时整条回合栏会凭空消失，
    // 所以主桶空了就借全局桶的账 —— 但**只借时间窗之内的**：
    // 借整桶会把别的会话的历史端进本回合栏（2026-11-01 主人看到「怎么有自拍的」）。
    const pool =
      primary.length > 0
        ? primary
        : this.bucket(undefined).events.filter((e) => e.at >= since);
    return pool
      .filter((e) => e.at >= since)
      .slice(-limit)
      .reverse();
  }

  /** 只取**本会话自己**的事件，不借全局桶。回合栏放宽时间窗时用它。 */
  ownActivityOf(sessionId, { since = 0, limit = 8 } = {}) {
    return this.bucket(sessionId).events
      .filter((e) => e.at >= since)
      .slice(-limit)
      .reverse();
  }

  /**
   * 记下某一轮的起止时刻（宿主宣告 turn 开始 / 即将结束时调用）。
   *
   * 起止都只写一次：同一轮里消息可能被 claim 多次（用户连发几条），
   * 后到的不能把起点往后推 —— 那样这一轮前半截的账会漏在外面。
   */
  noteTurn(sessionId, turn, { start, end } = {}) {
    const id = turnIdOf(turn);
    if (id === null) return null;
    const s = Number(start) || 0;
    const e = Number(end) || 0;

    // 终点事件不带 agent：按 turn 反查起点记下的会话（见构造函数里的说明）。
    let sid = sessionId;
    if (sid === undefined || sid === null || sid === '') {
      sid = this.turnSessions.get(id)?.sid;
    }
    const b = this.bucket(sid);

    // ── 新的一轮：额度归零（2026-11-26 修）──
    //
    // 这里以前只画时间窗，顺手把「次数」留给了调用方去清 —— 结果谁也没清，
    // 一个窗口一辈子只有 cap 次。2026-11-06 补 noteTurn 时就该清的，漏了。
    //
    // **只在轮次编号变了时清**：同一轮里消息可能被 claim 多次（用户连发几条），
    // 每次都会走到这儿；按「收到 start」清等于连发两条白送一轮额度。
    if (s > 0 && b.lastTurn !== id) {
      b.calls = 0;
      b.medium = 0;
      b.lastTurn = id;
    }

    let rec = b.turns.find((t) => t.turn === id);
    if (!rec) {
      rec = { turn: id, start: 0, end: 0 };
      b.turns.push(rec);
      if (b.turns.length > MAX_TURNS) b.turns.splice(0, b.turns.length - MAX_TURNS);
    }
    if (s > 0) {
      if (rec.start <= 0) rec.start = s;
      this.turnSessions.set(id, { sid, at: s });
      // 新的一轮开始了：把同一会话里更早、还没封口的那轮合上。
      // 不能只等 turn-stopping —— 那个事件的 payload 不带 agent，插件一重载还会整段丢，
      // 用下一轮的起点封口比等一个可能永远不来的事件可靠。
      for (const t of b.turns) {
        if (t.turn !== id && t.start > 0 && t.end <= 0 && t.start < s) t.end = s - 1;
      }
      if (this.turnSessions.size > 400) {
        const oldest = this.turnSessions.keys().next().value;
        if (oldest !== undefined) this.turnSessions.delete(oldest);
      }
    }
    if (e > 0 && rec.end <= 0) rec.end = e;
    b.at = Date.now();
    return rec;
  }

  /** 取某一轮的时间窗；没记到就返回 null（调用方据此退回老的时间窗逻辑）。 */
  turnWindowOf(sessionId, turn) {
    const id = turnIdOf(turn);
    if (id === null) return null;
    return this.bucket(sessionId).turns.find((t) => t.turn === id) ?? null;
  }

  /**
   * 取**属于某一轮**的事件（倒序）。
   *
   * 有窗口就按窗口严格圈：这是「本回合记忆」唯一正确的取法。
   * 窗口还没结束（end=0）时，右边界放开到「现在」——那是正在进行的一轮。
   * 没有窗口返回 null，让调用方决定退回什么。
   */
  activityOfTurn(sessionId, turn, { limit = 8 } = {}) {
    const win = this.turnWindowOf(sessionId, turn);
    if (!win) return null;
    const lo = win.start > 0 ? win.start - TURN_LEAD_MS : 0;
    const hi = win.end > 0 ? win.end : Number.MAX_SAFE_INTEGER;
    return this.bucket(sessionId).events
      .filter((e) => e.at >= lo && e.at <= hi)
      .slice(-limit)
      .reverse();
  }

  /** 取**属于某一轮**的预取清单。窗口没有就是 null。 */
  prefetchOfTurn(sessionId, turn) {
    const win = this.turnWindowOf(sessionId, turn);
    if (!win) return null;
    const lo = win.start > 0 ? win.start - TURN_LEAD_MS : 0;
    const hi = win.end > 0 ? win.end : Number.MAX_SAFE_INTEGER;
    const hits = this.bucket(sessionId).prefetches.filter(
      (p) => p.at >= lo && p.at <= hi && p.items.length > 0,
    );
    return hits.length > 0 ? hits[hits.length - 1] : null;
  }

  /**
   * 记一次「这条余温被追问了」。
   *
   * 追问计数是「记忆被摊开」的开关：问一次，模糊档往回退一档。
   * 会话级、纯内存 —— 换个会话或插件重载就清零，这是对的（新的一次对话，新的回忆）。
   */
  bumpAsk(sessionId, id) {
    if (!id) return 0;
    const b = this.bucket(sessionId);
    const n = (b.asks.get(String(id)) ?? 0) + 1;
    b.asks.set(String(id), n);
    return n;
  }

  /** 这条余温本会话被问过几次。 */
  asksOf(sessionId, id) {
    if (!id) return 0;
    return this.bucket(sessionId).asks.get(String(id)) ?? 0;
  }

  /**
   * 回放 key：查询词 + 检索范围（layers）+ 条数。
   *
   * 为什么不能只用查询词（2026-11-26 修）：先查 `layers:['l2'], limit:2`，
   * 再扩查 `['l3','l4'], limit:10`，两次的词一样但**要的东西完全不同** ——
   * 只按词存，后一次会被前一次的窄结果截胡，模型会以为「扩查了还是没有」。
   *
   * layers 先排序再拼：调用方给的顺序不该造成两个 key（`['l2','l4']` 和 `['l4','l2']`
   * 是同一个范围）。
   */
  static replayKey(query, { layers = [], limit = 0 } = {}) {
    const ls = (Array.isArray(layers) ? layers : [])
      .map((x) => String(x ?? '').trim().toLowerCase())
      .filter(Boolean)
      .sort();
    return `${normKey(query)}\u0000${ls.join(',')}\u0000${Number(limit) || 0}`;
  }

  /** 这个查询**在本会话**查过没有？查过就把上次的结果还给它。 */
  replayOf(sessionId, query, opts = {}) {
    return this.bucket(sessionId).replays.get(SearchLedger.replayKey(query, opts)) ?? null;
  }

  /**
   * 清空**所有会话**的回放表（写入了新记忆之后调用）。
   *
   * 为什么不只清当前会话（2026-11-26 改）：记忆是跨窗口共享的。
   * QQ 通道写了一条、面板点了「确认提案」、改了一篇的触发词 —— 索引已经变了，
   * 而**别的窗口**的回放表里还躺着旧答案，下一轮照样会把过期结果塞回上下文。
   * 回放是纯内存的省事缓存，全清的成本不过「下次重新扫盘 1~2ms」。
   */
  clearReplays() {
    for (const b of this.sessions.values()) b.replays.clear();
  }

  /**
   * 面板用：**最近活跃的那个真实会话**的预算快照。
   *
   * 面板拿不到「用户正在看哪个会话」——`/api/forever/overview` 是 HTTP 侧的，
   * 没有 `agent.id`。以前这里读 `(no-session)` 桶，而搜索现在都进真实会话桶，
   * 于是面板永远显示 0/3（2026-11-26 修）。改成「挑 `at` 最新的真实桶」：
   * 面板要看的是「她这一轮还剩几次」，最近有动作的那个会话就是它。
   *
   * 一个真实桶都没有时退回全局桶（插件刚重载、还没人查过）。
   */
  latestSnapshot(cap, mediumCap) {
    let best = null;
    for (const [key, b] of this.sessions.entries()) {
      if (key === '(no-session)') continue;
      if (!best || b.at > best.b.at) best = { key, b };
    }
    const sid = best ? best.key : undefined;
    return { ...this.snapshot(sid, cap, mediumCap), sessionId: sid ?? null };
  }

  /** 还剩几次。`cap <= 0` 表示不限，返回 Infinity。 */
  remaining(sessionId, cap) {
    const limit = Number(cap) || 0;
    if (limit <= 0) return Infinity;
    return Math.max(0, limit - this.bucket(sessionId).calls);
  }

  /** 记一次真实查询，并把结果存下来供本会话后续回放。 */
  record(sessionId, query, payload, { cap, mediumUsed = 0, mediumCap = 0, layers = [], limit = 0 } = {}) {
    const b = this.bucket(sessionId);
    b.calls += 1;
    b.at = Date.now();
    b.medium += Math.max(0, Number(mediumUsed) || 0);
    // 回放表也设个上限：一个会话里查过的查询不会太多，但别让它无界
    if (b.replays.size < 32) b.replays.set(SearchLedger.replayKey(query, { layers, limit }), payload);
    return { calls: b.calls, remaining: this.remaining(sessionId, cap), medium: b.medium, mediumCap };
  }

  /** medium 档这条还收不收。 */
  allowMedium(sessionId, mediumCap) {
    const cap = Number(mediumCap) || 0;
    if (cap <= 0) return true;
    return this.bucket(sessionId).medium < cap;
  }

  /** 面板/诊断用：当前会话的预算状态。 */
  snapshot(sessionId, cap, mediumCap) {
    const b = this.bucket(sessionId);
    const limit = Number(cap) || 0;
    return {
      calls: b.calls,
      cap: limit,
      remaining: limit <= 0 ? null : Math.max(0, limit - b.calls),
      medium: b.medium,
      mediumCap: Number(mediumCap) || 0,
      replays: b.replays.size,
    };
  }

  /** 会话重置（诊断或测试用）。 */
  reset(sessionId) {
    this.sessions.delete(SearchLedger.key(sessionId));
  }
}

/**
 * 三种「空」的说法。
 *
 * 「没查到」和「没查」在模型眼里长得一样，于是它会把「预算已关」读成
 * 「不存在」然后开始编。所以三态必须各自有话说 —— 这是 mnemon 最值得抄的一处设计。
 *
 * 注意：`tools.js` 里 `forever_search` 的 render 有自己的排版，不直接调这个函数；
 * 这里保留一套标准说法，给面板、`forever_stats` 与以后的调用方用。
 */
export const EMPTY_STATES = ['miss', 'budget', 'replay'];

export function emptyReason(state) {
  if (state === 'budget') {
    return '本轮检索预算已用完，这次查询**没有执行**。空结果不代表没有内容 —— 请用已经拿到的东西回答，或者直接说明这块不确定。';
  }
  if (state === 'replay') {
    return '这个查询本轮已经查过，这里是**直接回放**上次的结果，没有再查一次。';
  }
  return '真的查了，就是没有匹配到。';
}
