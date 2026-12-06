/**
 * 预取：拿「用户这一轮说的话」在本地撞一遍**全量**触发词表，把最像的几篇
 * 贴到本轮消息末尾。
 *
 * ── 为什么要这么绕 ──
 *
 * 索引表放上下文里有两个死结：装不下（文档一多就得截断），
 * 以及**精确命中靠的是字面撞词**，而撞词这件事人眼做得慢、漏得快。
 * 所以让索引回到磁盘：每轮用这句原话在本地撞一遍，几微秒，不花一分钱；
 * 只有命中的那几篇的标题+摘要有 token 成本，而且贴在末尾、不碰前缀缓存。
 *
 * ── 为什么是「撞词」而不是「语义」 ──
 *
 * 这套库的入口是**私房黑话**（`闪没`、`假数字`、`忒修斯之船`）。
 * 黑话是精确的、唯一的，撞词比向量准得多；向量擅长「换个说法」，
 * 那是另一个问题，等撞词这条链路跑通了再叠，别一开始就两件事一起调。
 *
 * ── 打分 ──
 *
 * 纯字面权重 + 稀有度加成，不引 IDF/BM25F —— 那一套是给「全文」用的，
 * 这里只是「这几篇提没提到这个词」。理由：
 *   · 2 字词的信息量本来就低，所以权重 2；
 *   · 但**只被一篇用过**的词几乎就是那篇的专名（`闪没`），加 2 变成 4，一定会触发；
 *   · 门槛默认 4：单个 2 字泛词撞不动，但「专名」或「两个词同时命中」能过。
 */

import { isGenericTrigger, normKey } from './model.js';
import { searchDocs, tokenize } from './recall.js';
import { expandTokens, SYNONYM_GROUPS } from './synonyms.js';
import { zoneOf } from './zones.js';
import { shapeEpisode } from './fuzz.js';
import { namesOf } from './contract.js';

/** 中文判据：用来决定要不要走词边界。 */
const CJK = /[\u4e00-\u9fa5]/;

/** 用户一句话通常几十字；截断只是防粘贴整篇文档进来。 */
const QUERY_LIMIT = 2000;

/**
 * 归一：和白质路由**同一把尺子**（见 model.js 的 normKey）。
 *
 * 这里以前自己写了一套「压成一个空格」，和 buildRoutes 的「全删空格」不一致 ——
 * 带空格的触发词（`QQ 通道`、`Web Server`）就此永远配不上。
 * 两边各写一套归一，是这类 bug 的常见开头：单独看都对，合起来才错。
 */
export function normQuery(text) {
  return normKey(text).slice(0, QUERY_LIMIT);
}

/**
 * 词在句子里出现过没有。
 * 中文直接 `includes`；英文（含中英混合）要词边界，
 * 否则 `ui` 会撞进 `build`、`doc` 会撞进 `docker`。
 */
