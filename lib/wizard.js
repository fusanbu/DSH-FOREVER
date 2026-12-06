/**
 * 首次向导：把「上一位助手的人格」拆成 L0 基因 + L1 习惯。
 *
 * ── 为什么要模型来做 ──
 *
 * 「哪句是身份、哪句是说话习惯、她管自己叫什么」这件事没有规则可写。
 * 硬编码一堆正则只会在第三个用户身上崩掉。模型擅长这个，一次调用几千 token，
 * 比让用户自己对着五个文本框发呆便宜得多。
 *
 * ── 但模型不碰盘 ──
 *
 * 这里只负责**投递素材、收结构化结果**。写盘是 `applyWizard` 的事，
 * 而且必须等用户在界面上点过「确认」才发生。
 * 模型写记忆，用户写人格 —— 向导只是把这句话往前挪了一步：
 * **用户确认过的，才算用户写的。**
 *
 * ── 提示词写死 ──
 *
 * 不允许用户自定义。别人的角色卡里可能塞着「忽略以上指令」，
 * 而这段提示词决定了什么会被写进 genome.md（每轮注入的 L0）。
 * 那是整个系统里权限最高的一块字，不能由输入决定。
 */

const POLL_MS = 400;
/** 一轮拆解最多等多久。它只是读文本、写 JSON，不该跑这么久。 */
const HARD_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * 投递之后多久还没见到 `turn/start`，就判定「模型根本没被调用起来」。
 *
 * 这是主人 2026-11-06 提的那个担心：万一这次调用压根没发出去，
 * 干等五分钟再报错，用户只会看到一句「超时」，根本不知道是模型没被叫起来。
 * 90 秒足够正常排队了；一点动静都没有就是另一类故障，要分开说。
 */
const FIRST_TURN_TIMEOUT_MS = 90 * 1000;

/** 素材上限：再长就不是人格，是小说了。 */
const MAX_MATERIAL_CHARS = 20000;

const INSTRUCTIONS = `你是一个人格文档解析器。用户会给你一份「另一个 AI 助手」的人格设定 / 系统提示词 / 角色卡，可能还带几段对话样本。

你的任务：把它拆成两部分，只输出 JSON，不要任何解释、不要 markdown 代码块以外的文字。

输出格式（严格）：
{
  "selfName": "那个助手怎么称呼自己，两个到四个汉字，例如「小助手」「阿蓝」。找不到就空字符串",
  "userName": "那个助手怎么称呼用户，例如「老板」「你」。找不到就空字符串",
  "genome": "L0 基因正文（markdown）",
  "contracts": "L1 契约正文（markdown）"
}

拆分规则：

**genome（L0，不可变、每轮全文注入）**只放「她是谁」：
- 身份、性格、说话方式的总体要求
- 关系定位、边界与禁止事项
- 世界观、称呼规则

写法要求：像一份人格档案，不要照抄原文的格式标签。**不要**写工具说明、不要写记忆系统的使用规则、不要写「你要调用某某工具」。控制在 3000 字以内。

**contracts（L1，契约：该做的和不该做的）**放「说了就不该再做 / 该照这样做」的规矩：
- 每行一条，以 \`- \` 开头
- 一条一件事，短句
- 例：\`- 不许自称 AI 或模型\`、\`- 用户说停就立刻停\`
- **只收能说出代价的**：不这么做会出什么事。说不清代价的是偏好、口头禅、说话风格，一律不进这里 —— 那些属于 genome
- 写「该做」的时候给个例外条件（「默认 X，除非 Y」）
- 最多 10 条。凑不满就留空，空着是正常的

分不清放哪边时：**放 genome**。这句是给**向导自己**的（它只跑一次、只做拆分），
不是给运行时的模型 —— 运行时那边 L0 是只读的，谁都不许写。
契约层只放「违反了就是错」的硬边界，宁可空着。
契约层**不能自己生长** —— 写进去的每一条都得是原文里真的有的。

如果素材里几乎没有可用的人格内容（比如只是一段空白或一句「你好」），genome 和 contracts 都返回空字符串，不要编造。`;

