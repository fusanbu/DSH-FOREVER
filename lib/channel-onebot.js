/**
 * OneBot 11 适配器（P1）—— QQ 通道的实现。
 *
 * 连接形态：**正向 WebSocket 客户端**。NapCat 那边开一个 WS 服务端（只绑 127.0.0.1），
 * 我们连过去。为什么不反过来：反向 WS 要 NapCat 主动连我们，那就是把「谁先起来」
 * 变成一个必须协调的启动顺序问题；正向连接下，DSH 先起也罢、NapCat 先起也罢，
 * 谁后到谁重试，天然收敛。
 *
 * 零依赖：用 Node 22+ 的全局 `WebSocket`，不引 ws 包。
 *
 * 三条护栏（都是实测踩过才知道要写的）：
 *   1. **自环过滤**：她自己在 QQ 上发的消息不回灌记忆。reportSelfMessage 关着，
 *      但版本之间行为不一致，这一层必须自己挡。
 *   2. **幂等**：以 `message_id` 为键。重连补拉、NapCat 重推都可能给同一条两次。
 *   3. **白名单**：只认配置里那几个号。其余消息**连日志都不打全文** ——
 *      那是别人说的话，不该落在我们的磁盘上。
 */
import { CHANNEL_STATE } from './channel.js';

/** 默认端口。NapCat 的 OneBot WS 服务端常用 3001，跟我们自己的 3001 不冲突。 */
const DEFAULT_PORT = 3001;

/** 单次发送超时。10 秒还没回执就判失败，交给上层降级。 */
const SEND_TIMEOUT_MS = 10000;

/** 重连退避：1s → 2s → 4s → 8s → 16s → 30s 封顶。抖动 ±20% 防同时重连。 */
function backoffMs(attempt) {
  const base = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
  const jitter = base * 0.2 * (Math.random() * 2 - 1);
  return Math.round(base + jitter);
}

/**
 * 连续失败多少次之后放弃重连。
 *
 * ── 2026-11-08 加：不再无限重连 ──
 *
 * 原来退避到 30 秒封顶就一直转下去，永远不停。两个场景会变成「无限」：
 *   · NapCat 进程被看门狗停掉了（登录态失效）——端口根本没人听，重连一万次也一样；
 *   · 进程压根没拉起来（读不到版本号时 startQq 会跳过拉进程）。
 * 面板上看着不停「重连（第 6 次）」，其实对面永远是空的。
 *
 * 10 次退避累计约 3 分钟（1+2+4+8+16+30×5），够覆盖「NapCat 正在起来」的正常等待。
 * 放弃之后 `stopped = true`，要重连得显式 connect()（面板点「启动/重新登录」）——
 * 也就是主人记得的那种「连不上就别再试了」。
 */
const MAX_RECONNECT_ATTEMPTS = 10;

/**
 * 把 OneBot 的 message 段拍平成纯文本。
 *
 * 为什么不留 CQ 码：L3 存的是「他说了什么」，不是「这条消息怎么编码的」。
 * 图片/表情用占位符表示存在感，但正文只留人真正读到的那部分。
 *
 * ── 图片带编号（2026-11-04）──
 *
 * 一条消息里可能有几张图，`[图片][图片][图片]` 分不出是哪张。
 * 编号之后正文里写 `[图1][图2]`，跟 `extractImages` 返回的数组下标对得上 ——
 * 模型想说「第二张里那个按钮」时有东西可指。
 *
 * ── 引用段要提取（2026-11-04）──
 *
 * 早先 `reply` 整个丢掉，理由是「位置信息没有语义价值」。位置确实没有，
 * 但**被引用的那句话有**：「他引用着自己昨天说的话说『就是这个』」，
 * 不提取就只剩一个「就是这个」，谁也接不上。
 */
