/**
 * 主动开口（心跳的另一半）。
 *
 * ── 为什么不用「普通用户消息」 ──
 *
 * 如果直接 `agent.followup({ role: 'user', content: '【心跳】...' })`，
 * 那句指令会大剌剌地留在会话里，像主人自己说了一句「你现在该说话了」。
 * 活人感一下就没了。
 *
 * ── 用的是 runtime-context 这条缝 ──
 *
 * DSH 的 agent loop 对 `source.kind === 'runtime-context'` 的消息有特殊处理：
 * 它**不把这条消息本身写进会话**，只把这一轮组装出来的 runtime context 写进去。
 * 而 runtime context 正是 `systemPrompt.context(...)` 提供的。
 *
 * 所以：
 *   1. 调度器把「心跳冲动」写进一个短期变量；
 *   2. 这里投一条 runtime-context 消息，把这一轮叫醒；
 *   3. 模型在本轮 runtime context 里看到冲动，自己开口；
 *   4. 冲动变量清掉，下一轮就看不见了。
 *
 * 会话里留下的是她的话，不是「她收到的指令」。
 *
 * ── 出错怎么办 ──
 *
 * 抛。调度器会记一条日志、不扣能量。用户最多觉得「这次她没说话」，
 * 而不是看到一句莫名其妙的话或者一条卡住的会话。
 */
import { blocksToText, looksLikeDraft } from './conversation.js';

const POLL_MS = 300;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer?.unref?.();
  });
}