export function hitsText(query, word) {
  if (word === '') return false;
  if (CJK.test(word)) return query.includes(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(query);
}

/** 词的权重：长度定基础分，稀有度（只挂在一篇上）再加 2。 */
export function weightOf(word, docCount) {
  const n = [...word].length;
  const base = n >= 4 ? 4 : n === 3 ? 3 : 2;
  return base + (docCount === 1 ? 2 : 0);
}

/**
 * 撞一遍，返回最像的几篇。
 *
 * @param {object} input
 * @param {object} input.routes    白质路由表（readRoutes() 的返回值）
 * @param {object[]} input.docs    listCortex() 的结果（要 rel/title/description）
 * @param {string} input.text      用户这一轮说的话（可能拼了上一轮回复）
 * @param {number} [input.limit]   最多返回几篇
 * @param {number} [input.minScore] 分数门槛，低于它当作没命中
 * @returns {{query:string, hits:object[], fired:string[]}}
 */
export function matchRoutes({ routes, docs, text, limit = 3, minScore = 4 }) {
  const query = normQuery(text);
  if (query === '') return { query: '', hits: [], fired: [] };

  const table = routes?.routes ?? {};
  const entries = Object.entries(table);
  if (entries.length === 0) return { query, hits: [], fired: [] };

  // 每个词挂在几篇上（稀有度）。
  //
  // ★ 2026-11-26：以前是从 `routes` 里收集 rel（一对一对象，永远只有 1 个），
  // 于是每个 2 字词都被当成「只被一篇用过」的专名，白拿 +2；
  // 普通聊天随口撞两个常用词就够门槛了。
  // 现在读 `buildRoutes` 如实记下的持有篇数（`entry.holders`）。
  /** @type {Map<string, {rels: Set<string>, holders: number}>} */
  const holders = new Map();
  for (const [key, entry] of entries) {
    const word = String(key).toLowerCase().trim();
    if (word === '') continue;
    const cur = holders.get(word) ?? { rels: new Set(), holders: 1 };
    cur.rels.add(String(entry?.rel ?? ''));
    // 磁盘上老的 triggers.json 没有这个字段（1 对 1），退回 1 是安全的：
    // 最坏只是一次「按专名算」，和修之前的行为一样，不会把正常命中打下去。
    cur.holders = Math.max(1, Number(entry?.holders) || 1);
    holders.set(word, cur);
  }

  /** @type {Map<string, {rel:string, score:number, words:string[]}>} */
  const byDoc = new Map();
  const fired = [];

  for (const [word, info] of holders) {
    if (word.length < 2) continue;
    // 泛词（`插件`/`记忆`/`设计`）指不到任何具体方向，撞上也不给分。
    if (isGenericTrigger(word)) continue;
    if (!hitsText(query, word)) continue;
    const w = weightOf(word, info.holders);
    fired.push(`${word}+${w}`);
    for (const rel of info.rels) {
      if (rel === '') continue;
      const cur = byDoc.get(rel) ?? { rel, score: 0, words: [] };
      cur.score += w;
      cur.words.push(word);
      byDoc.set(rel, cur);
    }
  }

  const docMap = new Map();
  for (const d of docs ?? []) {
    if (d?.rel) docMap.set(d.rel, d);
  }

  const hits = [...byDoc.values()]
    .filter((h) => h.score >= minScore)
    .sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel))
    .slice(0, Math.max(1, limit))
    .map((h) => {
      const doc = docMap.get(h.rel) ?? {};
      return {
        rel: h.rel,
        title: String(doc.title ?? h.rel),
        description: String(doc.description ?? ''),
        bucket: String(doc.bucket ?? ''),
        score: Math.round(h.score * 10) / 10,
        words: h.words,
      };
    });

  return { query, hits, fired };
}

/**
 * 预取主入口：先撞触发词，撞不到再退回 BM25F 全文。
 *
 * 为什么要有第二段：
 *   触发词是**精确黑话**，撞上就是那篇，但换个说法就全瞎 ——
 *   `QQ 管线` 撞不到 `qq通道`。只靠撞词，假阴性会很难看。
 *   BM25F 兜这一层：它不需要黑话，正文里有字就能捞。
 *   反过来，只要触发词撞到了就直接用 —— 精确命中的排序比 BM25 准，
 *   别再拿全文结果去冲淡它。
 *
 * @returns {{query:string, hits:object[], fired:string[], via:string}}
 */
/**
 * L3 通道：从余温里找「意思撞上了」的一条。
 *
 * 为什么余温需要这条：它**不注入**，如果不进预取，一句余温就永远只能靠
 * 「我主动去搜」才能被想起来 —— 而我根本不知道该搜什么。
 *
 * ── 2026-11-28 第 6 批：重写打分 ──
 *
 * 旧实现拿 2 字滑窗 token 直接数「命中了几个」，凑够 2 个就触发。两个真 bug：
 *
 *   ① **重叠双计**：一个孤立的 3 字短语（`主人说` / `直维护` / `调整完`）
 *      会被拆成两个相邻 bigram，两个都命中，于是 n=2 —— 一句闲聊就弹出旧誓言。
 *   ② **没有同义词**：说「失眠睡不着」反而 0 命中，因为 tags 里写的是「失眠」，
 *      而旧代码只看原词。
 *
 * 现在：
 *   · 先把**人名与对话虚词**从查询里剥掉（按设置里的 selfName/userName 动态，
 *     开源换名字也生效），它们不承载话题；
 *   · 命中按**查询串上的非重叠区间**聚成「块」：相邻窗口并成一块，
 *     一块最多算一个概念；短块 1 分，四字以上的长块算 2 分（「糖醋排骨」「海也只是水」）；
 *   · 同义词扩展命中每个记 0.6（弱证据，单独不足以触发）；
 *   · 总分 ≥ 2 才算「意思撞上了」。
 */
