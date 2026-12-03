/**
 * 首次向导：超时不再「串轮」。#25 的回归钉子。
 *   node verify-wizard-cancel.mjs
 *
 * 钉三件事：
 *   1. 超时退出前调 `agent.cancel()` —— 不让没跑完的旧回合继续烧；
 *   2. 重试时**只认本次投递之后自己开始的那一轮**：上一轮迟到的 `turn/end`
 *      即使轮次号更大也不能被当成本次结果；
 *   3. 正常路径不受影响（该拿到的结果照旧拿到）。
 *
 * 跑法：node verify-wizard-cancel.mjs
 */
import { runWizard } from '../lib/wizard.js';

// sleep() 的定时器是 unref 的（插件里不能让它挡着进程退出），
// 纯测试进程会因此「没有句柄」直接退出。挂一个保活定时器，跑完再清。
const keepAlive = setInterval(() => {}, 1000);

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

const GOOD = JSON.stringify({ selfName: '小蓝', userName: '老板', genome: '# 小蓝', contracts: '- 甲' });

/**
 * 假宿主。事件由测试自己按时间推进 —— 这样才能模拟「上一轮迟到结束」。
 *
 * @param {object} opts
 * @param {(ctx:any)=>void} opts.onFollowup 每次投递后怎么演
 */
function makeHarness({ onFollowup }) {
  const sessionId = 'sess-cancel-test';
  const events = [];
  let seq = 0;
  const sent = [];
  const calls = { cancel: 0 };

  const push = (ev) => {
    seq += 1;
    events.push({ seq, ...ev });
  };

  const agent = {
    session: {
      get seq() {
        return seq;
      },
      snapshotEvents: () => events.slice(),
    },
    cancel: async () => {
      calls.cancel += 1;
    },
    followup(msg) {
      sent.push(msg);
      onFollowup({ push, turn: sent.length, timers: [] });
    },
  };

  const agents = {
    resume: async () => ({ agent }),
    get: () => agent,
  };
  const sc = { create: async () => ({ sessionId }), rename: async () => {} };

  return { sessionId, sent, calls, agents, sc, events, push };
}

const TIMEOUTS = { hardMs: 900, firstTurnMs: 400 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const run = (h, opts) =>
  runWizard({
    getAgents: () => h.agents,
    getSessionController: () => h.sc,
    log: () => {},
    timeouts: TIMEOUTS,
    ...opts,
  });

async function catchOf(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err;
  }
}

console.log('\n【1】超时：退出前要 cancel 掉没跑完的那一轮');
{
  const h = makeHarness({
    onFollowup: ({ push, turn }) => push({ type: 'turn/start', data: { turn } }), // 开始了，但永远不结束
  });
  const err = await catchOf(() => run(h, { material: '素材' }));
  ok('抛的是 call-failed', err?.code === 'call-failed', String(err?.code));
  ok('调用了 agent.cancel()', h.calls.cancel === 1, `cancel=${h.calls.cancel}`);
}

console.log('\n【2】没开始就被判失败：也要 cancel（那可能是投递卡在半路）');
{
  const h = makeHarness({ onFollowup: () => {} }); // 什么都不发生
  const err = await catchOf(() => run(h, { material: '素材' }));
  ok('抛的是 call-failed', err?.code === 'call-failed', String(err?.code));
  ok('调用了 agent.cancel()', h.calls.cancel === 1, `cancel=${h.calls.cancel}`);
}

console.log('\n【3】重试串轮：旧回合迟到的 turn/end 不算本次结果');
{
  /**
   * 场景还原：
   *   · 第一轮跑完（turn 1 结束）→ 用户觉得拆得不好，点了「再拆一次」；
   *   · 但上一轮其实还挂着一轮没结束（turn 2 已经 start、还没 end）；
   *   · 重试投出去之后，turn 2 才慢悠悠地结束（turn/end 2）；
   *   · 然后新的一轮 turn 3 开始、给出**新**结果、结束。
   *
   * 旧代码按「turn 号比上次大」判，会把 turn 2 的迟到结束认成本次结果 ——
   * 用户改的那句说明白投了，回来还是一样的东西。新代码必须等到 turn 3。
   */
  const MARKER = '【第二轮才有的标记-9c1f】';
  const h = makeHarness({
    onFollowup: ({ push, turn, timers }) => {
      if (turn === 1) {
        // 第一轮：正常结束
        push({ type: 'turn/start', data: { turn: 1 } });
        push({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: GOOD }] } } });
        push({ type: 'turn/end', data: { turn: 1 } });
        // 顺手留下「已经开始的第 2 轮」—— 它没结束
        push({ type: 'turn/start', data: { turn: 2 } });
        return;
      }
      // 重试：先让上一轮的 2 迟到地结束（旧结果），再开真正的新一轮 3
      push({
        type: 'assistant/message',
        data: { turn: 2, message: { content: [{ type: 'text', text: JSON.stringify({ genome: '旧结果', contracts: '' }) }] } },
      });
      push({ type: 'turn/end', data: { turn: 2 } });
      timers.push(
        setTimeout(() => {
          push({ type: 'turn/start', data: { turn: 3 } });
          push({
            type: 'assistant/message',
            data: { turn: 3, message: { content: [{ type: 'text', text: JSON.stringify({ genome: MARKER, contracts: '' }) }] } },
          });
          push({ type: 'turn/end', data: { turn: 3 } });
        }, 120),
      );
      h.activeTimers = timers;
    },
  });

  const first = await run(h, { material: '素材' });
  ok('第一轮正常拿到结果', first.genome === '# 小蓝', first.genome);

  const second = await run(h, { sessionId: first.sessionId, note: '换个说法再拆' });
  ok('重试拿到的是新一轮的结果', second.genome === MARKER, second.genome);
  ok('没有把上一轮的迟到结果当成本次结果', second.genome !== '旧结果');
}

console.log('\n【4】正常重试路径不受影响');
{
  const h = makeHarness({
    onFollowup: ({ push, turn }) => {
      push({ type: 'turn/start', data: { turn } });
      push({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: GOOD }] } } });
      push({ type: 'turn/end', data: { turn } });
    },
  });
  const first = await run(h, { material: '素材' });
  const second = await run(h, { sessionId: first.sessionId, note: '再来一次' });
  ok('两次都拿到了结果', first.genome !== '' && second.genome !== '');
  ok('正常成功路径不会调 cancel', h.calls.cancel === 0, `cancel=${h.calls.cancel}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
clearInterval(keepAlive);
process.exit(fail === 0 ? 0 : 1);