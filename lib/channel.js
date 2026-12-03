/**
 * 通知通道抽象（P0）。
 *
 * 一句话：**大脑只有一份，通道只是进出的一根线。**
 * QQ 收到的每条消息就是一条普通 episode，只多两个字段 `source` / `peerId`；
 * 编码、注入、检索、衰减全部走现有代码路径，一行记忆逻辑都不新写。
 *
 * 为什么要有这层：OneBot 只是 QQ 的一个实现。将来接微信、邮件、短信，
 * 是「新增一个实现类」，不是「改一遍记忆系统」。
 *
 * 零依赖：WebSocket 用 Node 22+ 的全局客户端，不引 ws 包。
 * 宿主半侧立过「不 import zod」的规矩，这里同样一个包都不引。
 */

/** 通道状态机的取值。面板上的状态灯直接映射这几个。 */
export const CHANNEL_STATE = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  ONLINE: 'online',
  DEGRADED: 'degraded',
};

/**
 * 一条通道消息。
 *
 * @typedef {object} MessageEvent
 * @property {string} channel     通道名（qq / local / …）
 * @property {string} peerId      对端身份。QQ 是 user_id
 * @property {string} text        正文（已从消息段拍平）
 * @property {number} timestamp   毫秒
 * @property {string} [messageId] 幂等键。同一 message_id 只编一次码
 * @property {string} [nickname]
 * @property {object} [raw]       原始事件，排障用
 */

/**
 * 平台自身通道（DSH 面板内）。
 *
 * 它永远可用 —— 这是降级兜底的锚点。心跳开口发不出去时，
 * 至少还能落回宿主自己的界面，主动性不会因为外部通道挂掉而中断。
 */
export class LocalChannel {
  constructor({ notify } = {}) {
    this.name = 'local';
    this.state = CHANNEL_STATE.ONLINE;
    this._notify = typeof notify === 'function' ? notify : null;
    /** 落进本地通道的消息，面板可以取走展示。 */
    this.outbox = [];
  }

  async connect() {
    this.state = CHANNEL_STATE.ONLINE;
    return true;
  }

  isOnline() {
    return true;
  }

  /**
   * @param {{peerId?: string, text: string}} message
   */
  async sendMessage(message) {
    const row = {
      channel: 'local',
      peerId: String(message?.peerId ?? 'owner'),
      text: String(message?.text ?? ''),
      at: Date.now(),
    };
    this.outbox.push(row);
    // 只留最近 200 条：这是个提示队列，不是消息存档。
    if (this.outbox.length > 200) this.outbox.splice(0, this.outbox.length - 200);
    try {
      this._notify?.(row);
    } catch {
      /* 通知失败不能影响发送结果 */
    }
    return { ok: true, channel: 'local', messageId: `local-${row.at}` };
  }

  /** 本地通道没有「收到消息」这回事，恒为空。 */
  pollEvents() {
    return [];
  }

  onDisconnect() {
    /* 本地通道不会断开 */
  }
}

/**
 * 心跳开口的路由：**QQ 优先，本地兜底。**
 *
 * 三条规矩：
 *   1. 发送前先探活，不探就发 = 大概率超时 10 秒然后丢一句话；
 *   2. 任何一环失败都降级到 LOCAL，日志留一行，**绝不因为通道挂掉丢开口**；
 *   3. LOCAL 永远在列表最后 —— 它不会失败，所以它兜得住。
 *
 * 移植自《记忆插件设计方案》§4.5 的 HeartbeatRouter，逻辑没改，只换了语言。
 */
export class HeartbeatRouter {
  /**
   * @param {{channels: Array<{name:string,isOnline:()=>boolean,sendMessage:Function}>, log?: (msg:string)=>void}} opts
   */
  constructor({ channels = [], log } = {}) {
    this.channels = channels.filter(Boolean);
    this.log = typeof log === 'function' ? log : () => {};
  }

  /** 当前首选通道名。用于面板显示「现在会发到哪」。 */
  preferred() {
    const first = this.channels.find((c) => this._alive(c));
    return first?.name ?? null;
  }

  _alive(channel) {
    try {
      return channel?.isOnline?.() === true;
    } catch {
      return false;
    }
  }

  /**
   * 发一条。
   *
   * @param {{peerId?:string, text:string}} message
   * @returns {Promise<{ok:boolean, channel:string|null, degraded?:boolean, error?:string}>}
   */
  async send(message) {
    let lastError = null;
    let degraded = false;

    for (const channel of this.channels) {
      if (!this._alive(channel)) {
        // 只有排在 LOCAL 之前、且本来是首选的那条，掉线才算「降级」。
        if (channel.name !== 'local') degraded = true;
        continue;
      }
      try {
        const result = await channel.sendMessage(message);
        if (result?.ok === false) throw new Error(result.error ?? '发送被拒绝');
        if (degraded) this.log(`通道降级：已改由 ${channel.name} 发送`);
        return { ok: true, channel: channel.name, degraded, messageId: result?.messageId };
      } catch (err) {
        lastError = err;
        degraded = true;
        this.log(`${channel.name} 发送失败，尝试下一条：${err?.message ?? err}`);
      }
    }

    return { ok: false, channel: null, degraded, error: lastError?.message ?? '没有可用通道' };
  }
}
