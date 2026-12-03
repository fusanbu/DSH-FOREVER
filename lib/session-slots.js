/**
 * 「按会话分槽」的小表：多开窗口时，每样运行时状态各看各的。
 *
 * ── 为什么要有它（2026-11-26 #21）──
 *
 * 预取结果、语义结果、心跳冲动原本各是**一个全局变量**。两个窗口同时聊天时：
 *   · A 刚算好的「这轮该递哪几篇档案」，被 B 那句话原样顶掉；
 *   · 切回 A 时贴上的是 B 的参考记忆 —— 看起来像她突然想起一件无关的事；
 *   · 心跳冲动更糟：它是「她要主动找谁说话」的由头，串了槽就会对着错误的人开口。
 *
 * 每个会话一个槽，最多留最近 `size` 个（LRU 淘汰）—— 窗口开得多也不会无限长。
 */

/**
 * @param {number} [size] 最多保留多少个会话（默认 50）
 */
export function makeSessionSlots(size = 50) {
  const map = new Map();
  const limit = Math.max(1, Number(size) || 50);
  const keyOf = (sid) => String(sid ?? '') || '';
  return {
    /** 把字符串归一成槽键（`undefined` / `null` 都是空串）。 */
    keyOf,
    /** 取槽（没有就建），顺带标记为最近使用。 */
    get(sid, init) {
      const key = keyOf(sid);
      let slot = map.get(key);
      if (!slot) {
        slot = typeof init === 'function' ? init() : { ...(init ?? {}) };
        map.set(key, slot);
      }
      // 先删再插 = 这次访问算「最近用过」。
      map.delete(key);
      map.set(key, slot);
      while (map.size > limit) map.delete(map.keys().next().value);
      return slot;
    },
    /** 只读：没有就返回 null，**不建槽**（读的时候不该往表里塞东西）。 */
    peek(sid) {
      return map.get(keyOf(sid)) ?? null;
    },
    /** 删掉一个槽（那一轮说完了 / 彻底清掉）。 */
    del(sid) {
      map.delete(keyOf(sid));
    },
    /** 清空全部。 */
    clear() {
      map.clear();
    },
    get size() {
      return map.size;
    },
    /** 当前所有槽键（旧 → 新）。测试与排查用。 */
    keys() {
      return [...map.keys()];
    },
  };
}