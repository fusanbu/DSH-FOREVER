/**
 * 多会话隔离 + 自我快照上限/唤醒防冻：#21 的回归钉子。
 *   node verify-sessions.mjs
 *
 * 钉四件事：
 *   1. `makeSessionSlots`：分槽、LRU 淘汰（最多 50）、只读不建槽、del/clear；
 *   2. `index.js` 里预取 / 语义 / 心跳冲动**都按会话分槽**（不再是全局单槽）；
 *   3. `frozenSelf` 有 50 条上限；
 *   4. 唤醒那一轮：结算 1.5 秒没等完时 `freezeSelfFor` 返回 false → 不删 selfDirty，
 *      且 `freezeSelfFor` 在 `await next()` **之前**调用。
 */
import { readFile } from 'node:fs/promises';

const { makeSessionSlots } = await import('../lib/session-slots.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`);
  }
};

console.log('\n【1】分槽表：各会话各一格');
{
  const slots = makeSessionSlots(50);
  const a = slots.get('sid-a', () => ({ text: '' }));
  const b = slots.get('sid-b', () => ({ text: '' }));
  a.text = 'A 的预取';
  b.text = 'B 的预取';
  ok('两个会话互不覆盖', a.text !== b.text && slots.peek('sid-a').text === 'A 的预取');
  ok('槽键归一：null/undefined 都落到空串', slots.keyOf(null) === '' && slots.keyOf(undefined) === '');
  ok('peek 不存在的会话返回 null，且不建槽', slots.peek('sid-x') === null && slots.size === 2);
  slots.del('sid-a');
  ok('del 之后 peek 是 null', slots.peek('sid-a') === null && slots.size === 1);
}

console.log('\n【2】LRU：最多留 50 个，最久没用的先被淘汰');
{
  const slots = makeSessionSlots(50);
  for (let i = 0; i < 50; i += 1) slots.get(`s${i}`, () => ({ i }));
  ok('50 个都留着', slots.size === 50);
  // 碰一下 s0，它变成最新；再塞一个新的，被淘汰的应该是 s1。
  slots.get('s0');
  slots.get('s-new', () => ({ i: -1 }));
  ok('超过 50 之后最久没用的那个被淘汰', slots.peek('s1') === null, String(slots.size));
  ok('刚碰过的 s0 还在', slots.peek('s0') !== null);
  ok('总数永远是 50', slots.size === 50);
}

console.log('\n【3】index.js：三样运行时状态都按会话分槽');
{
  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('预取用 prefetchSlots（不再是全局 prefetch 单槽）', src.includes('const prefetchSlots = makeSessionSlots(50)'));
  ok('预取文本按 assembleCtx 的会话取槽', /prefetchText\s*=\s*\(assembleCtx\)/.test(src));
  ok('语义结果用 semanticSlots', src.includes('const semanticSlots = makeSessionSlots(50)'));
  ok('心跳冲动用 pendingImpulses（按会话）', src.includes('const pendingImpulses = makeSessionSlots(50)'));
  ok('旧的全局单槽变量已删干净', !/let pendingImpulse\s*=/.test(src) && !/const semantic\s*=\s*\{\s*text/.test(src));
  ok('冲动注入按 assembleCtx 取会话', src.includes('pendingImpulses.peek(id)'));
}

console.log('\n【4】frozenSelf 上限与唤醒防冻');
{
  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('frozenSelf 有 50 条上限', src.includes('FROZEN_SELF_MAX = 50'));
  ok('写入走 setFrozenSelf（带淘汰）', src.includes('const setFrozenSelf = (agentId, text)'));
  ok('结算函数返回「到底结算完没有」', /return which === 'done'/.test(src));
  ok('超时返回 false 时不删 selfDirty', /if \(await freezeSelfFor\(id\)\) selfDirty\.delete\(id\)/.test(src));
  // pre-step 里：先冻结，再交给下一个钩子。
  const at = src.indexOf("'agent/pre-step'");
  const seg = src.slice(at, at + 1400);
  const freezeAt = seg.indexOf('freezeSelfFor(id)');
  const nextAt = seg.indexOf('return next()');
  ok('freezeSelfFor 在 return next() 之前', freezeAt > 0 && nextAt > 0 && freezeAt < nextAt, `freeze@${freezeAt} next@${nextAt}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);