export function flattenMessage(message) {
  if (typeof message === 'string') return message;
  if (!Array.isArray(message)) return '';
  const parts = [];
  let imageIndex = 0;
  for (const seg of message) {
    if (!seg || typeof seg !== 'object') continue;
    switch (seg.type) {
      case 'text':
        parts.push(String(seg.data?.text ?? ''));
        break;
      case 'face':
        parts.push('[表情]');
        break;
      case 'image':
        imageIndex += 1;
        parts.push(`[图${imageIndex}]`);
        break;
      case 'record':
        parts.push('[语音]');
        break;
      case 'video':
        parts.push('[视频]');
        break;
      case 'file':
        parts.push('[文件]');
        break;
      case 'at':
        parts.push(`@${seg.data?.qq ?? ''}`);
        break;
      case 'reply': {
        // 引用正文。OneBot 的实现给法不一：有的给 text，有的只给 id。
        // 只取能直接读到的，读不到就算了 —— 不去反查（那要额外一次接口调用）。
        const quoted = String(seg.data?.text ?? seg.data?.summary ?? '').trim();
        if (quoted) parts.push(`「引用：${quoted.slice(0, 100)}」`);
        break;
      }
      default:
        break;
    }
  }
  return parts.join('').trim();
}

/**
 * 从消息段里提图片，交给上层下载存档。
 *
 * **不改正文逻辑**，只把「有哪些图、去哪儿拿」这件事单独提出来 ——
 * 这样下载失败也伤不到文字链路，两边互不牵连。
 *
 * 字段来源（NapCat 实测）：
 *   · `url`     —— QQ 的临时地址，几分钟到几十分钟就失效
 *   · `file`    —— 文件名，偶尔带内容线索（截图工具的命名）
 *   · `file_id` —— 给 `get_image` 用的句柄
 *
 * @param {unknown} message OneBot 的 message 段数组
 * @returns {Array<{index:number, url:string|null, file:string|null, fileId:string|null, summary:string|null}>}
 *   `index` 从 1 开始，和正文里的 `[图N]` 对齐。
 */
export function extractImages(message) {
  if (!Array.isArray(message)) return [];
  const out = [];
  let index = 0;
  for (const seg of message) {
    if (!seg || typeof seg !== 'object' || seg.type !== 'image') continue;
    index += 1;
    const data = seg.data ?? {};
    out.push({
      index,
      url: data.url ? String(data.url) : null,
      file: data.file ? String(data.file) : null,
      fileId: data.file_id ? String(data.file_id) : null,
      summary: data.summary ? String(data.summary) : null,
    });
  }
  return out;
}

/**
 * @typedef {object} OneBotOptions
 * @property {string} [host]         默认 127.0.0.1
 * @property {number} [port]         默认 3001
 * @property {string} [token]        NapCat 那边配的 access token
 * @property {string[]} [allowList]  允许的 QQ 号（字符串）
 * @property {(msg:object)=>void} [onMessage]  收到一条合规私聊
 * @property {(state:string, detail?:object)=>void} [onState]
 * @property {(m:string)=>void} [log]
 */
export class OneBotChannel {
  /** @param {OneBotOptions} opts */
  constructor(opts = {}) {
    this.name = 'qq';
    this.host = opts.host || '127.0.0.1';
    this.port = Number(opts.port) || DEFAULT_PORT;
    this.token = opts.token || '';
    this.allowList = new Set((opts.allowList ?? []).map((v) => String(v).trim()).filter(Boolean));
    this.onMessage = typeof opts.onMessage === 'function' ? opts.onMessage : null;
    this.onState = typeof opts.onState === 'function' ? opts.onState : null;
    this.log = typeof opts.log === 'function' ? opts.log : () => {};

    this.state = CHANNEL_STATE.DISCONNECTED;
    /** @type {WebSocket | null} */
    this.ws = null;
    this.seq = 0;
    /** @type {Map<string, {resolve:Function, reject:Function, timer:any}>} */
    this.pending = new Map();
    this.attempt = 0;
    /** 关掉之后不再自动重连 —— 用户点「断开」不该被自己拉回来。 */
    this.stopped = true;
    this.selfId = null;
    /** 最近见过的 message_id，做幂等。只留一个滑动窗口，不是永久账本。 */
    this.seen = new Set();
    this.connectedAt = 0;
    this.lastError = null;
    this._reconnectTimer = null;
  }

