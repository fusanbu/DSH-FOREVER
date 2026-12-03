/**
 * 提案：草稿箱 → L4 档案之间的**确认层**。
 *
 * ── 为什么要有这一层 ──
 *
 * L4 皮层没有「人直接写」的入口：它靠检索被读到，写错一个触发词、写错一句
 * 「用户喜欢 X」，后面几十次检索都跟着错，而且静默 —— 没人会发现。
 * 主人能看见的地方只有草稿箱按钮。所以整理的结果先变成**提案**挂在那儿，
 * 他点了确定才真落盘。
 *
 * ── 提案里写的是成品，不是打算 ──
 *
 * 目标（新建哪篇 / 更新哪篇）、最终正文、动作，三样都在提案里定死。
 * 确认之后由**宿主**照着写，不再经过模型 —— 他看到的字就是写进去的字。
 *
 * ── 动作只有两种 ──
 *
 * create：bucket + title 决定路径；update：rel 指已有档案，正文整体替换。
 * 两者都要一个版本锚：update 记下目标当时的 updatedAt，确认时对不上就作废重算，
 * 绝不拿旧提案盖新内容。
 *
 * ── 存储 ──
 *
 * proposals/YYYY-MM-DD.jsonl，和草稿箱同一套写法：只追加，状态变更也追加一条
 * `{id, op:'settle', patch}`，折叠时后写的覆盖先写的。
 *
 * ── 为什么要专门一个 `op` ──
 *
 * 折叠时曾经只看「有没有 patch 字段」。可 patch-body 提案的**成品本身**
 * 就叫 `patch: { before, after }`，于是它一建出来就被当成结案补丁折叠掉：
 * 写进了 jsonl，却永远读不出来（2026-11-26 修）。结案行必须有一个
 * 提案记录永远不会有的标记 —— 就是 `op`。
 */
import { join } from 'node:path';
import { mkdir, readFile, appendFile, readdir } from 'node:fs/promises';
import { dataDirOf, isSafeRelPath, localDay } from './model.js';

export const ACTIONS = ['create', 'update', 'episode', 'retrigger', 'patch-body', 'delete-doc', 'merge'];
export const STATUSES = ['pending', 'applied', 'rejected', 'stale'];

/**
 * 提案从哪来。
 *
 *   draft —— 主人自己点「存进记忆」接住的（人的梦）
 *   dream —— 做梦整理出来的（海的梦）
 *
 * 两者走同一套提案、同一套确认，只是**入口的证据不同**：
 * 人的梦有草稿，海的梦有证据。别因为来源不同就多开一条写通道。
 */
export const SOURCES = ['draft', 'dream'];
export const EVIDENCE_KINDS = ['episode', 'doc', 'route'];

const MAX_BODY = 40_000;
const MAX_TITLE = 160;
const MAX_NOTE = 400;

const dayOf = (ts) => localDay(new Date(ts));

export function proposalsDirOf(settings) {
  return join(dataDirOf(settings), 'proposals');
}