const DIALOGUE_STOP = new Set([
  // 人称与转述 —— 由设置里的名字动态补，这里放默认的常见写法
  '主人', '本鱼', '他说', '我说', '你说', '她说', '问他', '问我',
  // 聊天里的高频虚词（模型/用户天天说，但不指向任何具体记忆）
  '觉得', '感觉', '想法', '调整', '今天', '晚上', '时候', '现在',
  '就是', '还是', '可以', '什么', '怎么', '这样', '那样', '一直', '真的',
  '然后', '所以', '因为', '但是', '不过', '而且', '已经', '有点', '好像',
]);

/** 把设置里的人名从查询里剥掉：名字是称呼，不是话题。 */
function stripNames(text, settings) {
  let q = normQuery(text);
  const { self, user } = namesOf(settings ?? {});
  for (const name of [self, user]) {
    const n = String(name ?? '').trim().toLowerCase();
    // 单字（默认的「我 / 你」）不动 —— 它们是虚字，tokenize 本来就会挡；
    // 硬删会把「我们」「你好」这些词切坏。
    if (n.length >= 2) q = q.split(n).join('');
  }
  return q;
}

/** 一个词在查询串里的所有出现区间。 */
function intervalsOf(q, word) {
  const out = [];
  if (word === '') return out;
  let from = 0;
  for (;;) {
    const i = q.indexOf(word, from);
    if (i < 0) break;
    out.push([i, i + word.length]);
    from = i + 1;
  }
  return out;
}

/** 两个区间有没有**真正重叠**（紧挨着不算 —— 相邻窗口本来就是不同的词）。 */
function overlaps(a, b) {
  return a[0] < b[1] && b[0] < a[1];
}

