/**
 * 向量核心：数学、序列化、融合。**零依赖、不碰 IO。**
 *
 * ── 它为什么是单独一层 ──
 *
 * 向量检索里真正会写错的是三件事：余弦算错、相似度越界、融合时把名次当分数加。
 * 这三件都跟「从哪儿拿向量」无关，所以放在这里，provider（Ollama / 兼容接口 /
 * 将来的本地 ONNX）只负责吐 `Float32Array`，别的一概不管。
 *
 * ── 为什么不用向量库 ──
 *
 * 皮层现在 48 篇、按经验几百篇封顶，一次全量点积是「几百 × 1024 次乘加」，
 * 几毫秒。为这点计算引一个索引库（HNSW / FAISS）会换来三样坏东西：
 * 索引与正文不一致、多一份要维护的二进制、以及「它到底为什么没召回到」查不清。
 * 等真到十万条再说，那时候换掉的也只是 topK 下面那一行。
 */

/** 余弦相似度。两向量都为零时返回 0（不是 NaN）—— 空文本的向量在真实模型里不会出现，
 *  但索引损坏或全零行会出现，NaN 会把排序整个搅乱。 */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  const v = dot / (Math.sqrt(na) * Math.sqrt(nb));
  // 浮点误差可能让它略超 1，夹回去 —— 调用方会拿它当「百分比」用，1.0000001 很难看。
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

/**
 * 取分数最高的 k 条。`items` 是 `{ id, vec }[]`，`query` 是 Float32Array。
 *
 * 用「插入排序维护一个长度 k 的小数组」，不是全排 —— k 通常 10~50，
 * 而条目可能几千，全排是白花钱。
 */
export function topK(query, items, k = 20) {
  const out = [];
  for (const item of items) {
    const score = cosine(query, item.vec);
    if (out.length < k) {
      out.push({ id: item.id, score });
      if (out.length === k) out.sort((x, y) => y.score - x.score);
    } else if (score > out[k - 1].score) {
      out[k - 1] = { id: item.id, score };
      out.sort((x, y) => y.score - x.score);
    }
  }
  return out.sort((x, y) => y.score - x.score);
}

/**
 * Reciprocal Rank Fusion：把几路「名次」并成一个分。
 *
 * 为什么不用「各自归一化再相加」：BM25F 的分数是量纲（词频 × IDF），
 * 余弦是 [-1,1]，两者没有共同单位，归一化要靠每条查询的 min/max ——
 * 那等于让「这次查询的最高分」决定「这次查询的权重」，一条只有零命中的查询
 * 会把噪声抬成第一。RRF 只用名次，天然免疫这个问题。
 *
 * k=60 是 RRF 的经典默认值：第 1 名拿 1/61，第 2 名 1/62……名次间差距压得很平，
 * 这正是我们要的 —— 向量那一路只需要「挤进前几名」就能影响结果，不需要赢。
 *
 * @param {Array<Array<{id: string}>>} lists 每路按分数从高到低排好
 * @returns {Map<string, number>} id → 融合分
 */
export function rrf(lists, k = 60) {
  const scores = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    // 同一路里重复出现的 id 只算最好那次名次，重复名次会给同一篇刷分。
    const seen = new Set();
    list.forEach((item, index) => {
      const id = typeof item === 'string' ? item : item?.id;
      if (!id || seen.has(id)) return;
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return scores;
}

/**
 * Float32Array → base64 字符串（存索引用）。
 *
 * 为什么不用 JSON 数组：1024 维的 float 用 JSON 存约 20KB，base64 是 5.5KB，
 * 而且 JSON.parse 几百篇会明显慢。二进制 + base64 是「人还能看懂是啥」的前提下最省的。
 */
export function encodeVector(vec) {
  if (!vec || vec.length === 0) return '';
  const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  return buf.toString('base64');
}

/** base64 → Float32Array。长度不是 4 的倍数说明索引坏了，返回空数组让调用方跳过这一条。 */
export function decodeVector(text, expectedDim = 0) {
  if (!text) return new Float32Array(0);
  let buf;
  try {
    buf = Buffer.from(text, 'base64');
  } catch {
    return new Float32Array(0);
  }
  if (buf.byteLength === 0 || buf.byteLength % 4 !== 0) return new Float32Array(0);
  // Buffer 的底层可能不是对齐的，拷一份再当 Float32Array 看。
  const copy = new Uint8Array(buf);
  const out = new Float32Array(copy.buffer, 0, copy.byteLength / 4);
  if (expectedDim > 0 && out.length !== expectedDim) return new Float32Array(0);
  return out;
}

/**
 * 把长文本截到模型能吃下的长度。
 *
 * 不引 tokenizer：embedding 接口按 token 计费/限长，但我们的输入是档案正文，
 * 一段 4000 字符的中文大约 2500~3000 token，主流模型上限 512~8192 不等。
 * 这里按**字符**粗截，宁可少喂一点：截断处语义丢了，比整篇被接口拒掉强。
 * 真正的分块留给将来 —— 现在每篇一个向量，先求「找得到」，不求「找到具体第几段」。
 */
export function clipText(text, maxChars = 6000) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars);
}