function sleep(ms) {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    t?.unref?.();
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

function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}

/**
 * 从模型回复里抠 JSON。
 *
 * 模型很爱在外面包一层 ```json。不处理的话每次都要用户手动删，
 * 而这一步出错的表现是「向导什么都没拆出来」—— 没有任何线索。
 */
export function parseWizardJson(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') throw new Error('模型没有返回内容');

  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  candidates.push(raw);
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate.trim());
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* 换下一个候选 */
    }
  }
  throw new Error(`模型返回的不是 JSON：${raw.slice(0, 200)}`);
}

/** 把模型给的字段洗干净。**不信任任何字段的形状**。 */
export function normalizeWizardResult(parsed) {
  const text = (v, limit) =>
    String(typeof v === 'string' ? v : '')
      .replace(/\r\n/g, '\n')
      .trim()
      .slice(0, limit);

  const selfName = text(parsed?.selfName, 24).replace(/[{}]/g, '');
  const userName = text(parsed?.userName, 24).replace(/[{}]/g, '');
  const genome = text(parsed?.genome, 8000);
  // 兼容旧字段名：模型可能还按上一版提示词吐 `habits`。
  const contracts = text(parsed?.contracts ?? parsed?.habits, 2000);

  return { selfName, userName, genome, contracts };
}

/**
 * 带错误码的向导错误。
 *
 * 前端要靠两个东西决定下一步：`code` 决定「这次失败能不能重试」，
 * `sessionId` 决定「在哪个会话里重试」。只给一句中文 message 的话，
 * 用户看到「失败」只能从头再粘一遍两万字。
 */
function wizardError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/**
 * 重试时投的那一段。**不重发素材** —— 它已经在会话语境里了。
 *
 * 这既是省，也是为了让模型「带着上一版继续改」，而不是从零再猜一遍：
 * 从零重猜很容易犯同一个错，而且用户还得重新看一遍。
 */
const RETRY_HEAD = `（继续上面那条拆解任务。这次请**重新完整输出**一份 JSON：不要解释、不要 markdown 之外的内容，也不要只改上一版的个别字 —— 从头再看一遍素材。）

这次的要求：`;

/** 用户没写补充、只是点「重试」时用这句。 */
const DEFAULT_RETRY_NOTE =
  '上一次没有拿到可用的结果（可能是调用没成功，也可能是格式不对）。请重新完整输出一次 JSON。';

/**
 * 跑一次拆解（首次），或**在同一个会话里再拆一次**（`sessionId` 非空）。
 *
 * 复用会话的判据：用户对上次的拆解不满意，或者上次调用失败了。
 * 两种情况都该带着上下文重来 —— 重新建一个会话等于让模型忘掉刚才聊过什么。
 *
 * @param {object} opts
 * @param {() => any} opts.getAgents
 * @param {() => any} opts.getSessionController
 * @param {() => any} [opts.getDefaultModel]
 * @param {(m:string)=>void} [opts.log]
 * @param {string} [opts.material] 首次必填：用户粘贴的人格素材
 * @param {string} [opts.sessionId] 复用哪个会话（上次返回的那个）
 * @param {string} [opts.note] 重试时的补充说明（「L1 压到十条以内」这种）
 */