async function append(settings, record) {
  const dir = proposalsDirOf(settings);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `${dayOf(record.at)}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
}

const strList = (v) =>
  (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x ?? '').trim()).filter((x) => x !== '');

/**
 * 梦境提案的「证据」。**没有证据的梦境提案一律拒** ——
 * 草稿提案靠 draftIds 挡「凭空写档案」，梦境提案靠这里挡，
 * 换的是锁，不是把门拆了。
 *
 *   { kind:'episode', episodeId, version, zone, before, why }  改一条 L3 钩子
 *   { kind:'doc',     rel, beforeUpdatedAt, why }              改一篇 L4 档案
 *   { kind:'route',   rel, keys:[…], why }                     给一篇档案补触发词
 */
function normalizeEvidence(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind ?? '').trim();
  const why = String(raw.why ?? '').trim().slice(0, 400);
  if (kind === 'episode') {
    const episodeId = String(raw.episodeId ?? '').trim();
    if (episodeId === '') return null;
    return {
      kind,
      episodeId,
      version: Number(raw.version) || 0,
      zone: String(raw.zone ?? '').slice(0, 20),
      before: String(raw.before ?? '').slice(0, 400),
      why,
    };
  }
  if (kind === 'doc') {
    const rel = String(raw.rel ?? '').replace(/\\/g, '/').trim();
    if (rel === '') return null;
    return { kind, rel, beforeUpdatedAt: Number(raw.beforeUpdatedAt) || 0, why };
  }
  if (kind === 'route') {
    const rel = String(raw.rel ?? '').replace(/\\/g, '/').trim();
    const keys = strList(raw.keys);
    if (rel === '' || keys.length === 0) return null;
    // 版本锚不能在这里丢：施工时要靠它判断「这篇在这中间有没有被改过」。
    return { kind, rel, keys, beforeUpdatedAt: Number(raw.beforeUpdatedAt) || 0, why };
  }
  return null;
}

/**
 * 建一份提案。
 *
 * `draftIds` 是来源草稿：一份提案可以对多条草稿（「这三条说的是一件事」）。
 * 但不许一份提案对零条 —— 那样它就成了凭空写档案的后门。
 */
export async function createProposal(settings, input = {}) {
  const at = Date.now();
  const action = ACTIONS.includes(input.action) ? input.action : 'create';
  const source = SOURCES.includes(input.source) ? input.source : 'draft';
  const draftIds = strList(input.draftIds);
  // 门一：草稿提案必须挂草稿 —— 不然它就是凭空写档案的后门。
  if (source === 'draft' && draftIds.length === 0) {
    return { ok: false, error: '草稿提案必须挂至少一条草稿（draftIds）' };
  }
  // 门二：梦境提案没有草稿，换成证据。强度一样，只是把锁换了。
  const evidence = normalizeEvidence(input.evidence);
  if (source === 'dream' && !evidence) {
    return { ok: false, error: '梦境提案必须带 evidence（episode / doc / route 三选一，写清依据）' };
  }
  if (source === 'dream' && action !== 'episode' && evidence?.kind === 'episode') {
    return { ok: false, error: '证据是 episode 时动作必须是 episode（改钩子，不是改档案）' };
  }
  if (source === 'dream' && action === 'episode' && evidence?.kind !== 'episode') {
    return { ok: false, error: '动作是 episode 时证据必须是 episode（要改哪条钩子）' };
  }
  // retrigger 是「只换触发词、正文一个字不动」—— 比 update 抄全文安全得多，
  // 所以它必须走 route 证据，绝不能拿 update 伪装。
  if (action === 'retrigger' && evidence?.kind !== 'route') {
    return { ok: false, error: 'retrigger 只管触发词，证据必须是 route（哪篇、换哪些词）' };
  }
  // retrigger 的「成品」就是那组新词，没有词就等于没施工。
  if (action === 'retrigger' && strList(input.triggers).length === 0) {
    return { ok: false, error: 'retrigger 提案必须给 triggers（换成哪几个词）' };
  }

  const title = String(input.title ?? '').trim().slice(0, MAX_TITLE);
  const body = String(input.body ?? '').trim().slice(0, MAX_BODY);
  if (title === '') return { ok: false, error: '提案要有 title（它就是档案标题）' };
  // 成品不是整篇正文的动作：retrigger（那组词）、delete-doc（搬走）、
  // patch-body（成品在 patch.after 里，硬要它抄全文等于给一次改错别的句子的机会）。
  const NO_BODY = ['retrigger', 'delete-doc', 'patch-body'];
  if (body === '' && !NO_BODY.includes(action)) {
    return { ok: false, error: '提案要有 body（成品正文，不是打算）' };
  }

  const rel = String(input.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const NEEDS_REL = ['update', 'retrigger', 'patch-body', 'delete-doc', 'merge'];
  if (NEEDS_REL.includes(action) && rel === '') {
    return { ok: false, error: `${action} 提案必须给 rel（要改哪篇）` };
  }
  // 按段判越界，不用子串：1..v2兼容.md 是正常文件名（#26）。
  // 空 rel 合法：create 提案本来就没有目标（新档案的名字由 title 决定）。
  if (rel !== '' && !isSafeRelPath(rel)) {
    return { ok: false, error: 'rel 必须是 cortex 里的相对路径（不许绝对路径或 ..）' };
  }

  // 改动越小，要求越死：局部改必须指定「哪一句原文」，且施工时要求唯一匹配。
  let patch = null;
  if (action === 'patch-body') {
    const before = String(input.patch?.before ?? '');
    const after = String(input.patch?.after ?? '');
    if (before === '') return { ok: false, error: 'patch-body 必须给 patch.before（要改哪一句原文）' };
    patch = { before: before.slice(0, 4000), after: after.slice(0, 4000) };
  }

  // 合并 = 主篇重写 + 副篇搬走，副篇清单不能空，否则就是普通 update。
  let cleanup = null;
  if (action === 'merge') {
    const list = (Array.isArray(input.cleanup) ? input.cleanup : [])
      .map((x) => ({
        rel: String(x?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim(),
        updatedAt: Number(x?.updatedAt) || 0,
      }))
      .filter((x) => x.rel !== '');
    if (list.length === 0) return { ok: false, error: 'merge 提案必须给 cleanup（把哪几篇搬走）' };
    if (list.some((x) => !isSafeRelPath(x.rel))) return { ok: false, error: 'cleanup 的 rel 必须是正常相对路径（不许绝对路径或 ..）' };
    cleanup = list;
  }

  const record = {
    id: `p_${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at,
    status: 'pending',
    action,
    source,
    draftIds,
    evidence,
    intent: String(input.intent ?? (source === 'dream' ? 'dream' : 'capture')),
    bucket: action === 'create' ? String(input.bucket ?? 'work') : null,
    rel: NEEDS_REL.includes(action) ? rel : null,
    // 局部改：只改这一处。施工时要求 before 在正文里唯一匹配。
    patch,
    // 合并：这些是要搬进 archive 的副篇。
    cleanup,
    title,
    description: String(input.description ?? '').trim(),
    triggers: strList(input.triggers),
    tags: strList(input.tags),
    body,
    // update 的版本锚：确认时目标档案的 updatedAt 必须还是这个值。
    base: input.base && typeof input.base === 'object'
      ? { rel: String(input.base.rel ?? rel), updatedAt: Number(input.base.updatedAt) || 0 }
      : action === 'update'
        ? { rel, updatedAt: Number(input.baseUpdatedAt) || 0 }
        : null,
    note: String(input.note ?? '').trim().slice(0, MAX_NOTE),
    supersedes: strList(input.supersedes),
  };
  await append(settings, record);
  return { ok: true, proposal: record };
}