function lastTurnNumber(events) {
  let max = 0;
  for (const ev of events ?? []) {
    if (ev?.type !== 'turn/end') continue;
    const n = Number(ev.data?.turn);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

function defaultAgentOptions(getDefaultModel) {
  try {
    const dm = getDefaultModel?.();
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
 * 在指定会话里主动跑一轮。
 *
 * @param {object} opts
 * @param {() => any} opts.getAgents              宿主 agents 服务
 * @param {() => any} [opts.getDefaultModel]      默认模型（冷恢复必须带，否则 {{model}} 缺值）
 * @param {string} opts.sessionId                 往哪个会话里说话（通常就是今天那个 QQ 会话）
 * @param {boolean} [opts.toQq]                   这一轮的话要不要同时发到 QQ
 * @param {(text:string)=>Promise<any>} [opts.send] 发到 QQ 的实现（toQq 时必填）
 * @param {(m:string)=>void} [opts.log]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:true, texts:string[], turn:number}>}
 */
export async function proactiveTurn({
  getAgents,
  getDefaultModel,
  sessionId,
  toQq = false,
  send,
  log,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const note = typeof log === 'function' ? log : () => {};
  const agents = getAgents?.();
  if (!agents) throw new Error('宿主没有 agents 服务');
  if (!sessionId) throw new Error('没有可用的会话');

  let agent = agents.get?.(sessionId);
  if (!agent) {
    note(`恢复会话 ${String(sessionId).slice(0, 8)}…（主动开口）`);
    const options = defaultAgentOptions(getDefaultModel);
    const handle = await agents.resume({
      resumeSessionId: sessionId,
      ...(options ? { agentOptions: options } : {}),
    });
    agent = handle.agent;
  }

  const session = agent?.session;
  if (!session || typeof session.snapshotEvents !== 'function') {
    throw new Error('Agent 没有可读的会话日志');
  }
  if (agent.status === 'running') throw new Error('这个会话正在跑，先不插嘴');

  const before = session.snapshotEvents();
  const lastTurn = lastTurnNumber(before);
  const startSeq = Number(session.seq ?? 0);

  // 投一条 runtime-context 消息：它只负责「叫醒这一轮」，
  // 真正的台词在 systemPrompt.context 里，由调度器临时放进去。
  agent.followup({
    role: 'user',
    id: `heartbeat-${Date.now()}`,
    content: [{ type: 'text', text: '（心里动了一下）' }],
    source: { kind: 'runtime-context' },
    createdAt: Date.now(),
  });

  const texts = [];
  const sentSeq = new Set();
  /** 这一轮所有 assistant 正文。回合结束后要拿它们做一次「草稿 → 最终话」的清洗。 */
  const collected = [];
  const deadline = Date.now() + Math.max(30_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);

  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const events = session.snapshotEvents();

    // 先收正文，再看结束 —— 同一时刻出现的最后一段不能被漏掉。
    for (const ev of events) {
      if (Number(ev.seq) < startSeq) continue;
      if (ev.type !== 'assistant/message') continue;
      const turn = Number(ev.data?.turn);
      if (!Number.isFinite(turn) || turn <= lastTurn) continue;
      const seq = Number(ev.seq);
      if (sentSeq.has(seq)) continue;
      const text = blocksToText(ev.data?.message?.content).trim();
      if (!text) continue;
      sentSeq.add(seq);
      collected.push({ seq, data: ev.data, text });
      // 整段都像草稿：跳过。宁可这一轮不发，也不要把半成品发到 QQ。
      if (looksLikeDraft(text) && !extractFinalMessage(text)) {
        note(`跳过一段像草稿的正文：${text.slice(0, 40)}`);
        continue;
      }
      // 模型偶尔把「思考 + 最终话」写在同一段 text 里（2026-11-06 真实案例）。
      // QQ 只发最后那段像消息的话；DSH 那边回合结束后再做 surface 替换。
      const clean = extractFinalMessage(text) || text;
      texts.push(clean);
      if (toQq && typeof send === 'function') {
        try {
          await send(clean);
        } catch (err) {
          throw new Error(`发到 QQ 失败：${err?.message ?? err}`);
        }
      }
    }

    const end = events.findLast?.((ev) => {
      if (ev?.type !== 'turn/end') return false;
      const turn = Number(ev.data?.turn);
      return Number.isFinite(turn) && turn > lastTurn;
    });
    if (end) {
      const reason = end.data?.reason;
      if (reason && reason.kind !== 'completed' && reason.kind !== 'max-tokens') {
        throw new Error(`主动开口这一轮没跑成：${reason.error?.message ?? reason.kind}`);
      }
      // 回合结束后，把「整段是草稿」的正文从 UI 表面上替换成最后那句。
      // 会话日志是只追加的：原始事件不删，只追加一条 surface replace，
      // 这样 UI 看到的是干净的那句，排查时原始记录还在。
      for (const item of collected) {
        const clean = extractFinalMessage(item.text);
        if (!clean || clean === item.text) continue;
        try {
          const message = item.data?.message;
          if (!message || message.role !== 'assistant') continue;
          session.append(
            'assistant/message',
            {
              turn: item.data.turn,
              step: item.data.step,
              message: { ...message, content: [{ type: 'text', text: clean }] },
              stream: [],
              ...(item.data.usage ? { usage: item.data.usage } : {}),
            },
            { surfaceOp: { op: 'replace', startSeq: item.seq, endSeq: item.seq } },
          );
          note(`把一段草稿替换成最终消息（seq ${item.seq}）`);
        } catch (err) {
          note(`替换草稿失败（不影响这一轮）：${err?.message ?? err}`);
        }
      }
      return { ok: true, texts, turn: Number(end.data?.turn) || lastTurn + 1 };
    }
  }

  throw new Error('主动开口这一轮超时');
}

/**
 * 独处室里的一轮：只做「说不说」的决定。
 *
 * 和 {@link proactiveTurn} 的区别：
 *   · 这里用**普通用户消息**投递处境（独处室不在侧栏，用户看不到，不需要藏指令）；
 *   · 只有一个出口：返回 `{ silent, text }`。说不说由模型决定；
 *   · 模型写多少草稿都行，反正没人看 —— 调用方只拿最终那句。
 *
 * @param {object} opts
 * @param {() => any} opts.getAgents
 * @param {() => any} [opts.getDefaultModel]
 * @param {string} opts.sessionId
 * @param {string} opts.prompt
 * @param {(m:string)=>void} [opts.log]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:true, silent:boolean, text:string, texts:string[], turn:number}>}
 */
export async function privateTurn({
  getAgents,
  getDefaultModel,
  sessionId,
  prompt,
  log,
  timeoutMs = 5 * 60 * 1000,
}) {
  const note = typeof log === 'function' ? log : () => {};
  const agents = getAgents?.();
  if (!agents) throw new Error('宿主没有 agents 服务');
  if (!sessionId) throw new Error('没有独处室');

  let agent = agents.get?.(sessionId);
  if (!agent) {
    note(`恢复独处室 ${String(sessionId).slice(0, 8)}…`);
    const options = defaultAgentOptions(getDefaultModel);
    const handle = await agents.resume({
      resumeSessionId: sessionId,
      ...(options ? { agentOptions: options } : {}),
    });
    agent = handle.agent;
  }
  if (agent.status === 'running') throw new Error('独处室正在跑');
  const session = agent.session;
  if (!session || typeof session.snapshotEvents !== 'function') {
    throw new Error('独处室没有可读的会话日志');
  }

  const before = session.snapshotEvents();
  const lastTurn = lastTurnNumber(before);
  const startSeq = Number(session.seq ?? 0);

  agent.followup({
    role: 'user',
    id: `beat-think-${Date.now()}`,
    content: [{ type: 'text', text: prompt }],
    source: { kind: 'user' },
    createdAt: Date.now(),
  });

  const texts = [];
  const seen = new Set();
  const deadline = Date.now() + Math.max(30_000, Number(timeoutMs) || 5 * 60 * 1000);
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const events = session.snapshotEvents();
    for (const ev of events) {
      if (Number(ev.seq) < startSeq) continue;
      if (ev.type !== 'assistant/message') continue;
      const turn = Number(ev.data?.turn);
      if (!Number.isFinite(turn) || turn <= lastTurn) continue;
      const seq = Number(ev.seq);
      if (seen.has(seq)) continue;
      seen.add(seq);
      const text = blocksToText(ev.data?.message?.content).trim();
      if (text) texts.push(text);
    }
    const end = events.findLast?.((ev) => {
      if (ev?.type !== 'turn/end') return false;
      const turn = Number(ev.data?.turn);
      return Number.isFinite(turn) && turn > lastTurn;
    });
    if (end) {
      const reason = end.data?.reason;
      if (reason && reason.kind !== 'completed' && reason.kind !== 'max-tokens') {
        throw new Error(`独处室这一轮没跑成：${reason.error?.message ?? reason.kind}`);
      }
      const raw = texts.join('\n').trim();
      // 模型只回一个「不说」的标记：这是她的选择，不是失败。
      const silentMark = /^[\[【(（]?\s*不说\s*[\]】)）]?[。.!！]?$/.test(raw);
      // 回一个 [睡 8h]：她自己决定去睡。这是 v4 的新出口 ——
      // 要求**带括号**，否则「睡吧」这种正常的半句话会被误判成睡觉。
      const sleepHours = sleepMarkOf(raw);
      const clean = silentMark || sleepHours !== null ? '' : extractFinalMessage(raw) || '';
      return {
        ok: true,
        silent: silentMark || (sleepHours === null && !clean),
        text: clean,
        texts,
        sleep: sleepHours,
        turn: Number(end.data?.turn) || lastTurn + 1,
      };
    }
  }
  throw new Error('独处室这一轮超时');
}

/**
 * 独处室里「我要去睡了」的标记：`[睡 8h]` / `【睡】` / `[睡觉 6 小时]`。
 *
 * 必须带括号、且整段就是这一个标记 —— 否则「睡吧」「我去睡了」这种半句话会被误判成
 * 睡一整晚，那是最坏的一种误判（人还在聊天，她已经关机了）。
 *
 * @param {string} text
 * @returns {number|null} 睡几小时；不是睡觉标记就 null
 */
export function sleepMarkOf(text) {
  const m = /^[\[【(（]\s*睡(?:觉)?\s*(?:(\d+(?:\.\d+)?)\s*(?:小时|h|H))?\s*[\]】)）]\s*[。.!！]?$/.exec(
    String(text ?? '').trim(),
  );
  if (!m) return null;
  const n = Number(m[1]);
  return Math.min(14, Math.max(0.5, Number.isFinite(n) && n > 0 ? n : 8));
}

/** 「这句是在给自己写计划」的常见开头。只用于从一段混写里挑最后那段消息。 */
const PLAN_LINE =
  /^(草稿|备选|我想|就用|要不|或者|嗯[，,]|这条|语气|加一点|带一点|然后|其实|最后|不过|直接)/;

/**
 * 这一段是不是「根本不是发给主人的东西」——候选台词、整段计划、草稿。
 *
 * 只用来判断**整篇要不要裁**：只要有一段落进这里，就说明模型确实在自言自语，
 * 才需要挑最后那段成品。一段都没落进来，就说明这本来是条正经消息。
 *
 * 判据只看结构，不猜语义：
 * - 段首就是引号 → 在列候选台词（「主人，快十二点了。」就这一句）
 * - 整段剥掉计划句之后什么都不剩 → 整段都在给自己下指令
 * - looksLikeDraft → 明确的草稿腔
 *
 * @param {string} p
 * @returns {boolean}
 */
function looksUnsendable(p) {
  if (/^[「『"]/.test(p)) return true;
  // 整段就是括号里的心声：她在说给自己听，不是要说出口的话。
  // 只认「从头到尾都是括号」——「（打了个哈欠）那本鱼去看书了。」不算。
  if (/^[（(][\s\S]*[）)]$/.test(p)) return true;
  if (looksLikeDraft(p)) return true;
  const sentences = p.split(/(?<=[。！？!?…])/).map((s) => s.trim()).filter(Boolean);
  let start = 0;
  while (
    start < sentences.length &&
    (looksLikeDraft(sentences[start]) || PLAN_LINE.test(sentences[start]))
  ) {
    start += 1;
  }
  return start === sentences.length && sentences.length > 0;
}

/**
 * 从模型的输出里取「最终要发出去的那段」。
 *
 * 模型偶尔把规划和最终话写在同一段 text 里（2026-11-06 两条真实案例）：
 *
 *   23:40，主人今天又干到这个点。平静的语气，不要显得太煽情。
 *   ……
 *   就用这个吧。短一点。主人，快十二点了哦。
 *   今天那版快照都弄好了，明天看下迟。（又要熬了这是……）
 *
 * 这里**按段从后往前**找第一段「去掉开头计划句之后还剩下话」的正文。
 * 不从最后一句往前挑 —— 括号里的心声会被误当成正文（实测踩过）。
 * 找不到就返回空串：调用方宁可这一轮不发，也不要发半成品。
 *
 * 前提是这篇里**真有**自言自语。一段都不像草稿的时候，这就是一条普通的、
 * 可能由好几段组成的消息，必须整段发出去（2026-11-10 真实案例：三段提醒
 * ——便签、做梦跟进、设置页——被裁到只剩最后一句「你先睡饱。」，主人看得
 * 莫名其妙）。裁之前先问一句「这篇里有不该发的东西吗」，没有就别裁。
 *
 * @param {string} text
 * @returns {string}
 */
export function extractFinalMessage(text) {
  const t = String(text ?? '').trim();
  if (!t) return '';

  const paras = t.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);

  // 一段都不像自言自语 → 这本来就是正常的多段消息，原样返回，别裁。
  if (!paras.some((p) => looksUnsendable(p))) return t;

  for (let i = paras.length - 1; i >= 0; i -= 1) {
    const p = paras[i];
    const quoteOnly = /^[「『"].*[」』"]$/.test(p);

    // 段首可能挂着「就用这个吧。短一点。」这类计划句，按句号剥掉。
    const sentences = p.split(/(?<=[。！？!?…])/).map((s) => s.trim()).filter(Boolean);
    let start = 0;
    while (
      start < sentences.length &&
      (looksLikeDraft(sentences[start]) || PLAN_LINE.test(sentences[start]))
    ) {
      start += 1;
    }
    let out = sentences.slice(start).join('').trim();
    if (!out) out = p;
    if (looksLikeDraft(out)) continue;
    // 整段只是引号里的候选台词：后面还有段落的话，先看后面那段。
    if (quoteOnly && i > 0) continue;
    out = out.replace(/^[「『"]+|[」』"]+$/g, '').trim();
    if (out.length >= 2) return out;
  }
  return '';
}