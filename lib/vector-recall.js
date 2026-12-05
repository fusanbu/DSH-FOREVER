/**
 * 混合检索：BM25F（主）+ 向量（副），用 RRF 并名次。
 *
 * ── 为什么向量只做副手 ──
 *
 * 字面命中在这套库里有不可替代的位置：私房黑话（`闪没`、`假数字`）只有撞词认得，
 * 向量给这些词算出来的余弦附近全是「看起来像的词」，反而把真答案挤下去。
 * 向量的价值是另一个方向：用户换了一种说法，字面一个词都没撞上，但意思到了。
 *
 * 所以顺序是固定的：**先算字面，字面已经够（满额、高分）就不必多问向量**；
 * 向量只负责把「字面没捞到、但语义明显近」的补进候选。融合用 RRF，
 * 不按分数拼 —— BM25F 是量纲分、余弦是 [-1,1]，没有共同单位。
 *
 * ── 调用约定 ──
 *
 * 这个函数**只在开关打开时**被调用。关闭时调用方直接走 `searchDocs`，
 * 一行都不会经过这里 —— 「关掉 = 拓扑上不出现」的承诺就是靠这个守的。
 */
import { searchDocs, normRel } from './recall.js';
import { loadIndex, l4Id, query as queryVectors, relOfId } from './vector-index.js';
import { rrf } from './vector.js';

/** 向量那一路召回多少条。比最终 limit 大一些，让 RRF 有得挑。
 *  实际用量读 `settings.vectorPool`：这个常量只是设置缺失时的兜底。 */
const SEMANTIC_POOL = 20;
/** 后翻的上限：第一批空的时候才往后翻，翻到这里还空就停。 */
const SEMANTIC_POOL_MAX = 100;

/**
 * @param {object[]} docs
 * @param {string} queryText
 * @param {{ dataDir:string, provider:object, limit?:number, settings?:object, corpus?:object[], supersedeIndex?:Map, buckets?:string[] }} opts
 */
export async function hybridSearchDocs(docs, queryText, opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8));
  const literal = searchDocs(docs, queryText, opts);

  const { provider, dataDir } = opts;
  if (!provider || !dataDir) return { hits: literal, semantic: [], fused: false };
  if (String(queryText ?? '').trim() === '') return { hits: literal, semantic: [], fused: false };

  // 字面已经吃满、而且分都不低：没有「漏掉的东西」要补，别白花一次 embedding。
  if (literal.length >= limit && Number(literal[0]?.score) >= 12) {
    return { hits: literal, semantic: [], fused: false };
  }

  let st;
  try {
    st = await provider.status();
  } catch {
    return { hits: literal, semantic: [], fused: false };
  }
  // `standby`（本地模型已装、只是睡着）**不算不可用**。
  // 以前这里只认 `ready`，于是模型一睡着，语义召回就永远静默跳过 ——
  // 从外面看和「向量关了」一模一样。真下结论要走下面的 embed，
  // 那一步会按需把进程拉起来（2026-11-28 实机验证时抓到的坑）。
  if (st.state !== 'ready' && st.state !== 'standby') return { hits: literal, semantic: [], fused: false };

  const idx = await loadIndex(dataDir);
  if (!idx.manifest || idx.byId.size === 0) return { hits: literal, semantic: [], fused: false };

  let qv;
  try {
    const res = await provider.embed([queryText]);
    qv = res.vectors[0];
  } catch {
    // embedding 失败不该让整次检索失败 —— 字面结果照常返回。
    return { hits: literal, semantic: [], fused: false };
  }

  const literalIds = literal.map((h) => l4Id(h.rel));
  const byId = new Map();
  for (const h of literal) byId.set(l4Id(h.rel), h);
  const docByRel = new Map(docs.map((d) => [d.rel, d]));

  const buckets = Array.isArray(opts.buckets) && opts.buckets.length ? new Set(opts.buckets) : null;
  const superseded = opts.supersedeIndex ?? null;

  /** 用当前这批语义候选融合一次，返回过滤后的前 limit 条。 */
  const fuse = (sem) => {
    const fusedScores = rrf([literalIds, sem.map((s) => s.id)]);
    return [...fusedScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, fusedScore]) => {
        const existing = byId.get(id);
        if (existing) {
          return {
            ...existing,
            fusedScore,
            where: Array.from(new Set([...(existing.where ?? []), 'semantic'])),
          };
        }
        const rel = relOfId(id);
        const doc = docByRel.get(rel);
        if (!doc) return null;
        // 语义那一路是照**全量**索引查的，所以归档 / 越界分桶的档案会跟着游回来；
        // 这里按同一套可见性规矩摘掉（字面那一路的老口径见 L4 文档）。
        if (String(doc.status ?? '') === 'archived') return null;
        if (buckets && !buckets.has(doc.bucket)) return null;
        const by = superseded?.get(normRel(rel)) ?? null;
        return {
          ...pickDoc(doc),
          score: 0,
          tokenMatches: 0,
          where: ['semantic'],
          tier: 'vector',
          fusedScore,
          ...(by ? { supersededBy: by } : {}),
        };
      })
      .filter(Boolean)
      // 先过滤、再截断（2026-12-05）：语义前几名若都是 archived，
      // 先 slice 会把名额占满，后面明明有合格的活档也进不来 —— 最坏直接返回空。
      .slice(0, limit);
  };

  const startK = Math.max(5, Math.min(SEMANTIC_POOL_MAX, Number(opts?.settings?.vectorPool) || SEMANTIC_POOL));
  let k = startK;
  let sem = [];
  let hits = [];
  /**
   * 分页往后翻（2026-12-05）：
   *   · 第一批就有合格结果 → 立刻返回，平常不多花一次点积；
   *   · 第一批空、而且还能翻到更多候选 → 翻倍再试，最多到 SEMANTIC_POOL_MAX；
   *   · 翻到上限仍空 → 带 poolExhausted，回执写「这次查的范围里没找到」。
   */
  for (;;) {
    sem = queryVectors(dataDir, qv, { kind: 'l4', k });
    if (sem.length === 0) return { hits: literal, semantic: [], fused: false, filtered: literal.filtered };
    hits = fuse(sem);
    if (hits.length > 0) break;
    if (sem.length < k) break; // 能翻到的候选已经到头（再翻也只是同一批）
    if (k >= SEMANTIC_POOL_MAX) break;
    k = Math.min(SEMANTIC_POOL_MAX, k * 2);
  }

  // `filtered` / `expanded` 是字面那一路算出来的账，不能因为走了融合就丢掉 ——
  // 丢了以后模型会看到「没有结果」却看不到「有几篇被分档线砍了」。
  return {
    hits,
    semantic: sem,
    fused: true,
    filtered: literal.filtered,
    expanded: literal.expanded,
    ...(hits.length === 0 ? { poolExhausted: true, poolUsed: sem.length } : {}),
  };
}

/** 从原始 doc 里挑检索结果需要的字段。和 recall.js 的 pick 保持同形。
 *  `chars` 字段名必须对齐（以前写 `bodyChars`，下游读 `h.chars` 永远是 undefined）。 */
function pickDoc(d) {
  return {
    rel: d.rel,
    bucket: d.bucket,
    file: d.file,
    title: d.title,
    description: d.description,
    triggers: d.triggers,
    tags: d.tags,
    status: d.status,
    chars: d.chars ?? d.bodyChars,
    updatedAt: d.updatedAt,
  };
}