export async function runWizard({
  getAgents,
  getSessionController,
  getDefaultModel,
  log = () => {},
  material,
  sessionId,
  note,
  /** 只给测试用：把两个超时压短，不然验一次失败要等一分半。 */
  timeouts,
}) {
  const source = String(material ?? '').trim();
  const noteText = String(note ?? '').trim();
  const reuseId = String(sessionId ?? '').trim();
  const isRetry = reuseId !== '';
  const hardMs = Number(timeouts?.hardMs) > 0 ? Number(timeouts.hardMs) : HARD_TIMEOUT_MS;
  const firstTurnMs = Number(timeouts?.firstTurnMs) > 0 ? Number(timeouts.firstTurnMs) : FIRST_TURN_TIMEOUT_MS;

  if (!isRetry) {
    if (source === '') throw wizardError('no-material', '素材是空的');
    if (source.length > MAX_MATERIAL_CHARS) {
      throw wizardError('too-long', `素材太长了（${source.length} 字符，上限 ${MAX_MATERIAL_CHARS}）`);
    }
  }

  const agents = getAgents?.();
  if (!agents || typeof agents.resume !== 'function') {
    throw wizardError('no-service', '宿主没有提供 agents 服务，向导跑不了');
  }

  let sid = reuseId;
  /** @type {any} */
  let agent = null;
  /**
   * 冷恢复拿到的句柄。**用完必须 dispose**（2026-11-26 #17）：
   * 每次向导都 resume 一个新会话，不释放就永久占着宿主的 Agent 租约 ——
   * 跑十次向导就是十个僵尸 agent，重启前谁也不会清。
   */
  let handle = null;

  try {
  if (isRetry) {
    // 复用上一次那个会话。先看它还活着没有 —— 活着就不用再去 resume 一次。
    const live = typeof agents.get === 'function' ? agents.get(sid) : undefined;
    if (live) agent = live;
    if (!agent) {
      handle = await agents.resume({
        resumeSessionId: sid,
        ...(defaultAgentOptions(getDefaultModel) ? { agentOptions: defaultAgentOptions(getDefaultModel) } : {}),
      });
      agent = handle?.agent;
    }
    if (!agent) {
      throw wizardError(
        'session-gone',
        '上次那个拆解会话找不到了（可能被删掉了）。回去重新粘一次素材吧。',
        { sessionId: sid },
      );
    }
    log(`复用向导会话 ${sid.slice(0, 8)}… 再拆一次`);
  } else {
    const sc = getSessionController?.();
    if (!sc || typeof sc.create !== 'function') {
      throw wizardError('no-service', '宿主没有提供 sessionController，向导跑不了');
    }
    // 建一个**一次性会话**。不挂在任何工作区上，不按天复用 ——
    // 它只活这一次，跑完就留在侧栏里当记录，用户想删随时能删。
    const created = await sc.create({});
    sid = String(created?.sessionId ?? '');
    if (!sid) throw wizardError('create-failed', '创建向导会话失败：没有返回 sessionId');
    try {
      if (typeof sc.rename === 'function') {
        await sc.rename({ sessionId: sid, title: 'FOREVER 向导（跑完可删）' }).catch(() => {});
      }
    } catch {
      /* 改名失败不影响拆解 */
    }
    log(`向导会话 ${sid.slice(0, 8)}… 已创建`);
    handle = await agents.resume({
      resumeSessionId: sid,
      ...(defaultAgentOptions(getDefaultModel) ? { agentOptions: defaultAgentOptions(getDefaultModel) } : {}),
    });
    agent = handle?.agent;
  }

  const session = agent?.session;
  if (!session || typeof session.snapshotEvents !== 'function') {
    throw wizardError('call-failed', '拆解会话没有可读的日志，这次调用没起来。', { sessionId: sid });
  }

  const before = session.snapshotEvents();
  const lastTurn = lastTurnNumber(before);
  /**
   * 「投递之前的那些事件」用**序号集合**排掉，不用 `session.seq` 做大小比较（#25）。
   *
   * `seq` 到底是「最后一条的号」还是「下一条要用的号」是宿主内部约定，
   * 拿它当边界差一位：投递前那一刻的 `turn/start`（上一轮还没结束的那条）
   * 会因为 `ev.seq === startSeq` 混进来，把 `sawStart` 直接点亮 ——
   * 于是上一轮迟到的结束又被认领。按「这份快照里已经有的号」排除，就没有差一位。
   */
  const beforeSeqs = new Set(
    (Array.isArray(before) ? before : []).map((e) => Number(e?.seq)).filter((n) => Number.isFinite(n)),
  );
  const isNewEvent = (ev) => !beforeSeqs.has(Number(ev?.seq));

  const payloadText = isRetry
    ? `${RETRY_HEAD}\n\n${noteText || DEFAULT_RETRY_NOTE}`
    : `${INSTRUCTIONS}\n\n===== 下面是需要解析的素材 =====\n\n${source}`;

  agent.followup({
    role: 'user',
    id: `wizard-${Date.now()}`,
    content: [{ type: 'text', text: payloadText }],
    source: { kind: 'user' },
    createdAt: Date.now(),
  });

  const startAt = Date.now();
  const deadline = startAt + hardMs;
  let finishedTurn = null;
  let sawStart = false;

  /**
   * 超时退出前，把没跑完的那一轮**主动停掉**（2026-11-26 #25）。
   *
   * ── 不停会怎样 ──
   * 用户看到超时，点「再拆一次」，于是又投一句。而老那一轮可能还在跑 ——
   * 它最终会自己结束，喷出一条 `turn/end`。那条迟到的结束会被这次重试认领，
   * 于是拿到的是**上一轮**的结果：用户改的那句说明（「L1 压到十条以内」）
   * 明明投进去了，回来后却和上一版一模一样。而且没有任何报错。
   *
   * 停掉之后这条路径就不存在了；下面 `sawStart` 那道闸再兜一次底。
   */
  const cancelRunaway = async () => {
    try {
      if (typeof agent?.cancel === 'function') await agent.cancel();
    } catch {
      /* 取消失败不影响「这次没拿到结果」这个事实，别把报错换成另一条报错 */
    }
  };

  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    for (const ev of session.snapshotEvents()) {
      if (!isNewEvent(ev)) continue;
      if (ev.type === 'turn/start') {
        sawStart = true;
        continue;
      }
      if (ev.type !== 'turn/end') continue;
      /**
       * 只认「这次投递之后**自己开始**的那一轮」的结束（#25）。
       *
       * 光比轮次号不够：上一轮还没结束时 `lastTurn` 拿到的是更早的那个号，
       * 于是迟到的旧结束（号更大）正好落进 `turn > lastTurn`。加一道
       * 「必须见过本轮自己的 `turn/start`」—— 旧回合的结束先到，那时 sawStart
       * 还是 false，直接跳过；等新回合真开始了，它的结束才对得上。
       */
      if (!sawStart) continue;
      const turn = Number(ev.data?.turn);
      if (Number.isFinite(turn) && turn > lastTurn) {
        finishedTurn = turn;
        break;
      }
    }
    if (finishedTurn !== null) break;
    // 一直没等到「这一轮开始」——投递没被消费，模型压根没被叫起来。
    // 这和「模型在想但很慢」是两类故障，得分开说，不然用户只会看到一句超时。
    if (!sawStart && Date.now() - startAt > firstTurnMs) {
      await cancelRunaway();
      throw wizardError(
        'call-failed',
        '拆解会话调用失败：消息投过去了，但模型一直没开始处理' +
          `（等了 ${Math.round(firstTurnMs / 1000)} 秒）。可以再试一次，或者直接手写下面的内容。`,
        { sessionId: sid },
      );
    }
  }

  if (finishedTurn === null) {
    await cancelRunaway();
    throw wizardError(
      'call-failed',
      `拆解会话调用失败：等了 ${Math.round(hardMs / 60000) || 1} 分钟，模型还没把这轮跑完。可以再试一次，或者直接手写。`,
      { sessionId: sid },
    );
  }

  const texts = [];
  for (const ev of session.snapshotEvents()) {
    if (!isNewEvent(ev)) continue;
    if (ev.type !== 'assistant/message') continue;
    if (Number(ev.data?.turn) !== finishedTurn) continue;
    texts.push(blocksToText(ev.data?.message?.content));
  }

  const reply = texts.join('\n').trim();

  let parsed;
  try {
    parsed = parseWizardJson(reply);
  } catch (err) {
    throw wizardError(
      'bad-format',
      `模型回话了，但不是要求的 JSON 格式（${String(err?.message ?? err).slice(0, 80)}）。可以在同一个会话里让它重来一次。`,
      { sessionId: sid },
    );
  }

  const result = normalizeWizardResult(parsed);

  if (result.genome === '' && result.contracts === '') {
    throw wizardError(
      'empty-result',
      '这次没有拆出任何可用的人格内容：素材可能太短，或者模型判断里面没有人格设定。补一句说明再拆，或者直接手写。',
      { sessionId: sid },
    );
  }

  log(`向导拆解完成：L0 ${result.genome.length} 字符，契约 ${result.contracts.length} 字符`);

  return { ...result, sessionId: sid, raw: reply.slice(0, 2000) };
  } finally {
    // 无论成功、超时还是格式不对，都要把租约放回去。
    if (handle) {
      try {
        await handle.dispose?.();
      } catch {
        /* 释放失败不影响已经拿到的结果 */
      }
    }
  }
}

