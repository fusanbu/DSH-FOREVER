/**
 * QQ 会话的「房间管理」：按天开窗、每周换房、换之前先整理。
 *
 * ── 为什么要有这一层 ──
 *
 * 一开始 QQ 通道是「绑一个固定会话」，所有对话都往同一个窗口塞。
 * 问题很实在：那个窗口会越滚越长，而且主人自己正在用的会话会被 QQ 的消息插进去。
 * 所以给 QQ 单独一个工作区（`Documents/鲸鱼娘的私人分组`），一天一个会话窗口。
 *
 * ── 三条规则 ──
 *
 *   1. **按天开窗**：会话名 = `26.11.02` 这种。名字是给人看的侧栏标签，
 *      不是身份；身份永远是 `sessionId`。
 *   2. **跨天自动换**：本地日期变了，下一句消息就开一个新窗口。
 *      判断依据是**日期字符串变了**，不是「隔了多少小时」—— 凌晨一点说的事
 *      属于那天，不该因为过了零点就换房。
 *   3. **满 N 天（默认 7）整理一次**：整理由**那个房间里的模型**自己做，
 *      不是插件替他做。插件只负责「到点了，把话递进去」。
 *
 * ── 为什么不直接删 ──
 *
 * 整理完用 `archiveSession`，不是删。归档只是从侧栏隐藏，日志文件还在。
 * 万一整理漏了什么，那是唯一能翻回来的路。
 */
import { mkdir } from 'node:fs/promises';

