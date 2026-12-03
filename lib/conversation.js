/**
 * QQ 收到了 → 让她回一句（P4）。
 *
 * ── 为什么不用心跳那条路 ──
 *
 * 心跳是「她攒够能量主动开口」，是单向的。这里要的是**对话**：
 * 你发一句她回一句，像一个聊天窗口。所以走的是宿主自己的会话回合。
 *
 * ── 怎么驱动一轮（2026-11-02 重写）──
 *
 * 第一版用 `sessionController.prompt` + `ctx.on('session/event')` 收回复。
 * **那条路是错的**，两个原因：
 *
 *   1. `session/event` 是**作用域过滤**的事件：agent-scoped 监听器只收到
 *      从该 agent 上下文进入的会话。插件在根上下文监听，收不到新建会话的事件 ——
 *      表现是「消息进来了、prompt 也发了、但永远等不到回复」。
 *   2. 订阅式收流对「快模型 + 慢订阅」有竞态：正文可能在订阅生效前就吐完了。
 *
 * 换成 mnemon 验证过的做法：**拿 Agent，投消息，然后轮询它自己的会话日志。**
 *   · `ctx.agents.resume({ resumeSessionId })` → `AgentHandle`
 *   · `agent.followup(userMessage)` 投一条用户消息（会触发回合）
 *   · `agent.session.snapshotEvents()` 同步读日志，找这一轮的 `turn/end` 与 `assistant/message`
 *
 * 轮询比订阅稳：日志是**已经落盘的事实**，晚读到几十毫秒不影响正确性；
 * 订阅漏一个事件就永远等下去。
 *
 * ── 拟人化（2026-11-03）──
 *
 * 出站不再是一整坨：`splitReply` 拆气泡 → `sendChatty` 逐条带停顿发出去。
 * 入站在 index.js 用 `InboundDebouncer` 合并连发，这里只负责收「一批」。
 *
 * ── 忙的时候再来的消息怎么办（steer）──
 *
 * 现在 `_drain` 是串行的：一轮没跑完，后面的就在队列里等。
 * 但 DSH 的 `Agent` 有 `steer()` —— **插进正在跑的这一轮**，让它中途看到。
 *
 * 为什么要用：你在 QQ 上「在吗」「在干嘛」之后补一句「我一会就到家了」，
 * 如果第二句要等第一轮跑完（可能四十秒）才被看见，那一轮答的是旧信息。
 * `steer` 让它在下一步就看见，像真人被打断后重新理一遍。
 */
import { splitReply, sendChatty, firstBubbleDelay, extractLocalImages, pickBridgeLine } from './chatty.js';

/** 轮询间隔。一轮通常几十秒，300ms 的读盘开销可以忽略。 */
const POLL_MS = 400;

/**
 * @typedef {object} BridgeOptions
 * @property {() => any} getAgents            ctx.agents（可选服务）
 * @property {() => string} getSessionId      当前会话 id（只读，用于显示）
 * @property {() => Promise<string>} [resolveSession]
 *   每轮开始前问一次「现在该用哪个会话」。
 *   QQ 通道按天换窗口，所以这个值是**会变的** —— 不能像早先那样在构造时固定。
 * @property {(id:string)=>Promise<void>} setSessionId
 * @property {(text:string)=>Promise<any>} sendOut  把回复发回 QQ（一次一条）
 * @property {() => boolean} [visionEnabled]
 *   看图开关。**关 = 图片字节永不进模型请求** —— 存档照做，但 content 里没有 image part。
 *   这不是「少调一次工具」，是「东西根本没上传」。用户关掉它是真的关掉了。
 * @property {(msg:object) => Promise<Array<{index:number, ref:object}>>} [prepareMedia]
 *   把一条消息里的图下载 + 交给宿主附件服务，返回可投递的引用。
 *   失败要**返回空数组**，不能抛 —— 一张图挂掉不该把整条消息弄丢。
 * @property {(m:string)=>void} [log]
 * @property {number} [maxWaitMs]             一轮最多等多久
 * @property {{maxLen?:number, maxBubbles?:number, delayOpts?:object, enabled?:boolean}} [chatty]
 *   拟人化参数。`enabled:false` 时退回「一整坨发出去」（排障用）。
 */
