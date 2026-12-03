/**
 * 首次向导的「再拆一次」回路。
 *
 * 主人 2026-11-06 定的两条：
 *   1. 不满意可以一直补一句再拆 —— **不重发素材**，在同一个会话里带着上下文改；
 *   2. 万一模型调用根本没起来，要给一句明确的「拆解会话调用失败」，
 *      而不是让人干等五分钟只看到一句「超时」。
 *
 * 这里用假宿主把那几条钉死：投递内容、会话复用、四种失败各自的 code 与 sessionId。
 *
 * 跑法：
 *   node verify-wizard-retry.mjs
 */
import { runWizard } from '../lib/wizard.js';

// `sleep()` 里的定时器是 unref 的（插件里不能因为它挡着进程退出），
// 所以纯测试进程会「没有句柄」直接退出，顶层的 await 落空。
// 挂一个保活定时器，跑完再清掉。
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

/** 素材里放一个独特标记，用来验「重试到底有没有把它再发一遍」。 */
const MATERIAL_MARK = '【素材独有标记-7f3a】';
const MATERIAL = `${MATERIAL_MARK}\n你叫小蓝，说话简短。`;

const GOOD_REPLY = JSON.stringify({
  selfName: '小蓝',
  userName: '老板',
  genome: '# 小蓝\n\n说话简短。',
  contracts: '- 不许自称 AI',
});

/**
 * 假宿主。
 * @param {object} opts
 * @param {'ok'|'no-start'|'hang'|'no-json'|'empty'} [opts.mode]
 * @param {boolean} [opts.gone] 会话被删掉
 */
function makeHarness({ mode = 'ok', gone = false } = {}) {
  const sessionId = 'sess-wizard-test';
  const events = [];
  let seq = 0;
  const sent = [];
  const calls = { create: 0, resume: 0, get: 0 };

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
    followup(msg) {
      sent.push(msg);
      const turn = sent.length;
      if (mode === 'no-start') return; // 投递没被消费，模型压根没开始
      push({ type: 'turn/start', data: { turn } });
      if (mode === 'hang') return; // 开始了，但这一轮跑不完
      const text =
        mode === 'no-json'
          ? '我拆好了，但是纯文本，没有 JSON'
          : mode === 'empty'
            ? '{"genome":"","contracts":""}'
            : GOOD_REPLY;
      push({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text }] } } });
      push({ type: 'turn/end', data: { turn } });
    },
  };

  const sc = {
    create: async () => {
      calls.create += 1;
      return { sessionId };
    },
    rename: async () => {},
  };

  const agents = {
    resume: async () => {
      calls.resume += 1;
      return gone ? {} : { agent };
    },
    get: () => {
      calls.get += 1;
      return gone ? undefined : agent;
    },
  };

  return { sessionId, sent, calls, agents, sc };
}

const TIMEOUTS = { hardMs: 1500, firstTurnMs: 600 };

const run = (h, opts) =>
  runWizard({
    getAgents: () => h.agents,
    getSessionController: () => h.sc,
    log: () => {},
    timeouts: TIMEOUTS,
    ...opts,
  });

/** 抓错误而不是让测试崩掉。 */
async function catchOf(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err;
  }
}

console.log('\n【1】首次拆解：投素材 + 指令');
{
  const h = makeHarness();
  const r = await run(h, { material: MATERIAL });
  ok('拿到结果', r.genome !== '' && r.contracts !== '', `${r.genome.length}/${r.contracts.length} 字符`);
  ok('建了一个会话', h.calls.create === 1, `create=${h.calls.create}`);
  ok('返回了 sessionId', r.sessionId === h.sessionId, r.sessionId);
  const text = h.sent[0]?.content?.[0]?.text ?? '';
  ok('投递里带了解析规则', text.includes('你是一个人格文档解析器'));
  ok('投递里带了素材', text.includes(MATERIAL_MARK));
}

console.log('\n【2】重试：同一个会话，不重发素材');
{
  const h = makeHarness();
  const first = await run(h, { material: MATERIAL });
  const second = await run(h, {
    sessionId: first.sessionId,
    note: 'L1 压到十条以内',
  });

  ok('没有新建会话', h.calls.create === 1, `create=${h.calls.create}`);
  ok('走的是「取现有会话」', h.calls.get >= 1, `get=${h.calls.get}`);
  ok('一共投了两条', h.sent.length === 2, `${h.sent.length} 条`);

  const retryText = h.sent[1]?.content?.[0]?.text ?? '';
  ok('重试**没有**再发素材', !retryText.includes(MATERIAL_MARK));
  ok('重试带上了补充说明', retryText.includes('L1 压到十条以内'));
  ok('重试要求重新输出完整 JSON', retryText.includes('重新完整输出'));
  ok('重试结果正常回来', second.genome !== '');
}

console.log('\n【3】重试没写补充：用默认文案');
{
  const h = makeHarness();
  const first = await run(h, { material: MATERIAL });
  await run(h, { sessionId: first.sessionId, note: '' });
  const retryText = h.sent[1]?.content?.[0]?.text ?? '';
  ok('默认文案提到了「重新完整输出」', retryText.includes('重新完整输出'));
  ok('默认文案没提到素材', !retryText.includes(MATERIAL_MARK));
}

console.log('\n【4】模型没被叫起来：明确说调用失败');
{
  const h = makeHarness({ mode: 'no-start' });
  const err = await catchOf(() => run(h, { material: MATERIAL }));
  ok('抛错而不是静默成空', err !== null);
  ok('错误码是 call-failed', err?.code === 'call-failed', String(err?.code));
  ok('文案里有「拆解会话调用失败」', /拆解会话调用失败/.test(String(err?.message)));
  ok('带回了 sessionId（可以原地重试）', err?.sessionId === h.sessionId, String(err?.sessionId));
}

console.log('\n【5】开始了但跑不完：也归到调用失败');
{
  const h = makeHarness({ mode: 'hang' });
  const err = await catchOf(() => run(h, { material: MATERIAL }));
  ok('错误码是 call-failed', err?.code === 'call-failed', String(err?.code));
  ok('带回了 sessionId', err?.sessionId === h.sessionId);
}

console.log('\n【6】回了但格式不对：可以原地重来');
{
  const h = makeHarness({ mode: 'no-json' });
  const err = await catchOf(() => run(h, { material: MATERIAL }));
  ok('错误码是 bad-format', err?.code === 'bad-format', String(err?.code));
  ok('带回了 sessionId', err?.sessionId === h.sessionId);
}

console.log('\n【7】拆出来是空的：说清原因');
{
  const h = makeHarness({ mode: 'empty' });
  const err = await catchOf(() => run(h, { material: MATERIAL }));
  ok('错误码是 empty-result', err?.code === 'empty-result', String(err?.code));
  ok('带回了 sessionId', err?.sessionId === h.sessionId);
}

console.log('\n【8】会话被删掉：要求重来');
{
  const h = makeHarness({ gone: true });
  const err = await catchOf(() => run(h, { sessionId: 'sess-wizard-test', note: '再拆' }));
  ok('错误码是 session-gone', err?.code === 'session-gone', String(err?.code));
}

console.log('\n【9】参数校验');
{
  const h = makeHarness();
  const empty = await catchOf(() => run(h, { material: '   ' }));
  ok('空素材直接拒绝', empty?.code === 'no-material', String(empty?.code));

  const long = await catchOf(() => run(h, { material: 'x'.repeat(20001) }));
  ok('超长素材直接拒绝', long?.code === 'too-long', String(long?.code));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
clearInterval(keepAlive);
process.exit(fail === 0 ? 0 : 1);