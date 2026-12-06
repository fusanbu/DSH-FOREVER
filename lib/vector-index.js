/**
 * 向量索引：皮层（L4）与海马体（L3）的语义镜像。
 *
 * ── 它是缓存，不是事实源 ──
 *
 * 事实永远在 `cortex/*.md` 和 `episodic/*.jsonl` 里。这里存的是「这两份正文
 * 各自被编码成什么向量」——删掉随时重建，坏了也不该影响任何读路径。
 * 跟 `index/triggers.json` 是同一条哲学：生成物可以被怀疑、被重算、被丢弃。
 *
 * ── 为什么只做文档级 ──
 *
 * 每篇档案一个向量，不切 chunk。理由在 vector.js 的 clipText 里写了：
 * 先求「找得到哪一篇」，不求「找到第几段」。切块会让「这篇讲什么」这个信号
 * 碎掉，而且 4000 字的档案切成 8 块就是 8 倍 embed 成本和 8 倍存储，
 * 换来的精度提升在「一篇一个主题」的库结构里很小。
 *
 * ── 增量靠内容哈希 ──
 *
 * 不看 mtime：`updatedAt` frontmatter 可能被手改、mtime 可能在复制/恢复时变。
 * 直接算正文（标题+描述+正文）的 sha1，改一个字就重嵌，成本是几百篇几百毫秒。
 * 这也让「同一份库从别的机器拷过来」时索引可以整体复用。
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { clipText, decodeVector, encodeVector, topK } from './vector.js';
import { writeTextAtomic } from './store.js';

export const VECTOR_DIR = 'vector';
export const MANIFEST_FILE = 'manifest.json';
export const VECTORS_FILE = 'vectors.jsonl';

/** 内存里缓存的索引，按数据目录分开。进程内多实例（不同 dataDir）不会串。 */
const cache = new Map();

/** 同一次启动里只允许一个同步在跑，两个同时跑会互相覆盖 jsonl。 */
let syncing = null;

function dirOf(dataDir) {
  return join(dataDir, VECTOR_DIR);
}

function sha1(text) {
  return createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex');
}

/** L4 一条文档要喂给模型的文本：标题 + 描述 + 正文。触发词/标签不喂——
 *  那是给白质路由用的短词，混进正文会把主题稀释。 */
export function l4Text(doc) {
  return clipText(`${doc?.title ?? ''}\n${doc?.description ?? ''}\n${doc?.body ?? ''}`, 6000);
}

/** L3 一条钩子要喂的文本：hook 本身 + 标签。钩子本来就只有一两句话，不用截。 */
export function l3Text(ep) {
  const tags = Array.isArray(ep?.tags) ? ep.tags.join('、') : '';
  return clipText(`${ep?.hook ?? ''}\n${tags}`, 1000);
}

export function l4Id(rel) {
  return `l4:${rel}`;
}

export function l3Id(id) {
  return `l3:${id}`;
}

export function relOfId(id) {
  return String(id ?? '').replace(/^l4:/, '');
}

export function episodeIdOf(id) {
  return String(id ?? '').replace(/^l3:/, '');
}

export function kindOfId(id) {
  return String(id ?? '').startsWith('l3:') ? 'l3' : 'l4';
}

