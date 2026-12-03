/**
 * 草稿箱：一键「存进记忆」的**接住层**。
 *
 * ── 为什么不直接写某一层 ──
 *
 * 分类是判断，不是输入：要去重、要判断进 L3（每轮注入的便签/日记/近况）还是皮层（靠检索）、
 * 要写 frontmatter 与触发词、要认得出和已有档案是不是同一件事的旧版本。
 * 按钮做不了这些，硬做就是**静默写错** —— 而静默写错正是这套记忆存在的理由。
 * 所以按钮只负责接住（指针 + 意图），分层留给巩固那一刻的模型。
 *
 * ── 存储 ──
 *
 * inbox/YYYY-MM-DD.jsonl，**只追加**。状态更新也追加一条 `{id, patch}`，
 * 折叠时后写的覆盖先写的 —— 不改历史行，和 L3 的写法一致。
 *
 * ── 预算 ──
 *
 * 它不进注入、不参与检索、不占 L1/L2 的预算。塞多少条都不影响每轮成本。
 */
import { join } from 'node:path';
import { mkdir, readFile, appendFile, readdir } from 'node:fs/promises';
import { dataDirOf, localDay } from './model.js';

export const INTENTS = ['capture', 'rule', 'archive'];
const MAX_TEXT = 4000;

export function inboxDirOf(settings) {
  return join(dataDirOf(settings), 'inbox');
}

/**
 * 按**本地时区**取日期。原先用 `toISOString().slice(0,10)` 是 UTC ——
 * 晚上 10 点存进草稿箱，归档文件名却写成第二天，和 L3 的本地日文件对不上。
 */
const dayOf = (ts) => localDay(new Date(ts));

async function append(settings, record) {
  const dir = inboxDirOf(settings);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `${dayOf(record.at)}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
}

/**
 * 接住一条。
 *
 * `intent` 是**人的意图**，不是层：capture=记住这件事 / rule=这是规矩 /
 * archive=这段留着。它只是提示，最终落哪层由模型在巩固时判断。
 */
export async function captureDraft(settings, input = {}) {
  const at = Date.now();
  const record = {
    id: `d_${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    at,
    intent: INTENTS.includes(input.intent) ? input.intent : 'capture',
    status: 'draft',
    sessionId: input.sessionId ? String(input.sessionId) : null,
    since: Number(input.since) || 0,
    title: String(input.title ?? '').slice(0, 120),
    text: String(input.text ?? '').trim().slice(0, MAX_TEXT),
  };
  await append(settings, record);
  return record;
}

/** 折叠所有日文件，按 id 取最后一次状态。`status: null` 表示不过滤。 */
export async function listDrafts(settings, { limit = 20, status = 'draft' } = {}) {
  const dir = inboxDirOf(settings);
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
      if (rec?.patch && rec.id) {
        const cur = byId.get(rec.id);
        if (cur) Object.assign(cur, rec.patch);
        continue;
      }
      if (rec?.id) byId.set(rec.id, rec);
    }
  }
  const all = [...byId.values()].sort((a, b) => b.at - a.at);
  const filtered = status ? all.filter((d) => (d.status ?? 'draft') === status) : all;
  return filtered.slice(0, Math.min(100, Math.max(1, limit)));
}

/**
 * 直接扫 JSONL 找指定 id 的草稿（2026-11-26 #22）。
 *
 * 为什么不走 `listDrafts`：它按「最多 100 条」截断，那是给面板分页用的。
 * 攒了几百条历史之后，老草稿不在前 100 里，`markDrafts` 就认为「没这条」——
 * 面板上点了「不要了」却没反应，像一条僵尸草稿。
 */
async function findDraftsByIds(settings, ids) {
  const want = new Set(ids.map(String));
  const out = new Map();
  if (want.size === 0) return out;
  const dir = inboxDirOf(settings);
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return out;
  }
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
      const id = String(rec?.id ?? '');
      if (!want.has(id)) continue;
      if (rec?.patch) {
        const cur = out.get(id);
        if (cur) Object.assign(cur, rec.patch);
        continue;
      }
      out.set(id, rec);
    }
  }
  return out;
}

/** 标记草稿：done=已整理完 / dismissed=不要了。都是追加，不删行。 */
export async function markDrafts(settings, ids, status = 'done') {
  const wanted = (Array.isArray(ids) ? ids : [ids]).filter(Boolean).map(String);
  if (wanted.length === 0) return 0;
  // 直接按 id 找，不经过 100 条截断（#22）。
  const known = await findDraftsByIds(settings, wanted);
  let n = 0;
  for (const id of wanted) {
    if (!known.has(id)) continue;
    await append(settings, { id, at: Date.now() + n, patch: { status } });
    n += 1;
  }
  return n;
}

export async function inboxCount(settings) {
  return (await listDrafts(settings, { limit: 100 })).length;
}

/**
 * 收据：给「回执」讲实话用。
 * 没说清楚「在哪、会不会淡、能不能搜到」的回执，等于没有回执。
 */
export function receiptOf(records) {
  const n = records.length;
  return {
    ok: true,
    captured: n,
    ids: records.map((r) => r.id),
    where: 'inbox',
    note:
      n === 0
        ? '没接住任何东西'
        : `已收进「人的梦」${n} 条，**还没进记忆**；整理时会给出成品提案，你点「确定」才写进档案`,
  };
}

// 保留：将来若要做「从会话日志补正文」，入口在这里。
export async function writeDraftText(settings, id, text) {
  await append(settings, { id, at: Date.now(), patch: { text: String(text ?? '').slice(0, MAX_TEXT) } });
}
