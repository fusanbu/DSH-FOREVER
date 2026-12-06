/**
 * 「现在有没有回合在跑」—— 给入睡判断用的闸。
 *
 * ── 为什么单独一个文件（2026-11-15）──
 *
 * 这套逻辑在 `index.js` 里藏了两次错误，两次都是**真库上被顶了一整天**才发现：
 *
 *   1. 先是反了：睡着时读冻结的 energy，整夜不动、醒来跳变。
 *   2. 又是这里：用整数计数器做「开始/收尾一对一配对」，
 *      宿主一次中断就让数字挂住，保底的门被顶死，
 *      11-14 下午到 11-15 中午 `sleep-skip: busy-turn` 连跳 183 次，
 *      精神掉到 0 也没睡。
 *
 * 抽出来的理由很实际：**在 index.js 里它没法测**。
 * 那段依赖 ctx、agent、事件总线，而真正的判据只有三条：
 * 幂等、超时失效、见底不看门。那三条用纯函数就能钉死。
 *
 * ── 三条判据 ──
 *
 *   1. **幂等**：同一会话重复开始只更新时间戳，不会累积成 2、3、4。
 *      （宿主重复 `claimed` 是真实发生过的）
 *   2. **超时失效**：超过 `staleMs` 还没收尾，视为那个事件丢了，不算数。
 *      一个回合跑了半小时还没结束，那不是「还在跑」，是记录坏了。
 *   3. **见底无条件**：精神 < 1 时不看这道闸 —— 那不是「她还在说话」，
 *      是真的撑不住了。保底的意义就在于它不能被任何闸挡住。
 */

/** 一个回超过这么久还在「跑」，就是收尾事件丢了。 */
export const TURN_STALE_MS = 30 * 60 * 1000;

export class TurnGuard {
  /** @type {Map<string, number>} sessionId → 开始时刻 */
  #turns = new Map();

  constructor({ staleMs = TURN_STALE_MS, now = () => Date.now() } = {}) {
    this.staleMs = staleMs;
    this.now = now;
  }

  /** 这一轮开始。同一会话重复调用是幂等的。 */
  begin(sessionId) {
    const sid = String(sessionId ?? '') || 'unknown';
    this.#turns.set(sid, this.now());
    return this;
  }

  /** 这一轮收尾。没记录过也无害。 */
  end(sessionId) {
    const sid = String(sessionId ?? '') || 'unknown';
    this.#turns.delete(sid);
    return this;
  }

  /** 清掉某个会话（插件卸载、会话被关掉时调用）。 */
  clear(sessionId) {
    if (sessionId === undefined) {
      this.#turns.clear();
      return this;
    }
    return this.end(sessionId);
  }

  /** 顺手清超时的，返回「真正还在跑」的数量。 */
  count() {
    const now = this.now();
    for (const [sid, at] of [...this.#turns]) {
      if (!(Number(at) > 0) || now - Number(at) > this.staleMs) this.#turns.delete(sid);
    }
    return this.#turns.size;
  }

  /** 有没有回合在跑。 */
  busy() {
    return this.count() > 0;
  }

  /**
   * 现在能不能入睡。
   *
   * @param {{force?: boolean, energy?: number, dyingBelow?: number}} opts
   *   `force` 为主人主动叫她说一句（面板「现在催一下」/ `forever_beat tick`）——
   *   那一下不该判成「她睡了」。
   * @returns {{allowed:boolean, reason:string, turns:number}}
   */
  canSleep({ force = false, energy = Infinity, dyingBelow = 1 } = {}) {
    if (force) return { allowed: false, reason: 'forced', turns: this.count() };
    const turns = this.count();
    // 见底：那不是选择，是撑不住。任何闸都不该挡住它。
    if (Number(energy) < Number(dyingBelow)) {
      return { allowed: true, reason: 'dying', turns };
    }
    if (turns > 0) return { allowed: false, reason: 'busy-turn', turns };
    return { allowed: true, reason: 'idle', turns };
  }
}