  /** @param {string} next @param {object} [detail] */
  _setState(next, detail) {
    if (this.state === next) return;
    this.state = next;
    try {
      this.onState?.(next, detail);
    } catch {
      /* 状态回调失败不该打断连接 */
    }
  }

  isOnline() {
    return this.state === CHANNEL_STATE.ONLINE && this.ws?.readyState === 1;
  }

  /**
   * 连接。失败不抛 —— 抛出去只会让调用方以为「配置错了」，
   * 而实际上 NapCat 可能只是还没起来。改成自动重连，状态灯自己会说话。
   *
   * **这里是唯一的重连复位点**：上一次「放弃重连」的计数在这里清零，
   * 所以面板点「启动 / 重新登录」永远能从干净状态再试一轮。
   */
  async connect() {
    this.stopped = false;
    this.attempt = 0;
    this.lastError = null;
    this._open();
    return true;
  }

  _open() {
    if (this.stopped) return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;

    const url = `ws://${this.host}:${this.port}`;
    this._setState(CHANNEL_STATE.CONNECTING, { url });

    let ws;
    try {
      // WebSocket 的第二个参数在 Node 里是 protocols；鉴权头走 init.headers。
      // Node 的全局 WebSocket 没有实现自定义 header，所以 token 走 NapCat
      // 支持的 Authorization 查询/头两种方式里的**头方式**需要 undici 的支持。
      // 实测：Node 24 的全局 WebSocket 构造函数接受 (url, { headers })。
      ws = new WebSocket(url, { headers: this.token ? { Authorization: `Bearer ${this.token}` } : {} });
    } catch (err) {
      this.lastError = String(err?.message ?? err);
      this.log(`WS 建连失败：${this.lastError}`);
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      // 2026-11-26 #17：旧连接的延迟事件不能改新连接的状态。
      // 重连时上一个 ws 的 close/open 可能晚到几百毫秒，不挡住的话
      // 「已连上」会被一条旧 close 打回「掉线重连中」。
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.connectedAt = Date.now();
      this.lastError = null;
      this._setState(CHANNEL_STATE.ONLINE);
      this.log(`QQ 通道已连接 ${url}`);
      // 顺手取一次自己的号：自环过滤要靠它，而白名单可能还没配。
      this._call('get_login_info')
        .then((res) => {
          const id = res?.data?.user_id;
          if (id) this.selfId = String(id);
        })
        .catch(() => {});
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      this._handleFrame(ev);
    });
    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      // 浏览器/undici 的 error 事件几乎不含信息，真正的理由通常在 close 里。
      this.lastError = 'ws error';
    });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this._flushPending(new Error('连接已断开'));
      this.ws = null;
      // token 错时我们已经把状态写成 DEGRADED+fatal 了，这里别把它覆盖成「正常断开」——
      // 面板上「填错 token」和「NapCat 没开」是两件事，不能显示成同一个。
      if (this.lastError === 'token 验证失败') return;
      if (this.stopped) {
        this._setState(CHANNEL_STATE.DISCONNECTED, { code: ev?.code });
        return;
      }
      this._setState(CHANNEL_STATE.DEGRADED, { code: ev?.code, reason: ev?.reason });
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.stopped || this._reconnectTimer) return;
    // 连续失败到上限就停手，别再对着一个空端口转。
    // 面板会显示「重连已放弃」，要恢复得点「启动」（connect() 会把 attempt 清零）。
    if (this.attempt >= MAX_RECONNECT_ATTEMPTS) {
      this.lastError = `连续 ${this.attempt} 次重连失败，已放弃（NapCat 可能没在运行）`;
      this.log(`QQ 通道 ${this.lastError}。等手动启动。`);
      this.stopped = true;
      this._setState(CHANNEL_STATE.DISCONNECTED, {
        reason: this.lastError,
        gaveUp: true,
        attempts: this.attempt,
      });
      return;
    }
    const delay = backoffMs(this.attempt++);
    this.log(`QQ 通道 ${Math.round(delay / 1000)} 秒后重连（第 ${this.attempt} 次，最多 ${MAX_RECONNECT_ATTEMPTS} 次）`);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._open();
    }, delay);
    this._reconnectTimer?.unref?.();
  }

  _flushPending(err) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  /** @param {MessageEvent} ev */
  _handleFrame(ev) {
    let data;
    try {
      data = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch {
      return;
    }

    // 鉴权失败：**这一条实测过才知道**。token 错时 NapCat 照样接受 WS 握手，
    // 然后在每条请求上回 retcode 1403 且 `echo: null` —— 没有 echo 就匹配不到
    // 任何 pending，表现是「连上了、但每个动作都超时」，比直接连不上更难查。
    // 所以这里单独认它，并把它当致命错误处理：不重连（同一个 token 重连一百次也一样）。
    if (data?.retcode === 1403) {
      this.lastError = 'token 验证失败';
      this._flushPending(new Error(this.lastError));
      this._setState(CHANNEL_STATE.DEGRADED, { reason: this.lastError, fatal: true });
      this.stopped = true;
      try {
        this.ws?.close();
      } catch {
        /* 关不掉也不该抛 */
      }
      return;
    }

    // 接口回执
    if (data?.echo && this.pending.has(data.echo)) {
      const entry = this.pending.get(data.echo);
      this.pending.delete(data.echo);
      clearTimeout(entry.timer);
      if (data.retcode === 0 || data.status === 'ok') entry.resolve(data);
      else entry.reject(new Error(data.message || data.wording || `retcode ${data.retcode}`));
      return;
    }

    if (data?.post_type === 'message' && data.message_type === 'private') {
      this._handlePrivate(data);
    }
  }

  _handlePrivate(data) {
    const userId = String(data.user_id ?? '');
    const selfId = String(data.self_id ?? this.selfId ?? '');

    // 1) 自环：她自己发的，回灌就是死循环
    if (selfId && userId === selfId) return;

    // 2) 幂等
    const messageId = String(data.message_id ?? '');
    if (messageId) {
      if (this.seen.has(messageId)) return;
      this.seen.add(messageId);
      // 滑动窗口，留 500 条够挡重推了
      if (this.seen.size > 500) {
        const first = this.seen.values().next().value;
        this.seen.delete(first);
      }
    }

    // 3) 白名单。没配就等于「谁都收」—— 但面板上会显式警告一句。
    if (this.allowList.size > 0 && !this.allowList.has(userId)) return;

    const text = flattenMessage(data.message ?? data.raw_message ?? '');
    // 纯图消息没有正文（flattenMessage 会给出 `[图1]`，但纯文本消息的 raw_message 可能是字符串）。
    // 早先这里 `if (!text) return;` 会把「只发了一张图、没打字」整条丢掉 ——
    // 那正是最需要看图的情况。现在有图就放行。
    const images = extractImages(data.message);
    if (!text && images.length === 0) return;

    try {
      this.onMessage?.({
        channel: 'qq',
        peerId: userId,
        text,
        images,
        timestamp: Number(data.time) ? Number(data.time) * 1000 : Date.now(),
        messageId,
        nickname: String(data.sender?.card || data.sender?.nickname || ''),
        raw: data,
      });
    } catch (err) {
      this.log(`处理 QQ 消息失败：${err?.message ?? err}`);
    }
  }

  /** 调一个 OneBot 接口，等回执。 */
  _call(action, params = {}, timeoutMs = SEND_TIMEOUT_MS) {    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error('通道未连接'));
        return;
      }
      const echo = `ob-${++this.seq}`;
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`${action} 超时`));
      }, timeoutMs);
      timer?.unref?.();
      this.pending.set(echo, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ action, params, echo }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(err);
      }
    });
  }

  /** @param {{peerId:string, text:string, images?:string[]}} message */
  async sendMessage(message) {
    const userId = Number(message?.peerId);
    if (!Number.isFinite(userId)) return { ok: false, error: 'peerId 不是合法 QQ 号' };
    if (!this.isOnline()) return { ok: false, error: '通道未连接' };

    // 先把图片单独发出去，再发文字。
    //
    // 为什么分开：她生完图常把回复写成 `![自拍](<C:\…\x.png>)` ——
    // 那是**本机路径**，原样发到 QQ 上只会显示一串路径。OneBot 认的是
    // `{type:'image', data:{file:'file:///…'}}` 这种段，所以这里先抽出来单独发。
    // 图发失败不拦文字：宁可只有字，也别一个字都没有。
    const images = Array.isArray(message?.images) ? message.images : [];
    for (const file of images) {
      try {
        const url = file.startsWith('file://') ? file : `file:///${file.replace(/\\/g, '/')}`;
        await this._call('send_private_msg', {
          user_id: userId,
          message: [{ type: 'image', data: { file: url } }],
        });
      } catch (err) {
        this.log?.(`发图失败（继续发文字）：${err?.message ?? err}`);
      }
    }

    const text = String(message?.text ?? '');
    if (!text.trim()) return { ok: true, channel: 'qq', messageId: '', imagesOnly: images.length > 0 };
    try {
      const res = await this._call('send_private_msg', { user_id: userId, message: text });
      return { ok: true, channel: 'qq', messageId: String(res?.data?.message_id ?? '') };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  /** 探活：不只是 readyState，还问一次 NapCat 自己。 */
  async probe() {
    if (!this.isOnline()) return { online: false, reason: 'ws 未连接' };
    try {
      const res = await this._call('get_status', {}, 5000);
      return { online: res?.data?.online === true, raw: res?.data };
    } catch (err) {
      return { online: false, reason: String(err?.message ?? err) };
    }
  }

  /**
   * 「对方正在输入…」。
   *
   * 实测 NapCat 4.18.42 支持（`set_input_status` → `sendShowInputStatusReq`，
   * retcode 0）。event_type：1 = 正在输入，2 = 停止输入。
   *
   * 为什么值得做：她一轮要跑四十秒，这四十秒在手机上看是「已读不回」。
   * 一个会显示「正在输入」的四十秒，和一片死寂的四十秒，体感完全不同。
   * 这比拆气泡重要得多 —— 拆气泡治的是形态，这个治的是沉默。
   *
   * 失败不抛：这是锦上添花，NapCat 换了版本不支持也不该影响发消息。
   * @param {string} peerId
   * @param {boolean} typing
   */
  async setTyping(peerId, typing = true) {
    const userId = Number(peerId);
    if (!Number.isFinite(userId)) return { ok: false, error: 'peerId 不合法' };
    if (!this.isOnline()) return { ok: false, error: '通道未连接' };
    try {
      const res = await this._call('set_input_status', { user_id: userId, event_type: typing ? 1 : 2 }, 5000);
      return { ok: res?.retcode === 0, raw: res };
    } catch (err) {
      this.log(`正在输入状态设置失败（不影响发消息）：${err?.message ?? err}`);
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  /** 收消息走回调，不走轮询队列。这个方法是给抽象对齐用的。 */
  pollEvents() {
    return [];
  }

  disconnect() {
    this.stopped = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._flushPending(new Error('主动断开'));
    try {
      this.ws?.close();
    } catch {
      /* 关不掉也不该抛 */
    }
    this.ws = null;
    this._setState(CHANNEL_STATE.DISCONNECTED);
  }

  /** 给面板看的快照。 */
  snapshot() {
    return {
      name: 'qq',
      state: this.state,
      online: this.isOnline(),
      selfId: this.selfId,
      allowList: [...this.allowList],
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      url: `ws://${this.host}:${this.port}`,
      // 重连进度：面板靠这个说清「还在试 / 已经放弃」。
      // 放弃之后 attempts 停在 MAX_RECONNECT_ATTEMPTS，状态是 disconnected。
      attempts: this.attempt,
      maxAttempts: MAX_RECONNECT_ATTEMPTS,
      gaveUp: this.stopped && this.attempt >= MAX_RECONNECT_ATTEMPTS,
    };
  }
}