/** 折叠所有日文件，按 id 取最后一次状态。 */
export async function listProposals(settings, { limit = 20, status = 'pending', draftIds } = {}) {
  const dir = proposalsDirOf(settings);
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
  const byId = new Map();
  for (const file of files.slice(-31)) {
    let raw = '';
    try {
      raw = await readFile(join(dir, file), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      // 结案行有 `op:'settle'`；老数据没有这个字段，用「无 action + 有 patch」
      // 兜底。**绝不能只凭 patch 判断**：patch-body 提案自己就带 patch。
      if (rec?.op === 'settle' || (!rec?.action && rec?.patch && rec.id)) {
        const cur = byId.get(rec.id);
        if (cur) Object.assign(cur, rec.patch);
        continue;
      }
      if (rec?.id) byId.set(rec.id, rec);
    }
  }
  let all = [...byId.values()].sort((a, b) => b.at - a.at);
  if (status) all = all.filter((p) => (p.status ?? 'pending') === status);
  if (Array.isArray(draftIds) && draftIds.length > 0) {
    const want = new Set(draftIds.map(String));
    all = all.filter((p) => (p.draftIds ?? []).some((d) => want.has(String(d))));
  }
  return all.slice(0, Math.min(100, Math.max(1, limit)));
}

/**
 * 按 id 直接扫 JSONL（2026-11-26 #22）。
 *
 * 为什么不走 `listProposals`：它给面板分页、最多 100 条。历史攒过一百条之后，
 * 老提案不在那一页里，`getProposal` 就返回 null —— 面板上点「确定」没反应，
 * 看起来像一条僵尸提案。这里只保留目标 id，扫全量日文件。
 */
async function findProposalById(settings, id) {
  const want = String(id ?? '');
  if (want === '') return null;
  const dir = proposalsDirOf(settings);
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return null;
  }
  let found = null;
  for (const file of files) {
    let raw = '';
    try {
      raw = await readFile(join(dir, file), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (String(rec?.id ?? '') !== want) continue;
      if (rec?.op === 'settle' || (!rec?.action && rec?.patch)) {
        if (found) Object.assign(found, rec.patch);
        continue;
      }
      found = rec;
    }
  }
  return found;
}

export async function getProposal(settings, id) {
  return findProposalById(settings, id);
}

/**
 * 结案：applied / rejected / stale。
 *
 * 只改状态，不删行 —— 被拒的提案留在那儿，「上次说要这么写」本身是信息。
 */
export async function settleProposal(settings, id, status, patch = {}) {
  if (!STATUSES.includes(status)) return false;
  const known = await getProposal(settings, id);
  if (!known) return false;
  await append(settings, {
    id: String(id),
    at: Date.now(),
    // 这个 op 是折叠时的判据：提案记录不会有它，patch-body 的 patch 也不会被误认。
    op: 'settle',
    patch: { status, settledAt: Date.now(), ...patch },
  });
  return true;
}