export class ConversationBridge {
  /** @param {BridgeOptions} opts */
  constructor({ getAgents, getSessionId, resolveSession, setSessionId, sendOut, log, maxWaitMs = 900000, maxHardWaitMs = 3600000, chatty, getChatty, getDefaultModel, onTurnFailed, visionEnabled, prepareMedia, hot, cold }) {
    this.getAgents = getAgents;
    this.getDefaultModel = typeof getDefaultModel === 'function' ? getDefaultModel : null;
    this.onTurnFailed = typeof onTurnFailed === 'function' ? onTurnFailed : null;
    /**
     * 拟人参数的**现读口**（2026-11-26 #20）。
     *
     * 早先 chatty 是构造时快照的一份对象，于是面板上改「气泡上限 / 打字速度 /
     * 垫话时长」都要重启通道才生效 —— 设置页却承诺「改完下一轮就生效」。
     * 现在每次发消息现问一次；getChatty 没给就退回构造时那份。
     */
    this.getChatty = typeof getChatty === 'function' ? getChatty : null;
    /**
     * 她此刻有多急。读心跳的实时值 —— 心跳高的时候，「决定回」到「第一条出去」
     * 几乎没有犹豫（600~1400ms），因为人真的会盯着屏幕秒回。
     */
    this.hot = typeof hot === 'function' ? hot : null;
    /**
     * 她此刻有多冷。心冷 / 失落时第一条要拖长 2~3 倍 ——
     * **心冷的人不秒回**，这一档 v1 里不存在：那时候她再难受也一样弹出来。
     */
    this.cold = typeof cold === 'function' ? cold : null;
    /** 看图开关。每轮现问 —— 用户在面板上关掉，下一轮就生效，不用重启。 */
    this.visionEnabled = typeof visionEnabled === 'function' ? visionEnabled : () => false;
    /** 图片预备（下载 + 交给宿主）。没提供就等于不支持看图。 */
    this.prepareMedia = typeof prepareMedia === 'function' ? prepareMedia : null;
    this.getSessionId = typeof getSessionId === 'function' ? getSessionId : () => '';
    this.resolveSession = typeof resolveSession === 'function' ? resolveSession : null;
    this.setSessionId = typeof setSessionId === 'function' ? setSessionId : async () => {};
    this.sendOut = sendOut;
    this.log = typeof log === 'function' ? log : () => {};
    /** 软阈值：超过就记一笔「她还在忙」，但继续等。默认 15 分钟。 */
    this.maxWaitMs = maxWaitMs;
    /** 硬上限：超过才真的放弃。默认 1 小时 —— 大到基本不会触发。 */
    this.maxHardWaitMs = maxHardWaitMs;
    this.chatty = {
      enabled: true,
      maxLen: 60,
      maxBubbles: 5,
      /**
       * 她跑多久之后，插件替她垫一句「等下」。
       * 0 = 不垫。默认 3 分钟：普通对话和「想一想」不该被打断，
       * 只有真的跑工具跑了几分钟，对面才需要那一声。
       */
      bridgeAfterMs: 180000,
      ...(chatty ?? {}),
    };

    /** 一条一条来，不并发。每项是 `{ batch, peerId }` —— 不同对端各自成轮。 */
    this.queue = [];
    this.busy = false;
    /** 这一轮正在跑的 agent（`steer` 要它）。 */
    this._runningAgent = null;
    /** 这一轮回的是谁（steer 与发送都靠它，2026-11-26 #20）。 */
    this._turnPeerId = '';
    /** 真的有一轮在跑（followup 已投出、还没跑完）。steer 的前置条件。 */
    this.turnInFlight = false;
    /** 面板用的最近结果。 */
    this.last = null;
    this.turns = 0;
    /** @type {any} 复用的 agent 句柄 —— 每轮都 resume 一次很浪费，也没必要。 */
    this._handle = null;
  }

  /** 当前生效的拟人参数：**每次调用现读**（2026-11-26 #20）。 */
  get chattyNow() {
    if (typeof this.getChatty !== 'function') return this.chatty;
    try {
      const live = this.getChatty();
      return live && typeof live === 'object' ? { ...this.chatty, ...live } : this.chatty;
    } catch {
      return this.chatty;
    }
  }

  /**
   * 丢一条进来。**立刻返回** —— 一轮要跑几十秒，不能卡住 WS 的收包路径。
   * @param {{peerId:string, text:string, messageId?:string}} msg
   */
  enqueue(msg) {
    this.enqueueBatch([msg]);
  }