async function readJson(path, fallback) {
  try {
    const text = await readFile(path, 'utf8');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * 读索引进内存。返回 `{ manifest, rows, byId }`。
 *
 * 没建过索引时返回空结构，不抛错 —— 「向量开着但索引还没建」是正常中间态，
 * 检索遇到它应该静默退回字面，而不是让整轮报错。
 */
export async function loadIndex(dataDir, { force = false } = {}) {
  const dir = dirOf(dataDir);
  const manifestPath = join(dir, MANIFEST_FILE);
  const vectorsPath = join(dir, VECTORS_FILE);
  const manifest = await readJson(manifestPath, null);
  const stamp = manifest?.updatedAt ?? 0;
  const hit = cache.get(dataDir);
  if (!force && hit && hit.stamp === stamp) return hit;

  /** @type {Map<string, Float32Array>} */
  const byId = new Map();
  if (manifest) {
    try {
      const text = await readFile(vectorsPath, 'utf8');
      const dim = Number(manifest.dim) || 0;
      for (const line of text.split(/\r?\n/)) {
        const raw = line.trim();
        if (raw === '') continue;
        let row;
        try {
          row = JSON.parse(raw);
        } catch {
          continue;
        }
        const vec = decodeVector(row.v, dim);
        if (vec.length > 0) byId.set(String(row.id), vec);
      }
    } catch {
      // 索引文件坏了就当没建过；下次 sync 会重建。
    }
  }
  const out = { dir, manifest: manifest ?? null, byId, stamp };
  cache.set(dataDir, out);
  return out;
}

/**
 * 同步索引：把新增/变化的文档重嵌，删掉已经消失的。
 *
 * @param {string} dataDir
 * @param {{docs?: Array, episodes?: Array}} source
 * @param {{embed: Function}} provider
 * @param {{onProgress?: Function, batch?: number}} opts
 */
export async function syncIndex(dataDir, source, provider, opts = {}) {
  if (syncing) return syncing;
  syncing = doSync(dataDir, source, provider, opts).finally(() => {
    syncing = null;
  });
  return syncing;
}

async function doSync(dataDir, source, provider, opts) {
  const log = typeof opts?.log === 'function' ? opts.log : () => {};
  const dir = dirOf(dataDir);
  await mkdir(dir, { recursive: true });
  const current = await loadIndex(dataDir);
  /**
   * 换模型 = 换了一把尺子。
   *
   * 旧向量是旧模型算的，和新的余弦根本不在同一个空间里 —— 留着它们，
   * 索引看起来「已建好」，查出来的相似度却全是噪声，而且没有任何报错。
   * 所以模型名一变，旧缓存整体作废、全量重嵌（2026-11-26）。
   */
  const oldModel = String(current.manifest?.model ?? '');
  const wantModel = String(opts?.model ?? '');
  const modelChanged = oldModel !== '' && wantModel !== '' && oldModel !== wantModel;
  const old = modelChanged ? null : current.manifest;
  const oldItems = old?.items ?? {};
  if (modelChanged) {
    await clearIndex(dataDir);
    current.byId.clear();
    log(`向量模型已换（${oldModel} → ${wantModel}），清空旧索引全量重嵌`);
  }

  const docs = Array.isArray(source.docs) ? source.docs : [];
  const episodes = Array.isArray(source.episodes) ? source.episodes : [];

  /** 目标集合：id → { kind, hash, text } */
  const wanted = new Map();
  for (const doc of docs) {
    if (!doc?.rel) continue;
    const text = l4Text(doc);
    if (text.trim() === '') continue;
    wanted.set(l4Id(doc.rel), { kind: 'l4', hash: sha1(text), text });
  }
  for (const ep of episodes) {
    if (!ep?.id) continue;
    const text = l3Text(ep);
    if (text.trim() === '') continue;
    wanted.set(l3Id(ep.id), { kind: 'l3', hash: sha1(text), text });
  }

  // 已经有的、且哈希没变的，直接搬过来。
  const keep = new Map();
  for (const [id, vec] of current.byId) {
    const item = wanted.get(id);
    if (item && oldItems[id]?.hash === item.hash) keep.set(id, vec);
  }

  // 要新嵌的。
  const dirty = [];
  for (const [id, item] of wanted) {
    if (!keep.has(id)) dirty.push({ id, ...item });
  }

  const dim = Number(old?.dim) || 0;
  let newDim = dim;
  if (dirty.length > 0) {
    const { vectors, dim: d } = await provider.embed(dirty.map((x) => x.text));
    if (vectors.length !== dirty.length) throw new Error('embedding 返回条数与请求不一致');
    newDim = d || dim;
    dirty.forEach((item, i) => keep.set(item.id, vectors[i]));
    if (opts.onProgress) opts.onProgress({ done: dirty.length, total: dirty.length });
  }

  // 写 vectors.jsonl：临时文件 + rename，避免写一半被读到。
  const lines = [];
  for (const [id, vec] of keep) lines.push(JSON.stringify({ id, v: encodeVector(vec) }));
  const tmp = `${join(dir, VECTORS_FILE)}.tmp`;
  await writeFile(tmp, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  await rename(tmp, join(dir, VECTORS_FILE));

  // manifest 只记「有哪些 id、各自哈希」，不记向量本身。
  const items = {};
  for (const [id, item] of wanted) items[id] = { kind: item.kind, hash: item.hash };
  const manifest = {
    model: String(opts.model ?? old?.model ?? ''),
    dim: newDim,
    updatedAt: Date.now(),
    total: wanted.size,
    l4: Array.from(wanted.values()).filter((x) => x.kind === 'l4').length,
    l3: Array.from(wanted.values()).filter((x) => x.kind === 'l3').length,
    items,
  };
  await writeTextAtomic(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2));

  cache.delete(dataDir);
  const fresh = await loadIndex(dataDir, { force: true });
  return {
    total: wanted.size,
    added: dirty.length,
    removed: current.byId.size - keep.size,
    dim: newDim,
    manifest,
    byId: fresh.byId,
  };
}

/**
 * 只查某一类（l4 / l3），返回 `[{ id, score }]`，id 保留前缀。
 *
 * ── 为什么要最低及格分（2026-11-26）──
 *
 * `topK` 一定会返回前 k 条：余弦 0.05 的「毫无关系」也是第 k 名。
 * 以前没有门槛，于是开了向量之后：`forever_search` 永远不会 miss（每轮都能塞一条），
 * L3 语义预取每轮 100% 有一条「意思最近」的钩子 —— 那不是「想起」，那是必答。
 * 门槛按层给：L4 一篇档案是一大段混合主题，0.45 已经算「确实在讲同一件事」；
 * L3 钩子只有一两句话，短句之间余弦天然偏高，所以卡得更高（0.50）。
 */
export const MIN_SCORE = { l4: 0.45, l3: 0.5 };

export function query(dataDir, vec, { kind = 'l4', k = 20, minScore } = {}) {
  const entry = cache.get(dataDir);
  if (!entry || entry.byId.size === 0) return [];
  const items = [];
  for (const [id, v] of entry.byId) {
    if (kind !== 'any' && kindOfId(id) !== kind) continue;
    items.push({ id, vec: v });
  }
  const floor = Number.isFinite(minScore)
    ? Number(minScore)
    : kind === 'l3'
      ? MIN_SCORE.l3
      : kind === 'l4'
        ? MIN_SCORE.l4
        : 0;
  const hits = topK(vec, items, k);
  // 不足分的**一条都不留**：留一条「最像的噪声」比留空更糟，
  // 它会被下游当成「确实有相关记忆」。
  return hits.filter((h) => h.score >= floor);
}

/** 给面板看的一眼状态：多少条、多大、上次什么时候。 */
export async function stats(dataDir) {
  const entry = await loadIndex(dataDir);
  const m = entry.manifest;
  if (!m) return { built: false, total: 0, l4: 0, l3: 0, dim: 0, updatedAt: 0 };
  return {
    built: true,
    total: Number(m.total) || 0,
    l4: Number(m.l4) || 0,
    l3: Number(m.l3) || 0,
    dim: Number(m.dim) || 0,
    model: String(m.model ?? ''),
    updatedAt: Number(m.updatedAt) || 0,
  };
}

/**
 * 彻底清掉索引（模型换了、或者用户想从头重建时用）。
 *
 * 同步索引本身已经会删掉消失的条目、复用它认为没变的，所以「重建」不一定要走这里；
 * 这里只处理「一把尺子换成另一把」的情况 —— 旧向量按旧模型算的，留着没意义。
 */
export async function clearIndex(dataDir) {
  const dir = dirOf(dataDir);
  cache.delete(dataDir);
  await Promise.all(
    [MANIFEST_FILE, VECTORS_FILE].map((name) =>
      unlink(join(dir, name)).catch(() => {
        /* 本来就不存在也算清干净 */
      }),
    ),
  );
}