/**
 * 梦境报告：每次做梦留一笔账。
 *
 * ── 为什么梦本身也要记账 ──
 *
 * 梦可能什么都没发现，也可能提了五条全是误报。这两种都得看得见 ——
 * 否则半年后没人能回答「这个梦到底有没有用」，只会觉得它每周在瞎整理。
 *
 * ── 结构 ──
 *
 * `dreams/YYYY-MM-DD.jsonl`，和 L3、草稿箱同一套写法：**只追加**。
 * 一次梦 = 一个 id，三行记录：
 *   { id, kind:'scan',  at, scanned, candidates }   扫到了什么
 *   { id, kind:'link',  at, proposalId }            提了哪条提案
 *   { id, kind:'note',  at, text }                  看了但没提，为什么
 *
 * 折叠时按 id 合并成一个对象。这样「提了几条、放弃了几条、为什么放弃」
 * 一句话就能回答，而且不改历史行。
 */
import { join } from 'node:path';
import { mkdir, readFile, appendFile, readdir } from 'node:fs/promises';
import { dataDirOf, localDay } from './model.js';

export function dreamsDirOf(settings) {
  return join(dataDirOf(settings), 'dreams');
}

async function append(settings, record) {
  const dir = dreamsDirOf(settings);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `${localDay(new Date(record.at))}.jsonl`), `${JSON.stringify(record)}\n`, 'utf8');
}

const strId = (v) => String(v ?? '').trim();

/**
 * 候选在报告里的「指向」。
 *
 * duplicate-doc 没有 rel（它是 a/b 两篇），contract-echo 的重点是 L1 那句原文；
 * 老写法只认 episodeId/rel/key，这两类会记成空字符串（2026-11-26 修）。
 */
function candidateRef(c) {
  if (c?.kind === 'duplicate-doc') return `${String(c.a ?? '')} ↔ ${String(c.b ?? '')}`.trim();
  if (c?.kind === 'contract-echo') return `${String(c.rel ?? '')} ← ${String(c.item ?? '')}`.trim();
  return String(c?.episodeId ?? c?.rel ?? c?.key ?? '');
}

/** 开一场梦：记下扫到了什么。 */
export async function openDream(settings, { scanned = {}, candidates = [], notes = [], errors = [], ledger = [] } = {}) {
  const at = Date.now();
  const id = `d_${at.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await append(settings, {
    id,
    kind: 'scan',
    at,
    scanned: {
      episodes: Number(scanned.episodes) || 0,
      routes: Number(scanned.routes) || 0,
      docs: Number(scanned.docs) || 0,
      coverageDays: Number(scanned.coverageDays) || 0,
      conflicts: Number(scanned.conflicts) || 0,
    },
    // 每个检测器扫了多少、报了多少。留着是为了以后回答「那场梦到底跑没跑」——
    // 只有 candidates 的话，空报告和没跑起来分不出来（2026-11-09）。
    ledger: (Array.isArray(ledger) ? ledger : []).map((r) => ({
      detector: String(r?.detector ?? ''),
      scanned: r?.scanned === null || r?.scanned === undefined ? null : Number(r.scanned) || 0,
      found: Number(r?.found) || 0,
      ms: Number(r?.ms) || 0,
      ...(r?.failed ? { failed: true } : {}),
    })),
    // 候选只留摘要：正文和证据在提案里，报告里存全量会把文件撑爆。
    candidates: (Array.isArray(candidates) ? candidates : []).map((c) => ({
      kind: String(c?.kind ?? ''),
      ref: candidateRef(c).slice(0, 200),
      why: String(c?.why ?? '').slice(0, 200),
    })),
    notes: (Array.isArray(notes) ? notes : []).map((n) => String(n).slice(0, 200)),
    errors: (Array.isArray(errors) ? errors : []).map((e) => `${e?.detector}: ${e?.error}`.slice(0, 200)),
  });
  return id;
}

/** 这场梦提了一条提案。 */
export async function noteDreamProposal(settings, dreamId, proposalId) {
  const id = strId(dreamId);
  if (id === '') return false;
  await append(settings, { id, kind: 'link', at: Date.now(), proposalId: strId(proposalId) });
  return true;
}

/** 这条候选我看过了，决定不提 —— 理由要写下来，否则「为什么没提」永远是个谜。 */
export async function noteDreamSkip(settings, dreamId, text) {
  const id = strId(dreamId);
  const body = String(text ?? '').trim();
  if (id === '' || body === '') return false;
  await append(settings, { id, kind: 'note', at: Date.now(), text: body.slice(0, 400) });
  return true;
}

/**
 * 折叠出最近几场梦。
 *
 * 按 id 合并 scan / link / note 三种行；没有 scan 的孤儿行（理论上不会出现）直接丢。
 */
export async function listDreams(settings, { limit = 10 } = {}) {
  const dir = dreamsDirOf(settings);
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
      if (!rec?.id) continue;
      const cur = byId.get(rec.id) ?? { id: rec.id, at: 0, scans: null, proposals: [], notes: [] };
      if (rec.kind === 'scan') {
        cur.at = Number(rec.at) || cur.at;
        cur.scans = rec;
      } else if (rec.kind === 'link' && rec.proposalId) {
        if (!cur.proposals.includes(rec.proposalId)) cur.proposals.push(rec.proposalId);
      } else if (rec.kind === 'note' && rec.text) {
        cur.notes.push(String(rec.text));
      }
      byId.set(rec.id, cur);
    }
  }
  const all = [...byId.values()].filter((d) => d.scans !== null);
  for (const d of all) {
    // 候选里有几类、提了几条、放弃了几条 —— 一句话看得懂的三个数。
    const cands = d.scans.candidates ?? [];
    d.stats = {
      candidates: cands.length,
      proposed: d.proposals.length,
      skipped: d.notes.length,
      byKind: cands.reduce((acc, c) => {
        acc[c.kind] = (acc[c.kind] ?? 0) + 1;
        return acc;
      }, {}),
    };
  }
  return all.sort((a, b) => b.at - a.at).slice(0, Math.min(100, Math.max(1, limit)));
}

/** 最近一场梦：到点提醒时用来判断「上次什么时候做的」。 */
export async function lastDreamAt(settings) {
  const list = await listDreams(settings, { limit: 1 });
  return list.length > 0 ? Number(list[0].at) || 0 : 0;
}