  /**
   * 丢一批（随机等待后攒到的几句）进来。
   *
   * 两条路：
   *   · **她正在想**（turn 还没结束）→ `agent.steer()` 插进这一轮，你补的话能当场更正；
   *   · 其他情况 → 进队列，跑新的一轮。
   *
   * ── 2026-11-03 简化 ──
   *
   * 早先这里有一整套「先插入、再回读日志、确认没落盘就补发」的兜底。
   * 那是在给一个错误的前提打补丁（以为「发送气泡期间」还能 steer）。
   * 现在只保留一条硬规则：**turn 还没结束才 steer，否则排队。**
   * 判据 `turnInFlight` 在 `turn/end` 出现的那一刻就变 false。
   *
   * 不回读、不补发。理由：
   *   - 补错的代价（重复两条）比丢一条更糟；
   *   - 判据收紧之后，steer 只在 turn 真活着时发生，那条路本身是可靠的；
   *   - 复杂逻辑本身就是故障源 —— 少一层就少一种坏法。
   *
   * ── 2026-11-26 #20 的两条修正 ──
   *
   * 1. **steer 只送给同一个人**。别人这时候发消息，插进 A 的回合里，
   *    她就会在回 A 的那段话里答 B 的问题 —— 而回复仍然发回 A。
   *    不同对端一律排队，各自一轮。
   * 2. **带图的消息不 steer**。`steer()` 只收文本；把图片消息降级成纯文本塞进去，
   *    图就永久丢了。看图开着时排队，下一轮 `_buildContent` 会完整送图。
   *
   * @param {Array<{peerId:string, text:string, messageId?:string}>} batch
   * @param {{peerId?:string}} [opts]
   */
  enqueueBatch(batch, opts = {}) {
    // 纯图消息没有文字，但**必须放行** —— 「只发一张图不说话」正是最需要看图的情况。
    // 判据从「有没有文字」改成「有没有文字或图」。
    const incoming = (batch ?? []).filter((m) => {
      if (!m) return false;
      const hasText = String(m.text ?? '').trim() !== '';
      const hasImages = Array.isArray(m.images) && m.images.length > 0;
      return hasText || hasImages;
    });
    if (incoming.length === 0) return;

    const peerId = String(opts?.peerId ?? incoming[0]?.peerId ?? '');
    const hasImages = incoming.some((m) => Array.isArray(m.images) && m.images.length > 0);
    const vision = typeof this.visionEnabled === 'function' ? this.visionEnabled() === true : false;
    const samePeer = String(this._turnPeerId ?? '') === peerId;

    if (this.turnInFlight && this._runningAgent && samePeer && !(hasImages && vision)) {
      const text = incoming.map((m) => String(m.text)).join('\n');
      try {
        this._runningAgent.steer({
          role: 'user',
          id: `qq-steer-${Date.now()}`,
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
          createdAt: Date.now(),
        });
        this.log(`插话进当前这轮：${text.slice(0, 40)}`);
        return;
      } catch (err) {
        // 插不进去就排队 —— 不能把话丢了
        this.log(`插话失败，改为排队：${err?.message ?? err}`);
      }
    }

    // 同一个对端的等待批次合并；不同对端各排各的 —— 这样回复不会发错人。
    const pending = this.queue.find((q) => q.peerId === peerId);
    if (pending) pending.batch.push(...incoming);
    else this.queue.push({ batch: incoming, peerId });
    // 排队上限：真有十几个人同时轰炸，也只保留最近 20 批，别无限吃内存。
    if (this.queue.length > 20) this.queue.splice(0, this.queue.length - 20);
    void this._drain();
  }


