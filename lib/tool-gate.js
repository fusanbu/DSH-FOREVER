/**
 * 工具按需出现：常驻的留，低频的到需要时才挂。
 *
 * ── 为什么 ──
 *
 * 工具表每轮随请求发出去，一个工具的「描述 + 参数说明」就是每轮的钱。
 * FOREVER 自己的十个工具（7 常驻 + 3 按需），对话里真正每轮都用的
 * 只有 search / read / encode / consolidate / contract / stats / beat 这几个。
 * 做梦一周一次、草稿箱偶尔、工坊更少 —— 它们平时挂着纯属浪费，
 * 尤其这套东西要给别的用户用的时候。
 *
 * ── 什么时候挂 ──
 *
 * 只认三种信号，全部由代码判断（不靠模型想起来）：
 *   1. **排期到点**：梦的 due 是算出来的，到点就挂。
 *   2. **状态满足**：草稿箱里有未整理的草稿，就挂 inbox。
 *   3. **用户提了**：消息里出现「做梦 / 整理记忆 / 草稿 / 技能」这类词，挂对应工具。
 *
 * 挂上之后给一段宽限（TTL），期间不撤 —— 因为「提示出现了」和「我真的用完」
 * 之间可能隔着好几个回合，中途撤掉会让 propose 之类的后续调用直接失联。
 *
 * ── 一条不可破的规则 ──
 *
 * **读取和写入记忆的工具永远不按需**（search / read / encode / consolidate / contract / stats / beat）。
 * 它们要是没挂上，我会安静地什么都不做 —— 那比多花点 token 糟得多。
 * 这里只对「低频且有明确触发时机」的工具生效。
 */

/** 永远挂着：记忆读写的主干。撤掉任何一个都会静默失效。 */
export const ALWAYS_ON = [
  'forever_search',
  'forever_read',
  'forever_encode',
  'forever_consolidate',
  'forever_contract',
  'forever_stats',
  'forever_beat',
];

/** 按需出现：名字 → 挂上之后保留多久（分钟）。 */
export const ON_DEMAND = {
  forever_dream: 24 * 60,
  forever_inbox: 24 * 60,
  forever_skill: 60,
};

/**
 * 用户提到什么，就该挂什么。
 *
 * 写得宽一点是有意的：多挂一次只是这一轮多几百字符；
 * 漏挂一次是「主人让我做个梦，我说我没有这个功能」——后者更糟。
 */
export const TRIGGERS = [
  { name: 'forever_dream', re: /做梦|做个梦|梦一场|入梦|闭馆|整理.{0,4}(记忆|库|档案)|收拾.{0,4}(记忆|库|档案)|整理一下/ },
  { name: 'forever_inbox', re: /草稿|存进记忆|人的梦|接住/ },
  { name: 'forever_skill', re: /技能|skill|工坊|proposal/i },
];

/** 从一句话里推断该挂哪些工具。纯函数，好测。 */
export function toolsForText(text) {
  const t = String(text ?? '');
  if (!t) return [];
  return TRIGGERS.filter((x) => x.re.test(t)).map((x) => x.name);
}

/**
 * 造一个闸门。`register(def)` 要返回注销函数（ctx.tools.register 就是这个形状）。
 *
 * `update()` 是**唯一**的决策入口：给状态，它自己算该挂谁、该撤谁。
 * 这样「什么时候挂」只有一处逻辑，面板、消息事件、定时器都往这里喂。
 */
export function createToolGate({ register, defs, now = () => Date.now() }) {
  const byName = new Map((defs ?? []).map((d) => [d.name, d]));
  /**
   * name → { dispose, until, userUntil }
   *
   * `until`：自动状态（排期到点 / 有草稿）给的宽限，到了就能撤。
   * `userUntil`：**用户点名**挂上的期限。两者必须分开记 —— 见下面 update 里的注释。
   */
  const mounted = new Map();

  const drop = (name) => {
    const cur = mounted.get(name);
    if (!cur) return false;
    try {
      cur.dispose?.();
    } catch {
      /* 注销失败不影响判断，下次 sweep 会再试 */
    }
    mounted.delete(name);
    return true;
  };

  const ensure = (name, ttlMinutes, { user = false } = {}) => {
    if (!byName.has(name)) return false;
    const ttl = Math.max(1, Number(ttlMinutes) || 60);
    const until = now() + ttl * 60000;
    const cur = mounted.get(name);
    if (cur) {
      cur.until = Math.max(cur.until, until);
      if (user) cur.userUntil = Math.max(Number(cur.userUntil) || 0, until);
      return false; // 已经在，没多花成本
    }
    const dispose = register(byName.get(name));
    mounted.set(name, { dispose, until, userUntil: user ? until : 0 });
    return true;
  };

  /**
   * 自动信号说「不需要了」时，要不要真的撤。
   *
   * ★ 2026-11-26 修的是这里：主人说「做个梦」→ 工具挂上（`userUntil` 24 小时），
   * 而注入缓存每 5 秒刷一次、每次都带着 `dueDream:false`（梦还没到排期）——
   * 以前那个 `else` 不区分挂载来源，抬手就卸。
   * 结果：主人话说完不到 5 秒，工具就从工具表里消失了，
   * 而 `gateNotice` 还在接下来十分钟里告诉模型「给你了 forever_dream」——
   * 模型照着去调，得到的是「没有这个工具」。
   */
  const shouldKeepForUser = (name) => {
    const cur = mounted.get(name);
    if (!cur) return false;
    return now() < (Number(cur.userUntil) || 0);
  };

  /**
   * @param {{dueDream?:boolean, drafts?:number, userText?:string}} state
   * @returns {{added:string[], removed:string[]}} 给日志/调试用
   */
  const update = (state = {}) => {
    const added = [];
    const removed = [];

    // 1) 梦：到点才挂；做完（due=false）就撤 —— 不留宽限，因为「做完了」是明确信号。
    //    键不传 = 这次不管（消息事件只关心「用户提了什么」）。
    //    ⚠ 但「主人点名唤出来的」不归这条管：用户点名有它自己的期限（userUntil）。
    if (state.dueDream !== undefined) {
      if (state.dueDream === true) {
        if (ensure('forever_dream', ON_DEMAND.forever_dream)) added.push('forever_dream');
      } else if (mounted.has('forever_dream') && !shouldKeepForUser('forever_dream')) {
        drop('forever_dream');
        removed.push('forever_dream');
      }
    }

    // 2) 草稿箱：有没整理的草稿才挂。同上：用户点名的留着。
    if (state.drafts !== undefined) {
      if (Number(state.drafts) > 0) {
        if (ensure('forever_inbox', ON_DEMAND.forever_inbox)) added.push('forever_inbox');
      } else if (mounted.has('forever_inbox') && !shouldKeepForUser('forever_inbox')) {
        drop('forever_inbox');
        removed.push('forever_inbox');
      }
    }

    // 3) 用户提了 —— 挂上，靠 TTL 自然退场。
    //    `user: true`：这条期限不受自动状态影响，只有「到点」能撤。
    for (const name of toolsForText(state.userText)) {
      if (ensure(name, ON_DEMAND[name], { user: true })) added.push(name);
    }

    // 4) 过期撤场。
    const t = now();
    for (const name of [...mounted.keys()]) {
      const st = mounted.get(name);
      if (!st) continue;
      if (t >= st.until) {
        drop(name);
        removed.push(name);
      }
    }

    return { added, removed };
  };

  const names = () => [...mounted.keys()].sort();
  const disposeAll = () => {
    for (const name of [...mounted.keys()]) drop(name);
  };

  return { update, names, disposeAll, drop, ensure };
}