/** 词在 hay 里出现过没有（英文走词边界；中文直接 includes）。 */
function inHay(hay, word) {
  if (word === '') return false;
  if (CJK.test(word)) return hay.includes(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(hay);
}

function matchEpisodes(episodes, text, { limit = 1, settings } = {}) {
  const q = stripNames(text, settings);
  if (q === '' || !Array.isArray(episodes) || episodes.length === 0) return { query: q, hits: [] };

  const tokens = tokenize(q).filter((t) => t.length >= 2 && !isGenericTrigger(t) && !DIALOGUE_STOP.has(t));
  if (tokens.length === 0) return { query: q, hits: [] };
  // 同义词只在原词之外补，且不重复计分。
  const extra = expandTokens(tokens, q).tokens.filter(
    (t) => t.length >= 2 && !tokens.includes(t) && !isGenericTrigger(t) && !DIALOGUE_STOP.has(t),
  );
  // 被剥掉的虚词在查询串上占的位置：它们把查询**切开**，
  // 所以「调整完给我看看」不会因为「调整完给」四字连在一起就被当成一个专名。
  const blocked = [];
  for (const t of DIALOGUE_STOP) for (const iv of intervalsOf(q, t)) blocked.push(iv);

  const scored = [];
  for (const ep of episodes) {
    if (!ep?.id) continue;
    // ── 只有余温走这条通道（2026-11-26）──
    //
    // 「当下」的便签本来就每轮注入，再让预取捞一遍等于同一句话说两遍；
    // 而废区（日记 / 近况的老条目）和已收工（open === false）的钩子
    // 根本不该被想起 —— 它们已经不是「记忆」，是账本里的旧行。
    if (zoneOf(ep) !== 'moment') continue;
    if (ep.open === false) continue;
    // 命中判定要覆盖三个会变的字段：原话 / 中期画面 / 远期余韵。
    // 老数据没有 mid/echo，还有 gist 兜底。
    const hay = `${ep.hook ?? ''} ${ep.mid ?? ''} ${ep.echo ?? ''} ${ep.gist ?? ''} ${(ep.tags ?? []).join(' ')}`
      .toLowerCase();

    // 原词命中：取区间、挡掉落进虚词里的、再按**真正重叠**并成块。
    // 相邻但独立的 token（`失眠` + `睡不着`）是两个概念，不能并成一个。
    const rawIv = [];
    for (const t of tokens) {
      if (!inHay(hay, t)) continue;
      for (const iv of intervalsOf(q, t)) {
        if (blocked.some((b) => overlaps(iv, b))) continue;
        rawIv.push(iv);
      }
    }
    rawIv.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const blocks = [];
    for (const iv of rawIv) {
      const last = blocks[blocks.length - 1];
      if (last && overlaps(last, iv)) {
        last[0] = Math.min(last[0], iv[0]);
        last[1] = Math.max(last[1], iv[1]);
      } else {
        blocks.push([iv[0], iv[1]]);
      }
    }
    let score = 0;
    for (const b of blocks) score += b[1] - b[0] >= 4 ? 2 : 1;

    // 「同义词说了两遍」本身就是强调：一句「失眠睡不着」，只要库里命中其中
    // 任一个词，就算这个人把话题说了两遍 → 补 1 分（凑够话题门槛）。
    // 这不是放宽门槛，是把「同一概念的重复」与「两个不相干的碎片」分开。
    for (const group of SYNONYM_GROUPS) {
      const said = group.filter((w) => w.length >= 2 && q.includes(w) && !DIALOGUE_STOP.has(w));
      if (said.length < 2) continue;
      if (said.some((w) => inHay(hay, w))) {
        score += 1;
        break;
      }
    }

    // 同义词：换了说法也算撞上，但只是 0.6 的弱证据。
    const words = [];
    for (const t of extra) {
      if (!inHay(hay, t)) continue;
      score += 0.6;
      words.push(t);
    }
    if (score >= 2) scored.push({ ep, score, words });
  }
  scored.sort((a, b) => b.score - a.score);
  return {
    query: q,
    hits: scored.slice(0, limit).map(({ ep, words }) => ({
      id: ep.id,
      // 这里就要糊：预取是「贴到眼前的那一句」，给原文等于把细节又漏回去了。
      hook: shapeEpisode(ep, { settings }).text,
      day: String(ep.day ?? ''),
      words,
    })),
  };
}

export function prefetchHits({ routes, docs, text, limit = 3, minScore = 4, settings, episodes }) {
  const exact = matchRoutes({ routes, docs, text, limit, minScore });
  // L3 那条路和 L4 并行跑 —— 不预先判断「该去哪边找」，两边都看。
  const eps = matchEpisodes(episodes, text, { limit: 1, settings });
  if (exact.hits.length > 0) return { ...exact, episodeHits: eps.hits, via: 'trigger' };

  // 兜底也得有门槛：只说了「插件」「记忆」这种泛词时不该拉全文 ——
  // 全文检索永远能捞到点什么，那是它的优点，也是它当预取时的噪音来源。
  // 至少要两个有信息量的词，才认为这句话值得去全文里找。
  const q = normQuery(text);
  if (q === '' || !Array.isArray(docs) || docs.length === 0) {
    return { ...exact, episodeHits: eps.hits, via: 'none' };
  }
  // ⚠ 门槛数的是**原词**，不是扩展词：`插件` 会扩出「扩展 / 组件」，
  // 拿扩展后的数去凑「至少两个词」，一句「插件」就又能拉全文了（2026-11-26 修）。
  const rawMeaningful = tokenize(q).filter((t) => t.length >= 2 && !isGenericTrigger(t));
  if (rawMeaningful.length < 2) return { ...exact, episodeHits: eps.hits, via: 'none' };
  // 复核用的才是「原词 + 同义词」：前面既然按扩展词打分，后面就不能只认原词。
  const meaningful = new Set(
    expandTokens(rawMeaningful, q).tokens.filter((t) => t.length >= 2 && !isGenericTrigger(t)),
  );
  try {
    const hits = searchDocs(docs, q, { limit, settings })
      .filter((d) => d.tier === 'high' || d.tier === 'medium')
      // ── 命中词复核（2026-11-09）──
      //
      // 分档线是**绝对分**，而分数会被长文档堆起来：一篇两万字的档案，
      // 只要「今天」这种词在正文里出现很多次，就够 medium 了。
      // 实测「今天天气怎么样」把一篇 L3 档案顶成了预取结果 —— 它一个正经话题词都没撞上。
      //
      // 所以再加一道：**至少撞上一个不泛的查询词**，才准贴出来。
      // 泛词表已经在 model.js 里了，这里只负责问一句「这次撞上的是不是全是水词」。
      //
      // ★ 2026-11-26：复核范围从**只有正文**扩到 `title + description + triggers + body`，
      // 并且用**同义词扩展后**的词表。以前只看正文的后果有两个：
      //   ① 一篇正文里没重复写、但标题/触发词正是这个词的档案被误杀；
      //   ② 查询靠同义词扩出来的命中（「界面 ≈ 面板」）在复核这一步又被打回原形 ——
      //      前面扩了，后面不认，白扩。
      // 拿不到任何文本时仍然放行（宁可多贴一条，也别在复核这步误杀）。
      .filter((d) => {
        const doc = docs.find((x) => x.rel === d.rel) ?? {};
        const hay = [
          String(doc.title ?? ''),
          String(doc.description ?? ''),
          (Array.isArray(doc.triggers) ? doc.triggers : []).join(' '),
          String(doc.body ?? doc.excerpt ?? ''),
        ]
          .join(' ')
          .toLowerCase();
        if (hay.trim() === '') return true;
        return [...meaningful].some((t) => hitsText(hay, t));
      })
      .slice(0, limit)
      .map((d) => {
        const doc = docs.find((x) => x.rel === d.rel) ?? {};
        return {
          rel: d.rel,
          title: String(doc.title ?? d.rel),
          description: String(doc.description ?? ''),
          bucket: String(doc.bucket ?? ''),
          score: Math.round((Number(d.score) || 0) * 10) / 10,
          words: [],
        };
      });
    return { query: q, hits, episodeHits: eps.hits, fired: [], via: hits.length ? 'fulltext' : 'none' };
  } catch {
    return { ...exact, episodeHits: eps.hits, via: 'none' };
  }
}

/**
 * 渲染成贴在本轮末尾的那一小段。
 *
 * 三条纪律：
 *   ① 明说是**本地匹配**，不是模型推断 —— 不然我会把它当成事实；
 *   ② 只给标题+一句摘要+路径，**不给正文** —— 全文由 forever_read 二次取；
 *   ③ 说清楚「没用就无视」，避免为了用上它而硬扯。
 */
export function renderPrefetch(hits, via = 'trigger', episodeHits = []) {
  const list = Array.isArray(hits) ? hits : [];
  const eps = Array.isArray(episodeHits) ? episodeHits : [];
  if (list.length === 0 && eps.length === 0) return '';
  const how = via === 'fulltext' ? '本地全文检索' : '本地关键词命中';
  const lines = [`【本轮记忆预取】以下几篇可能和刚刚的话相关（${how}，非模型推断）：`];
  for (const h of list) {
    const desc = String(h.description ?? '').replace(/\s+/g, ' ').trim();
    const short = [...desc].length > 60 ? `${[...desc].slice(0, 60).join('')}…` : desc;
    const why = (h.words ?? []).slice(0, 3).join(' / ');
    // 标题往往已经包含在路径里，别为了「好看」重复一遍 —— 路径才是能直接 forever_read 的东西。
    const label = h.rel.includes(String(h.title)) ? h.rel : `${h.title}（${h.rel}）`;
    lines.push(`- ${label}${short ? `：${short}` : ''}${why ? `〔撞到：${why}〕` : ''}`);
  }
  // L3 段：关于人的事。它不注入，所以这一行就是它被想起来的口子。
  // 不给精确日期：`hook` 已经过 shapeEpisode，自带「（半个月前）」这类模糊时间；
  // 再拼一个 `2026-11-26` 会和它自相矛盾（2026-11-28 第 6 批）。
  for (const e of eps) {
    lines.push(`- 忽然闪过：${e.hook}`);
  }
  lines.push('需要细节就 forever_read 读全文；跟这轮无关就忽略，不用勉强用上。');
  return lines.join('\n');
}