  async _drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        const batch = item.batch;
        const peerId = item.peerId;
        const t0 = Date.now();
        this._sentThisTurn = false;
        try {
          const reply = await this._runTurn(batch, peerId);
          this.turns += 1;
          this.last = { ok: true, at: Date.now(), tookMs: Date.now() - t0, text: (reply ?? '').slice(0, 200) };
          if (reply && reply.trim()) {
            await this._sendReply(reply.trim(), peerId);
          } else if (!this._sentThisTurn) {
            // 只有真的什么都没发时才提醒。边跑边说的时候 reply 是空的，
            // 那不是异常（2026-11-05 改）。
            this.log('这一轮没有产生可发送的正文');
          }
        } catch (err) {
          this.last = { ok: false, at: Date.now(), tookMs: Date.now() - t0, error: String(err?.message ?? err) };
          this.log(`回合失败：${this.last.error}`);
          // 让接线方有机会收拾残局（比如把「正在输入…」停掉）。
          // 不收拾的话，她那边会一直显示在打字，看起来像卡死。
          try {
            this.onTurnFailed?.(this.last.error);
          } catch {
            /* 收拾失败不该影响后面的队列 */
          }
        } finally {
          // **整轮结束（含发送）才松手**。
          // 早先这个清在 `_runTurn` 里 —— 想完就清，于是「正在拆气泡发送」那十几秒
          // 在系统看来是「闲着」，你补一句话会新开一轮（2026-11-03 修）。
          this._runningAgent = null;
          this.turnInFlight = false;
          this._turnPeerId = '';
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * 发回复：拆气泡 → 逐条按节奏发。
   *
   * `sendOut` 返回 `{ok:false}` 而不是抛（它是通道层，通道断了自己会降级）。
   * 这里必须**转成抛**：一条发不出去就该停，不要把剩下七条
   * 继续往一个断了的通道里灌。
   */
  async _sendReply(rawText, peerId = '') {
    // **先把本机图片摘出来。** 她生完图常把回复写成 `![自拍](<C:\…\x.png>)`，
    // 那是本机路径，直接发只会显示一串路径 —— 图等于没发出去。
    const { text, images } = extractLocalImages(rawText);
    // 这一句回给谁：由批次带进来（2026-11-26 #20）。空串时由接线方兜底。
    const to = peerId || this._turnPeerId || '';

    // 只有图、没有文字时也要发（不然她「拍了照却什么都不说」会变成一片安静）
    if (!text.trim() && images.length === 0) return;

    // 拟人参数每次现读：面板上改完，下一句就生效（#20）。
    const chatty = this.chattyNow;

    if (chatty.enabled === false) {
      await this.sendOut(text, { images, peerId: to });
      return;
    }
    const bubbles = splitReply(text, {
      maxLen: Number(chatty.maxLen) || 60,
      maxBubbles: Number(chatty.maxBubbles) || 5,
    });

    // 「决定回复」到「第一条出去」之间的犹豫。
    // 没有这一下的话，观感是消息「弹」出来；有这一下才是「她拿起手机」。
    // v2：冷的时候要拖长——心冷的人不秒回。
    const leadIn = chatty.leadInMs ?? firstBubbleDelay({
      hot: this.hot ? this.hot() === true : chatty.hot === true,
      cold: this.cold ? this.cold() === true : chatty.cold === true,
    });

    // 图挂在第一条上发（QQ 里就是「一张图 + 一句话」的观感）
    if (images.length > 0 && bubbles.length === 0) {
      await this.sendOut('', { images, peerId: to });
      return;
    }
    if (bubbles.length === 0) return;

    this.log(`拆成 ${bubbles.length} 条发出${images.length ? `（含 ${images.length} 张图）` : ''}`);
    await sendChatty(
      bubbles,
      async (b, index) => {
        const res = await this.sendOut(b, index === 0 ? { images, peerId: to } : { peerId: to });
        if (res && res.ok === false) throw new Error(res.error ?? '发送失败');
        return res;
      },
      { delayOpts: chatty.delayOpts, leadInMs: leadIn, log: this.log },
    );
  }

  /**
   * 拿一个可用的 Agent 句柄。
   *
   * 优先复用已经拿到的；没有就按固定 sessionId resume。
   * 会话不存在（第一次用）就建一个 —— 但建会话需要 `sessionController.create`，
   * 那条路只在「还没有任何会话」时走一次。
   */
  async _ensureAgent() {
    const agents = this.getAgents?.();
    if (!agents || typeof agents.resume !== 'function') {
      throw new Error('宿主没有提供 agents 服务');
    }

    // **每轮都问一次「今天用哪个会话」** —— 按天换窗口，这个值会变。
    // 早先在这里读固定值，结果跨了零点还在往昨天的窗口里写。
    let sessionId = this.getSessionId();
    if (this.resolveSession) {
      try {
        sessionId = String((await this.resolveSession()) ?? '') || sessionId;
      } catch (err) {
        this.log(`取会话失败（沿用上一个）：${err?.message ?? err}`);
      }
    }

    // 已经在注册表里活着：直接用，不重复 resume。
    if (sessionId) {
      const live = agents.get?.(sessionId);
      if (live) return live;
    }

    // 缓存句柄只在**它正好是当前会话**时复用。
    // 不然跨天之后会一直往昨天的 agent 里投消息。
    if (this._handle) {
      try {
        const id = String(this._handle.agent?.id ?? '');
        if (id && id === sessionId && agents.get?.(id)) return this._handle.agent;
      } catch {
        /* 探失败就当失效 */
      }
      this._handle = null;
    }

    if (!sessionId) {
      throw new Error('还没有可用的会话：房间管理没给出 sessionId');
    }

    this.log(`恢复会话 ${sessionId.slice(0, 8)}…`);

    // **必须显式带上模型（2026-11-03 修，实测踩过）。**
    //
    // 只传 `{ resumeSessionId }` 时，恢复出来的 agent 在拼系统提示那一刻
    // **还没有解析出模型**；而部署人格段 `deployment:persona-prefix` 里带
    // `{{model}}`，取不到值就直接抛：
    //   prompt variable "{{model}}" has no value for this assembly
    // 表现是「她收不到回复」，日志里 `turn/end` 是 error 且**没有 request/header**
    // ——模型压根没被调用，不是网络/额度问题。
    //
    // 从 agentDefaultModel 读默认选择塞进 agentOptions，冷恢复就不会缺模型。
    const agentOptions = this._defaultAgentOptions();
    if (!agentOptions) {
      // 拿不到默认模型 = 这条路上一定会失败（人格段里的 {{model}} 没有值）。
      // mnemon 在这种情况下直接抛；我们降级成一条显眼的日志，至少能查。
      this.log('警告：读不到默认模型（agentDefaultModel），冷恢复可能因 {{model}} 缺值而失败');
    }
    const handle = await agents.resume({
      resumeSessionId: sessionId,
      ...(agentOptions ? { agentOptions } : {}),
    });
    this._handle = handle;
    return handle.agent;
  }

  /** 从宿主读默认模型选择，转成 `AgentOptions` 的形状。读不到就返回 undefined。 */
  _defaultAgentOptions() {
    try {
      const dm = this.getDefaultModel?.();
      const sel = dm?.currentSelection?.();
      if (!sel?.provider || !sel?.model) return undefined;
      return {
        provider: String(sel.provider),
        model: String(sel.model),
        ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}),
      };
    } catch {
      return undefined;
    }
  }

  /**
   * 拼这一轮的 content blocks。
   *
   * 三条规矩：
   *   1. **开关关着就不碰图** —— 连下载都不做（下载本身免费，但既然不看，
   *      少一次磁盘写入、少一次 CDN 请求，也少一处出错的机会）。
   *   2. 图挂了不影响文字：`prepareMedia` 里已经吞掉所有异常，这里再兜一层。
   *   3. 一批里有多条消息时，图按到达顺序排在文字后面 —— 模型先读「他说了什么」，
   *      再看图，理解更准。
   *
   * @param {Array<object>} msgs
   * @param {string} text
   */
  async _buildContent(msgs, text) {
    const plain = [{ type: 'text', text }];

    if (!this.visionEnabled() || !this.prepareMedia) return plain;

    // 这一批里所有带图的消息，逐条交给 prepareMedia。
    const withImages = msgs.filter((m) => Array.isArray(m?.images) && m.images.length > 0);
    if (withImages.length === 0) return plain;

    const admitted = [];
    for (const msg of withImages) {
      try {
        const got = await this.prepareMedia(msg);
        if (Array.isArray(got)) admitted.push(...got);
      } catch (err) {
        this.log(`图片预备失败（不影响文字）：${err?.message ?? err}`);
      }
    }

    if (admitted.length === 0) {
      // 开关开着但一张也没拿到 —— 这跟「关着」在观感上要区分开，
      // 否则用户会以为开关没生效。加一行说明，让她知道是「图没下来」而不是「没发图」。
      this.log('开了看图，但这一批的图一张都没拿到（下载失败或宿主拒收）');
      return plain;
    }

    this.log(`这一轮带 ${admitted.length} 张图一起投给模型`);
    const blocks = [{ type: 'text', text }];
    for (const item of admitted) {
      if (item?.ref) blocks.push({ type: 'image', attachment: item.ref });
    }
    return blocks;
  }

  /**
   * 跑一轮：投消息 → 轮询日志 → 拿到这一轮的正文。
   *
   * 关键在**怎么确定「这一轮结束了」**：投消息前先记下当前的 `turn` 序号，
   * 然后等一个**比它大**的 `turn/end`。不这么做的话，上一轮残留的
   * `turn/end` 会被当成本轮的结束，回复立刻返回空。
   *
   * @param {Array<{peerId:string, text:string, messageId?:string}>} batch
   *   一批（通常是连发的几句）。多条用换行拼接 —— 模型看得懂「这是连发的几句」。
   */
  async _runTurn(batch, peerId = '') {
    const agent = await this._ensureAgent();
    const session = agent.session;
    if (!session || typeof session.snapshotEvents !== 'function') {
      throw new Error('Agent 没有可读的会话日志');
    }

    const before = session.snapshotEvents();
    const lastTurn = lastTurnNumber(before);
    const startSeq = Number(session.seq ?? 0);

    const msgs = Array.isArray(batch) ? batch : [batch];
    const text = msgs
      .map((m) => String(m?.text ?? ''))
      .filter(Boolean)
      .join('\n');
    const firstId = msgs[0]?.messageId;

    // ── 图片：投递前先问开关 ──
    //
    // 关着的时候**一个字节都不上去**：content 里只有文字，模型看到的就是
    // `[图1]` 这个占位符。它会老实说「看不到图」，而不是凭占位符瞎猜。
    // 开着才下载 + 交给宿主附件服务 + 拼成 image part。
    const content = await this._buildContent(msgs, text);

    // ── 补一句「这是 QQ」的场景说明 ──
    //
    // 为什么必须说：`ask_user_question` 在 DSH 里会弹输入框等主人填，
    // 而 QQ 那边**没有这个界面**。她一旦调它，整轮就卡在那儿，
    // 对面什么也看不见，直到主人在 DSH 里手动跳过
    // （2026-11-05 实测：卡了 40 秒，主人以为她没回）。
    //
    // 放在用户消息末尾、而不是系统提示里：改系统提示要动 preset，
    // 而这里只需要让她这一轮知道「对面看不见你的问题」。
    content.push({
      type: 'text',
      text:
        '（这条消息来自 QQ，是一个手机聊天窗口，不是 DSH 面板。' +
        '照常聊天就好：想问什么、想确认什么，直接用一句话问出来，就像平时发消息那样。' +
        '像「你在干嘛」「要不要我给你看看」这种反问和追问都欢迎，别只做陈述。' +
        '唯一不方便的是弹窗式的提问界面 —— 对面看不到，所以别用它，把问题写在话里就行。）',
    });

    // 投消息。followup = 「排在这一轮之后」，正好是对话语义。
    const userMessage = {
      role: 'user',
      id: `qq-${firstId || Date.now()}`,
      content,
      source: { kind: 'user' },
      createdAt: Date.now(),
    };

    // 记下「这一轮用的是谁」，忙的时候 `enqueueBatch` 要靠它 steer。
    this._runningAgent = agent;
    this._turnPeerId = String(peerId ?? '');
    try {
      agent.followup(userMessage);
      // **只有投出去了才算「一轮在进行中」。** 在那之前 steer 是无效的。
      this.turnInFlight = true;
    } catch (err) {
      this._runningAgent = null;
      this.turnInFlight = false;
      throw new Error(`投递消息失败：${err?.message ?? err}`);
    }

    // 轮询等这一轮结束。
    //
    // **软超时，不是硬超时。** 早先 `maxWaitMs` 一到就抛「等这一轮超时」，
    // 回复直接丢掉 —— 可那一轮并没有失败，它只是在跑工具（生图跑六分半，
    // 实测 2026-11-03）。丢掉的是真实产出，而且用户完全看不出来为什么。
    //
    // 现在：过了 `maxWaitMs` 只记一条日志（说明她在忙），继续等；
    // 只有过了 `maxHardWaitMs` 才真的放弃 —— 那个值要大到"基本不会触发"。
    const softDeadline = Date.now() + this.maxWaitMs;
    const hardDeadline = Date.now() + this.maxHardWaitMs;
    let finishedTurn = null;
    let warned = false;
    // 「先说一句」：她跑很久的时候，插件替她垫一句，别让对面干等。
    // 只垫一次；垫完这一轮继续跑，真正的图/正文还是等跑完再发。
    // 现读：面板上改了「垫话时长」，下一轮就生效（#20）。
    const bridgeAfterMs = Number(this.chattyNow.bridgeAfterMs) || 0;
    const bridgeDeadline = bridgeAfterMs > 0 ? Date.now() + bridgeAfterMs : 0;
    let bridged = bridgeDeadline === 0;

    // ── 边跑边说 ──
    //
    // 早先只在 `turn/end` 之后发**最后一条**。问题（2026-11-05 实测）：
    // 她先说「在呀，主人叫本鱼做什么？」，接着又去调工具问问题 ——
    // 那一句永远等不到「结束」，于是被丢掉，主人只看到一片安静。
    //
    // 现在每轮询一次就把**还没发过的** assistant 正文发出去。
    // 这样她说一句就发一句，中途卡住也不会让前面的话消失。
    const sentSeq = new Set();
    let sentAny = false;
    const flushNew = async () => {
      const events = session.snapshotEvents();
      for (const ev of events) {
        if (Number(ev.seq) < startSeq) continue;
        if (ev.type !== 'assistant/message') continue;
        const turn = Number(ev.data?.turn);
        if (!Number.isFinite(turn) || turn <= lastTurn) continue;
        const seq = Number(ev.seq);
        if (sentSeq.has(seq)) continue;
        const text = blocksToText(ev.data?.message?.content);
        if (!text.trim()) continue;
        sentSeq.add(seq);
        if (looksLikeDraft(text)) {
          this.log(`跳过一段像草稿的正文：${text.slice(0, 40)}`);
          continue;
        }
        this.log(`边说边发：${text.slice(0, 30)}`);
        await this._sendReply(text.trim(), this._turnPeerId);
        sentAny = true;
      }
    };

    while (Date.now() < hardDeadline) {
      await sleep(POLL_MS);
      const events = session.snapshotEvents();
      for (const ev of events) {
        if (Number(ev.seq) < startSeq) continue;
        if (ev.type !== 'turn/end') continue;
        const turn = Number(ev.data?.turn);
        if (Number.isFinite(turn) && turn > lastTurn) {
          finishedTurn = turn;
          break;
        }
      }

      // 先把这一轮里新出现的正文发出去（无论是否已经结束）
      try {
        await flushNew();
      } catch (err) {
        this.log(`边说边发失败（不影响这一轮继续跑）：${err?.message ?? err}`);
      }

      if (finishedTurn !== null) break;

      // ── 「先说一句」──
      //
      // 她生一张图能跑五六分钟。那段时间对面完全安静，观感像掉线。
      // 真人是会吭一声的：「等下，我弄一下」。这句由插件垫，
      // 不等模型 —— 模型此时正忙着调工具，没法插话。
      //
      // 只垫一次；垫完继续等，真正的图/正文照旧发。
      if (!bridged && Date.now() > bridgeDeadline) {
        bridged = true;
        const line = pickBridgeLine({ last: this._lastBridgeLine });
        if (line) {
          this._lastBridgeLine = line;
          this.log(`她还在忙，先垫一句：${line}`);
          try {
            await this.sendOut(line, { peerId: this._turnPeerId });
          } catch (err) {
            this.log(`垫话失败（不影响这一轮）：${err?.message ?? err}`);
          }
        }
      }

      if (!warned && Date.now() > softDeadline) {
        warned = true;
        this.log(`这一轮已经跑了 ${Math.round(this.maxWaitMs / 1000)}s 还没结束（多半在跑工具），继续等`);
      }
    }

    if (finishedTurn === null) {
      this.turnInFlight = false;
      throw new Error(`等这一轮超时（已等 ${Math.round(this.maxHardWaitMs / 60000)} 分钟）`);
    }

    // **`turn/end` 一出现就立刻关掉 steer 窗口。**
    //
    // 这是 2026-11-03 实测踩到的真坑：那一轮已经结束了，我们还以为在跑，
    // 于是把新消息 `steer` 进一个**已结束**的 turn。DSH 的处理是
    //   splice(target:'next-step', inserted:[...])
    //   splice(target:'next-step', removedCount:1, inserted:[])   ← 紧跟着被撤销
    // 撤销之后那条用户消息**没有落进会话日志** —— 既没进这一轮，也没开下一轮，
    // 消息凭空消失（主人截图里「你说，人类是什么呢」就是这样丢的）。
    //
    // 注意：`_runningAgent` 仍然留到发送结束（那是给 `deliver` 用的），
    // 但 `turnInFlight` 必须在这一刻变成 false —— 它代表「还能 steer 吗」。
    this.turnInFlight = false;

    // ── 收尾：把最后一段补发出去 ──
    //
    // 循环里已经边跑边发了，这里只补「最后一条还没来得及发」的情况
    // （比如它和 `turn/end` 出现在同一次快照里）。
    // `sentSeq` 保证不会重复发同一段。
    try {
      await flushNew();
    } catch (err) {
      this.log(`收尾补发失败：${err?.message ?? err}`);
    }

    // **回合以 error 结束时要抛出来，不能当成「成功但没说话」。**
    // 否则面板只会显示「这一轮没有产生可发送的正文」，
    // 真正的原因（比如 `prompt variable "{{model}}" has no value`）被吞掉 ——
    // 2026-11-03 就是因为这个，排查多绕了一圈。
    const events2 = session.snapshotEvents();
    const endEv = events2.find(
      (ev) => ev.type === 'turn/end' && Number(ev.data?.turn) === finishedTurn,
    );
    const reason = endEv?.data?.reason;
    if (reason && reason.kind !== 'completed' && reason.kind !== 'max-tokens') {
      const msg = reason.error?.message ?? reason.kind;
      throw new Error(`这一轮没跑成：${msg}`);
    }

    // 已经边说边发过了 —— 告诉 `_drain` 别重复发、也别报「没有正文」。
    this._sentThisTurn = sentAny;
    return '';
  }

  /**
   * 往**指定会话**里投一句话，不经过 QQ 队列、不发回 QQ。
   *
   * 用途：周期性整理。那句「该整理了」是插件递给房间里的模型的一条指令，
   * 不是主人说的话 —— 所以它不该在 QQ 上出现，也不该占用对话队列。
   *
   * @param {string} sessionId
   * @param {string} text
   * @param {{timeoutMs?:number}} [opts]
   */
  async deliver(sessionId, text, { timeoutMs = 1800000 } = {}) {
    const agents = this.getAgents?.();
    if (!agents) throw new Error('宿主没有提供 agents 服务');

    let agent = agents.get?.(sessionId);
    if (!agent) {
      // 同样必须带模型：`{{model}}` 取自 `agent.options.model`，
      // 不带就会在拼人格段时炸（整理这条路上一样会踩，别再漏第二次）。
      const agentOptions = this._defaultAgentOptions();
      const handle = await agents.resume({
        resumeSessionId: sessionId,
        ...(agentOptions ? { agentOptions } : {}),
      });
      agent = handle.agent;
    }

    const session = agent.session;
    if (!session || typeof session.snapshotEvents !== 'function') {
      throw new Error('Agent 没有可读的会话日志');
    }

    const before = session.snapshotEvents();
    const lastTurn = lastTurnNumber(before);
    const startSeq = Number(session.seq ?? 0);

    agent.followup({
      role: 'user',
      id: `tidy-${Date.now()}`,
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
      createdAt: Date.now(),
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const events = session.snapshotEvents();
      for (const ev of events) {
        if (Number(ev.seq) < startSeq) continue;
        if (ev.type !== 'turn/end') continue;
        const turn = Number(ev.data?.turn);
        if (!Number.isFinite(turn) || turn <= lastTurn) continue;
        // 跟 `_runTurn` 一样：error 结束要抛，不能当成跑完了
        const reason = ev.data?.reason;
        if (reason && reason.kind !== 'completed' && reason.kind !== 'max-tokens') {
          throw new Error(`整理这一轮没跑成：${reason.error?.message ?? reason.kind}`);
        }
        return { ok: true, turn };
      }
    }
    throw new Error('整理这一轮超时');
  }

  snapshot() {
    return {
      busy: this.busy,
      turnInFlight: this.turnInFlight,
      queued: this.queue.length,
      sessionId: this.getSessionId(),
      turns: this.turns,
      last: this.last,
    };
  }
}