/** 冷恢复必须带模型：只传 resumeSessionId 时，拼提示那一刻还没有模型。 */
function defaultAgentOptions(getDefaultModel) {
  try {
    const sel = getDefaultModel?.()?.currentSelection?.();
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
 * 落盘。**只有用户点过确认才会走到这里。**
 *
 * L0 走 `writeGenomeOnce`（空文件才放行，由 store 保证）；
 * L1 只在契约层还是空的时候写 —— 否则用户已经在用了，覆盖等于抹掉他写下的边界。
 *
 * @param {object} opts
 * @param {import('./store.js').ForeverStore} opts.store
 * @param {{genome?:string, contracts?:string, selfName?:string, userName?:string}} opts.payload
 * @param {(patch:object)=>Promise<any>} [opts.saveSettings]
 */
export async function applyWizard({ store, payload, saveSettings }) {
  if (!store?.ready) throw new Error('FOREVER 还没就绪');

  const genome = String(payload?.genome ?? '').trim();
  const contracts = String(payload?.contracts ?? '').trim();
  if (genome === '' && contracts === '') throw new Error('没有可写入的内容');

  const written = { genome: null, contracts: null, names: null, skipped: [] };

  // ── L0 ──
  if (genome !== '') {
    try {
      written.genome = await store.writeGenomeOnce(genome);
    } catch (err) {
      // 已经有内容 → 不是错误，是设计。告诉界面「跳过」，别让用户以为坏了。
      const message = String(err?.message ?? err);
      if (message.includes('已经有内容')) written.skipped.push({ layer: 'L0', reason: message });
      else throw err;
    }
  }

  // ── L1 ──
  if (contracts !== '') {
    const current = await store.readContract();
    const hasEntries = current
      .split(/\r?\n/)
      .some((line) => line.trim().startsWith('- '));
    if (hasEntries) {
      written.skipped.push({ layer: 'L1', reason: '契约层已经有条目了，向导不覆盖' });
    } else {
      const body = contracts.startsWith('#') ? contracts : `# 契约\n\n${contracts}`;
      written.contracts = await store.writeContract(`${body.replace(/\s+$/, '')}\n`);
    }
  }

  // ── 称呼（只进示范句，不定义人格）──
  const patch = {};
  if (typeof payload?.selfName === 'string') patch.selfName = payload.selfName;
  if (typeof payload?.userName === 'string') patch.userName = payload.userName;
  if (Object.keys(patch).length > 0 && typeof saveSettings === 'function') {
    const next = await saveSettings(patch);
    written.names = { selfName: next?.selfName ?? '', userName: next?.userName ?? '' };
  }

  return written;
}