/** 会话名格式：`26.11.02`（两位年 + 月 + 日）。 */
export function dayTitle(date = new Date()) {
  const y = String(date.getFullYear()).slice(-2);
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

/** 本地日期键，用来判断「跨天没有」。**不用 UTC**，否则晚上八点就换房。 */
export function localDayKey(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/** 两个时间点之间的天数（按日历天算，不是毫秒相除）。 */
export function daysBetween(fromMs, toMs = Date.now()) {
  if (!fromMs) return Infinity;
  const a = new Date(fromMs);
  a.setHours(0, 0, 0, 0);
  const b = new Date(toMs);
  b.setHours(0, 0, 0, 0);
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/**
 * 房间管理状态。落在数据目录的 `channel/qq/room.json`。
 *
 * 为什么不把这个塞进 settings.json：settings 是用户能在面板上改的配置，
 * 而这是**运行时记账**（今天是几号、上次整理是哪天）。混在一起会让
 * 「用户改了设置」和「程序记了账」互相覆盖。
 *
 * @typedef {object} RoomState
 * @property {string} sessionId    当前打开的会话
 * @property {string} day          sessionId 对应的本地日期（2026-11-02）
 * @property {number} lastTidyAt   上一次整理的时间戳（0 = 从没整理过）
 * @property {string[]} pending   还没整理就被换下来的旧会话（等下次一起收）
 */
export class RoomKeeper {
  /**
   * @param {object} opts
   * @param {string} opts.dir                  数据目录（room.json 落这里）
   * @param {() => any} opts.getAgents
   * @param {() => any} opts.getSessionController
   * @param {() => any} opts.getWorkspaceRegistry
   * @param {() => Promise<void>} opts.ensureWorkspace
   * @param {() => string} [opts.getWorkspacePath]
   * @param {(sessionId:string) => Promise<string>} [opts.readTranscript]
   *   读某个旧会话的对话摘录（整理时要把前 6 天聊了什么附进提示词）。
   *   不提供也能跑，只是模型只看得到今天这一天。
   * @param {(m:string)=>void} [opts.log]
   * @param {number} [opts.tidyEveryDays]      多少天整理一次（默认 7）
   */
  constructor({ dir, getAgents, getSessionController, getWorkspaceRegistry, ensureWorkspace, getWorkspacePath, readTranscript, log, tidyEveryDays = 7 }) {
    this.dir = dir;
    this.getAgents = getAgents;
    this.getSessionController = getSessionController;
    this.getWorkspaceRegistry = getWorkspaceRegistry;
    this.ensureWorkspace = ensureWorkspace;
    this.getWorkspacePath = getWorkspacePath;
    this.readTranscript = typeof readTranscript === 'function' ? readTranscript : null;
    this.log = typeof log === 'function' ? log : () => {};
    this.tidyEveryDays = Math.max(1, Number(tidyEveryDays) || 7);
    /** @type {RoomState} */
    this.state = { sessionId: '', day: '', lastTidyAt: 0, pending: [] };
    this.loaded = false;
  }

  get statePath() {
    return `${this.dir}/room.json`;
  }

  async load() {
    if (this.loaded) return this;
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = JSON.parse(await readFile(this.statePath, 'utf8'));
      this.state = {
        sessionId: String(raw?.sessionId ?? ''),
        day: String(raw?.day ?? ''),
        lastTidyAt: Number(raw?.lastTidyAt) || 0,
        pending: Array.isArray(raw?.pending) ? raw.pending.map(String) : [],
      };
    } catch {
      /* 没有就是第一次，用默认值 */
    }
    this.loaded = true;
    return this;
  }

  async save() {
    try {
      const { mkdir, writeFile } = await import('node:fs/promises');
      await mkdir(this.dir, { recursive: true });
      await writeFile(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    } catch (err) {
      this.log(`房间状态落盘失败：${err?.message ?? err}`);
    }
  }

  /**
   * 取今天该用的会话。跨天就开新的。
   *
   * @returns {Promise<string>} 会话 id
   */
  async currentSession(now = new Date()) {
    await this.load();
    const today = localDayKey(now);

    // 同一个日期、而且那个会话**还在** → 直接用。
    // 「还在」不等于「还活着」：DSH 重启后 agent 从注册表消失了，
    // 但会话文件还在磁盘上，resume 一下就能用。早先拿「活着」当判据，
    // 结果同一天开了三个同名窗口（2026-11-03 修）。
    if (this.state.sessionId && this.state.day === today) {
      const exists = await this._exists(this.state.sessionId);
      if (exists) {
        // 顺手收编同一天多出来的重复窗口（历史 bug 留下的）。
        // 只在真正用到这一天时做一次，不占启动路径。
        try {
          await this.adoptDuplicates(this.state.sessionId, this.state.day);
        } catch {
          /* 自愈失败不影响正常复用 */
        }
        return this.state.sessionId;
      }
      // 真被删了（用户手动删的）：同一天里重开一个同名的
      this.log(`今天的会话已经不存在了，重开一个（${dayTitle(now)}）`);
    } else if (this.state.sessionId) {
      // 跨天了：旧的那个挂着等整理，先记下来
      if (!this.state.pending.includes(this.state.sessionId)) {
        this.state.pending.push(this.state.sessionId);
        if (this.state.pending.length > 30) this.state.pending.splice(0, this.state.pending.length - 30);
      }
      this.log(`跨天，换新窗口（${dayTitle(now)}），昨天的挂着等整理`);
    }

    const created = await this._createSession(now);
    this.state.sessionId = created;
    this.state.day = today;
    await this.save();
    return created;
  }

  /**
   * 这个会话**还在不在**。
   *
   * ── 2026-11-03 修：早先判断的是「活着吗」，那是错的 ──
   *
   * `agents.get(id)` 只在 agent **活着**时返回。DSH 重启过、或者会话冷下来
   * 从注册表里消失，它就返回 undefined —— 于是同一天又开了一个新窗口。
   * 主人截图里三个 `26.11.03` 就是这么来的。
   *
   * **会话在磁盘上就等于存在**，冷不冷是另一回事。所以这里问
   * `sessionController.list()`，问的是「有没有」而不是「活没活」。
   *
   * 注意：`list()` 是 Remote 方法签名 `list(request, signal)`，但 host 侧
   * 直接调用时第二个参数不一定需要 —— 传一个已 abort 的 signal 更稳妥
   * （取消只影响「读盘途中还想不想继续」，不影响已经读到的结果）。
   */
  async _exists(sessionId) {
    if (!sessionId) return false;
    // ── 2026-11-10：归档 == 不能用了，必须重开 ──
    //
    // 早先这条只看「list() 里有没有这个 id」。但 list() **把归档的也一起返回**，
    // 于是主人在侧栏把今天的窗口归档之后，这里照样回答「还在」——
    // 房间状态一步都没走到「新建」，一直指着那个已经归档的 id。
    //
    // 而归档的会话不能直接 resume：心跳走到 `appendAssistantMessage` 那一句
    // （要往当天会话里写回她说的话）就抛，外层 catch 只写进 qqLog，
    // `beat.log` 里连一条记录都没有 —— 看起来就是「她没决定找不找我」。
    //
    // 所以判据从「存在」改成「**还能用**」：归档的直接当不存在，走新建。
    // 顺手把它挂进 pending，等下次整理时统一归档（那些里面可能有真对话）。
    try {
      if (await this._isArchived(sessionId)) {
        this.log(`今天的会话已被归档，重开一个（${dayTitle()}）`);
        // 只记在内存里，交给调用方统一落盘 —— `currentSession` 后面本来就要
        // save() 一次。这里再写一遍是多余的 IO，而且和 adoptDuplicates 的
        // save 抢着写同一个文件，没必要。
        if (!this.state.pending.includes(sessionId)) {
          this.state.pending.push(sessionId);
          if (this.state.pending.length > 30) this.state.pending.splice(0, this.state.pending.length - 30);
        }
        return false;
      }
    } catch {
      /* 查不到归档状态就照旧往下走，别因为一次查询失败就多开窗口 */
    }
    // 活着当然算存在（最快的一条路）
    try {
      if (this.getAgents?.()?.get?.(sessionId)) return true;
    } catch {
      /* 探不到就走下面 */
    }
    // 冷会话：问列表
    try {
      const sc = this.getSessionController?.();
      if (sc && typeof sc.list === 'function') {
        const value = await sc.list({}, new AbortController().signal);
        const items = Array.isArray(value?.items) ? value.items : [];
        return items.some((it) => String(it?.sessionId ?? '') === sessionId);
      }
    } catch (err) {
      // 列表拿不到时**保守认为存在**：宁可复用（可能 resume 失败、那时再建）
      // 也不要因为一次查询失败就多开一个同名窗口。
      this.log(`查会话存在性失败，保守当作还在：${err?.message ?? err}`);
      return true;
    }
    return false;
  }

  /**
   * 这个会话是不是被归档了。
   *
   * ── 归档状态住在哪儿 ──
   *
   * 住 `workspaceRegistry` 的 state 里，字段是 `archivedSessionIds`。
   * 那是宿主自己对归档的**唯一记账处** —— `archiveSession` / `unarchiveSession`
   * 都是「读这份 state → 改数组 → setState 写回」，dsh-session-manager 那边
   * 的 unarchive 就是这么写的，可以照着认。
   *
   * ── 为什么不去 list() 里猜字段 ──
   *
   * `sessionController.list()` 返回的条目里没有可靠的归档标记。按
   * `archived` / `isArchived` / `state` 去猜是拿字段名赌宿主版本，
   * 赌错了代价很大：把正常会话误判成归档 → 同一天多开一个窗口、
   * 把对话劈成两半。所以只问确定的那一处，查不到就**当作没归档**。
   *
   * ── 为什么 requireState 而不是 getState ──
   *
   * `requireState()` 同步返回当前 state，正是宿主自己改归档时用的那个口子；
   * 它不需要进 `enqueueOperation` 队列 —— 这里只读不写，不需要串行化。
   */
  async _isArchived(sessionId) {
    if (!sessionId) return false;
    const registry = this.getWorkspaceRegistry?.();
    if (!registry) return false;
    // ① 有专门的判定方法就用它（将来宿主补齐时自动生效）
    try {
      if (typeof registry.isSessionArchived === 'function') {
        const v = await registry.isSessionArchived(sessionId);
        if (typeof v === 'boolean') return v;
      }
    } catch {
      /* 往下走 */
    }
    // ② 直接读它的归档账本
    try {
      if (typeof registry.requireState === 'function') {
        const state = registry.requireState();
        const ids = Array.isArray(state?.archivedSessionIds) ? state.archivedSessionIds : [];
        return ids.some((id) => String(id) === String(sessionId));
      }
    } catch {
      /* 读不到就当没归档 */
    }
    return false;
  }

  /** 在工作区里开一个新会话，标题 = 日期。 */
  async _createSession(now = new Date()) {
    await this.ensureWorkspace?.();
    const sc = this.getSessionController?.();
    if (!sc || typeof sc.create !== 'function') throw new Error('宿主没有 sessionController.create');

    const cwd = this.getWorkspacePath?.();
    const value = await sc.create(cwd ? { cwd } : {});
    const id = String(value?.sessionId ?? '');
    if (!id) throw new Error('创建会话没有返回 sessionId');

    // 命名：日期。改名失败不该拦着用 —— 会话已经建好了。
    try {
      if (typeof sc.rename === 'function') {
        await sc.rename({ sessionId: id, title: dayTitle(now) });
      }
    } catch (err) {
      this.log(`会话改名失败（不影响使用）：${err?.message ?? err}`);
    }

    // 挂到工作区，侧栏才归得进去
    try {
      await this._attachToWorkspace(id);
    } catch (err) {
      this.log(`会话挂到工作区失败：${err?.message ?? err}`);
    }

    this.log(`新会话 ${dayTitle(now)}（${id.slice(0, 8)}…）`);
    return id;
  }

  async _attachToWorkspace(sessionId) {
    const registry = this.getWorkspaceRegistry?.();
    if (!registry) return;
    const path = this.getWorkspacePath?.();
    if (!path) return;
    const ws = typeof registry.resolveByPath === 'function' ? await registry.resolveByPath(path) : undefined;
    if (!ws) return;
    await ws.attachSession(sessionId);
  }

  /**
   * 自愈：把同一天多出来的同名窗口收进待整理，只留一个。
   *
   * 为什么需要：2026-11-03 那个「活着才算存在」的 bug 让同一天开了三个
   * `26.11.03`。修了判断只能防将来，已经多出来的得有人收。
   *
   * 留哪个：**不动当前这个**，其余都挂进 pending 等下次整理归档。
   * 不在这里删 —— 那些窗口里可能有真实对话，整理时会被读到。
   *
   * @param {string} keepSessionId 要保留的那个
   * @param {string} day           '2026-11-03' 这种
   * @returns {Promise<{adopted:string[], kept:string}>}
   */
  async adoptDuplicates(keepSessionId, day = this.state.day) {
    const sc = this.getSessionController?.();
    if (!sc || typeof sc.list !== 'function') return { adopted: [], kept: keepSessionId };
    const want = dayTitle(new Date(`${day}T12:00:00`));

    let items = [];
    try {
      const value = await sc.list({}, new AbortController().signal);
      items = Array.isArray(value?.items) ? value.items : [];
    } catch (err) {
      this.log(`查同名窗口失败：${err?.message ?? err}`);
      return { adopted: [], kept: keepSessionId };
    }

    const path = this.getWorkspacePath?.();
    const sameDay = items.filter((it) => {
      // 标题一致（本地化后的日期名可能带空格差异，用 includes 宽松比）
      const title = String(it?.title ?? '');
      if (!title.includes(want)) return false;
      // 有 cwd 且不是我们这个工作区的，不算（别误伤别处的同名）
      if (path && it?.cwd && String(it.cwd) !== String(path)) return false;
      return true;
    });

    const adopted = [];
    for (const it of sameDay) {
      const id = String(it?.sessionId ?? '');
      if (!id || id === keepSessionId) continue;
      // ── 2026-11-10：已经归档的不要收编 ──
      //
      // 主人归档今天的窗口之后，我们会重开一个**同名同日期**的新窗口
      // （`26.11.10`）。它们标题一样，于是下一次走到这里，那个已经归档的
      // 旧窗口又会被当成「重复窗口」推回 pending —— 而 pending 是要被
      // 归档的队列。结果是新窗口建好没多久就被自己收走，又回到原样。
      //
      // 已经归档的本来就藏起来了，不需要再收一遍；跳过它。
      if (await this._isArchived(id)) continue;
      if (!this.state.pending.includes(id)) {
        this.state.pending.push(id);
        adopted.push(id);
      }
    }
    if (adopted.length > 0) {
      await this.save();
      this.log(`收编 ${adopted.length} 个同一天的重复窗口，等下次整理归档`);
    }
    return { adopted, kept: keepSessionId };
  }

  /**
   * 该不该整理。
   *
   * 判据是「距离上次整理过了几天」，不是「攒了几个会话」——
   * 某天可能一句没聊、那个会话压根不存在，按会话数算会永远等不到。
   */
  dueForTidy(now = Date.now()) {
    if (!this.state.lastTidyAt) return false; // 从没整理过：以第一次为起点，别一开工就整理
    return daysBetween(this.state.lastTidyAt, now) >= this.tidyEveryDays;
  }

  /**
   * 补齐起点：第一次跑的时候把 lastTidyAt 记成现在，
   * 否则 `dueForTidy` 永远返回 false（因为 lastTidyAt 是 0）。
   */
  async markTidyBaseline(now = Date.now()) {
    if (this.state.lastTidyAt) return;
    this.state.lastTidyAt = now;
    await this.save();
  }

  /**
   * 把「该整理了」这件事递进房间。
   *
   * **不是插件替他整理**：插件只负责说话，整理由那个会话里的模型做。
   * 这样它是「在那间屋子里的人自己收拾屋子」，读的是它自己的上下文。
   *
   * @param {(sessionId:string, text:string) => Promise<void>} deliver
   */
  async requestTidy(deliver, now = Date.now()) {
    await this.load();
    const target = this.state.sessionId;
    if (!target) throw new Error('还没有房间可以整理');

    const from = this.state.lastTidyAt ? new Date(this.state.lastTidyAt) : null;
    const days = from ? daysBetween(this.state.lastTidyAt, now) : this.tidyEveryDays;
    const range = from
      ? `${localDayKey(from)} 到 ${localDayKey(new Date(now))}`
      : `最近这段时间`;

    /**
     * ── 把「前面那几天」也递进去（2026-11-26 #19）──
     *
     * 这条提示词投进的是**今天**的房间。它自己只看得到今天的对话，
     * 而前 6 天的窗口都已经换下去了 —— 不附摘录的话，「整理这 7 天」
     * 实际上只整理得到今天，别的天全靠模型瞎猜。
     *
     * 摘录有预算：一天最多 1200 字、总共 4000 字。整理要的是「发生了什么」，
     * 不是逐字复述；给太多反而让模型把原文抄进档案。
     */
    let transcript = '';
    if (this.readTranscript) {
      const olds = [...new Set(this.state.pending.map(String))].filter(Boolean).slice(-7);
      const parts = [];
      for (const id of olds) {
        try {
          const text = await this.readTranscript(id);
          const trimmed = String(text ?? '').trim();
          if (trimmed) parts.push(`—— ${id.slice(0, 8)}… 的摘录 ——\n${trimmed.slice(0, 1200)}`);
        } catch (err) {
          this.log(`读旧会话摘录失败（继续整理）：${err?.message ?? err}`);
        }
      }
      transcript = parts.join('\n\n').slice(0, 4000);
    }

    const prompt = [
      `【周期性整理】${range}，大约 ${days} 天。`,
      '',
      '把这段时间在这个房间里的对话过一遍，只挑真正值得留下的写成一篇回忆：',
      '- 发生了什么、当时是什么气氛、有没有哪句话是你会想再提一次的',
      '- 不用流水账，不用覆盖每一件事，只写「以后想起来会觉得珍贵」的那部分',
      '- 用 forever_consolidate 写进 cortex 的「一些在QQ的回忆」桶',
      '- 标题带上日期区间，例如「QQ 回忆 26.11.02 – 26.11.08」',
      // ── 2026-11-26 #19：以前这里要求 `status: archived`，但 forever_consolidate 的
      // schema 里根本没有这个参数（additionalProperties:false）—— 模型照着做，
      // 每次都报「未知字段」，整理就永远空转。现在改成它真支持的写法：
      // 触发词留空（它不进白质路由），不带 status。
      '- **triggers 留空** —— 这篇不该进白质路由，只在有人主动搜的时候被翻出来。这不是缺陷，是刻意的。',
      '',
      transcript
        ? `下面是前面几天的对话摘录（今天这一轮你自己看得到，这里没重复）：\n\n${transcript}`
        : '',
      transcript ? '' : '（前面几天的会话没读到摘录，就只整理你眼前这一轮看得到的内容。）',
      '整理完就一句话回执，说写了什么，别复述全文。',
    ]
      .filter((line) => line !== '')
      .join('\n');

    await deliver(target, prompt);
    return { sessionId: target, range, days, transcriptChars: transcript.length };
  }

  /**
   * 整理完了：记下时间、把旧的挂起会话归档。
   *
   * 归档而不是删：日志留着，哪天要翻还能 `unarchive`。
   */
  async finishTidy(now = Date.now()) {
    await this.load();
    this.state.lastTidyAt = now;

    const registry = this.getWorkspaceRegistry?.();
    const archived = [];
    if (registry && typeof registry.archiveSession === 'function') {
      for (const id of this.state.pending) {
        try {
          await registry.archiveSession(id);
          archived.push(id);
        } catch (err) {
          this.log(`归档 ${id.slice(0, 8)}… 失败：${err?.message ?? err}`);
        }
      }
    }
    // 成功的从挂起列表里去掉；失败的留着下次再试
    this.state.pending = this.state.pending.filter((id) => !archived.includes(id));
    await this.save();
    return { archived };
  }

  snapshot() {
    return {
      sessionId: this.state.sessionId,
      day: this.state.day,
      today: localDayKey(),
      lastTidyAt: this.state.lastTidyAt,
      daysSinceTidy: this.state.lastTidyAt ? daysBetween(this.state.lastTidyAt) : null,
      tidyEveryDays: this.tidyEveryDays,
      due: this.dueForTidy(),
      pending: this.state.pending.length,
    };
  }
}

/** 确保工作区目录存在。宿主 `create` 要求目录已存在。 */
export async function ensureDir(path) {
  await mkdir(path, { recursive: true });
  return path;
}