function sleep(ms) {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    t?.unref?.();
  });
}

/** 日志里最大的轮次号（没有就是 0）。 */
function lastTurnNumber(events) {
  let max = 0;
  for (const ev of events ?? []) {
    if (ev?.type !== 'turn/end') continue;
    const n = Number(ev.data?.turn);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

/** ContentBlock[] → 纯文本。只要 text 块，工具调用不算她说的话。 */
export function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}

/**
 * 这段正文像不像「写给自己看的草稿」。
 *
 * 为什么要这个：模型偶尔把思考写进 text 块、而不是最终回复
 * （2026-11-03 抓到两条真案例，整段都是「主人说好饿……别端。草稿：……」）。
 * 不拦的话就原样发到 QQ 上 —— 思维外露。
 *
 * 判据**只看结构，不猜语义**：下面这些串在正常回复里极少成对出现，
 * 但在草稿里几乎必然出现。宁可偶尔漏发一条（日志里有记录），
 * 也不要把半成品发到主人手机上。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeDraft(text) {
  const t = String(text ?? '');
  if (!t.trim()) return false;

  // 明确的草稿标记：一出现就判定
  if (/草稿[:：]/.test(t)) return true;

  // 自我指令腔：「别端」「要短」「带一点」「然后「……」」这类写作计划。
  // 「短。」单独成句也是计划（草稿里常这么写），所以单列一条。
  const plans = [/别(端|端着|太长)/, /(要|得)短/, /^短[。，,]/m, /短[。，,]\s*[可以需]/,
    /带一点/, /可以(有|更)/, /然后「/];
  const hits = plans.filter((re) => re.test(t)).length;

  // 元叙述：在「谈论用户」而不是「对用户说话」。
  // 「用户说/他说/他问」这种第三人称转述，正常回复里几乎不会出现。
  //
  // 早先这里还硬编码了本鱼和主人 —— 那是这套系统第一个用户的自称，
  // 别人的助手叫别的名字，那两条正则永远不命中，等于白写。改成通用的第三人称。
  const meta = [/用户(说|问|又)/, /(他|她)(说|问|又想)/, /这是(问|在)/];
  const metaHits = meta.filter((re) => re.test(t)).length;

  // 有元叙述 + 任一写作计划 → 草稿。
  // 单靠「要短」「带一点」不判（正常回复也可能这么说），
  // 必须有「在对别人描述用户说了什么」这个信号压舱。
  return metaHits >= 1 && hits >= 1;
}
