/**
 * 皮层检索：把「白质」从关键词表升级成**全文检索**。
 *
 * 起因：上一版 L4 的检索只拼 `title + description + triggers + tags + rel` 做子串匹配，
 * 正文**从不参与**。实测「标签栏」（只在某篇正文出现 2 次）搜不到 ——
 * 那意味着正文里的事实（报错根因、命令参数、踩坑结论）等于没有索引。
 *
 * ── 2026-11-01：从「字段加权」升到 BM25F ──
 *
 * 旧版只有三样：字段权重、整串命中加成、命中 token 计一次。
 * 缺的三样正好是 BM25 的三根柱子：
 *   ① IDF —— 满库都有的词（「记忆」「插件」）和新词同权，常见词把专有词淹掉；
 *   ② 词频 —— 出现一次和出现二十次同分；
 *   ③ 长度归一 —— 长档案天然占便宜，因为它碰得到的词更多。
 * 现在按 BM25F 算：每个字段贡献 w_f × idf × tf饱和 × 长度归一，整串命中是额外的固定加成。
 *
 * 同义词走**查询扩展**（synonyms.js），不改文档侧：扩错了只是多捞几条，IDF 会把常见词压下去。
 *
 * ── 2026-11-02：扩展词降权 0.45 ──
 *
 * 起因是黄金测试集的 B4：「界面能不能自己拼，把聊天区改小一半」。
 * 目标档案（外壳改造）只排第 4，前三名是「工作台 / 面板与心跳 / 会话头像」——
 * 一个「界面≈面板 / 页面 / 窗口 / ui」把三个标题里本来就有「面板」「会话」的邻居全抬了上来。
 * 扩展本来是为了救「换个说法就零命中」，结果顺带变成了「给泛词邻居送分」。
 *
 * 修法：扩展出来的 token 打分时乘 `EXPAND_WEIGHT`（0.45），原词不打折。
 * 为什么不用「两段式（原词命中 ≥2 篇就跳过扩展）」：那个开关信号和
 * 「这条查询该不该扩展」不是同一件事 —— 被两篇泛词噪声过线的查询会被判成「够了别扩」。
 * 0.45 是连续旋钮，最坏只是扩展变弱，不会一刀切。
 * 实测（30 题、29 篇语料）：换说法 Recall@3 80% → 90%，其余三类零回归。
 *
 * **扩展不是可删项**：「去吃饭了 → 吃宵夜」这种真实收益就来自扩展，
 * eval/fixtures.mjs 里有 canary 守着，别让将来有人把它整个删掉。
 *
 * 参照 mnemon（dsh-mnemon 0.5.34）的打分起点，但它没有 IDF/词频/长度归一 ——
 * 这三样是这一版补上的。仍然不做倒排索引：90 篇全量线性扫几毫秒，
 * 不值得为索引付出「索引与正文不一致」的代价（triggers.json 正是这么烂掉的）。
 */
import { expandTokens } from './synonyms.js';


/** 权重表。改这里等于改检索行为，别随手动。 */
export const WEIGHTS = {
  /** 整串命中（query 原样出现在字段里）：固定的加成，不乘 IDF。
   *  理由：精确原句出现是很强的信号，哪怕它是个常见词 —— 常见词进标题，
   *  至少说明这篇是「以它为主题」的。 */
  exact: { title: 12, description: 7, triggers: 10, tags: 5, body: 4, rel: 6 },
  /** BM25F 的字段权重（w_f）。同一 token 在不同字段里值多少。 */
  token: { title: 4, description: 2, triggers: 4, tags: 1, body: 1, rel: 2 },
};

/**
 * BM25 的两个常数。
 *   k1 —— 词频饱和速度。1.2 时，出现 2 次约等于出现 1 次的 1.5 倍，20 次也只到 2 倍左右。
 *   b  —— 长度归一的强度。0.75 是标准默认：长文档按长度打折，短文档不吃亏。
 */
export const BM25 = { k1: 1.2, b: 0.75 };

/** 参与打分的字段（顺序稳定，方便 prepare 与调试）。 */
export const FIELDS = ['title', 'description', 'triggers', 'tags', 'rel', 'body'];

/**
 * 同义词扩展出来的 token 打几折。
 *
 * 不是 0（扩展还是要有用，否则「吃饭→宵夜」这类换说法直接归零），
 * 也不是 1（否则一个「界面≈面板」就能把三个泛词邻居顶到真答案前面）。
 * 0.45 的来历：B4 目标分 17.99、被扩展抬起来的邻居 19.05 / 18.97 / 26.64 ——
 * 打折后邻居掉到真答案下方，而扩展单独撑起来的真答案仍然过得了 4 分线。
 */
export const EXPAND_WEIGHT = 0.45;

const LOW_VALUE = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'is', 'it', 'and', 'or', 'for',
  '的', '了', '和', '是', '在', '有', '与', '及', '等', '我', '你', '他',
]);

/**
 * 2 字窗口里的**纯语法助词 / 叹词**——含它整窗丢。
 *
 * ── 2026-11-26 大瘦身 ──
 *
 * 以前这里有 40 多个字：能 / 会 / 要 / 过 / 地 / 得 / 后 / 明 / 一 / 个 / 不 / 没 …
 * 判据是「虚词」，但中文里这些字**同时是实词的组成部分**：
 *   性能、技能、会话、本地、地址、难过、重要、摘要、记得、后端、说明、睡不着、打不开
 * —— 十三个常用词分词后**全部为空**，也就是说搜它们是零命中，
 * 而库里确实有讲这些的档案（「重要」在每篇里都有）。
 *
 * 「虚词不该当检索信号」这条判据没错，错的是**按字判**：
 * 虚词要按**词**挡（见 STOP_BIGRAMS），实词里的虚字不能连坐。
 * 所以这里只留真正不承载意思的助词与叹词。
 */
const WEAK_CHARS = new Set(['的', '了', '着', '吗', '呢', '吧', '啊', '呀', '哦', '嘛', '呗', '啦']);

/**
 * 双字停用词：整窗等于这些时丢掉。
 *
 * 这是「虚词按词挡」的那一半 —— 一个 / 什么 / 怎么 / 多少 …
 * 它们本身没有检索价值，但**拆成字去挡会误伤实词**（「一」在「唯一性」、「么」在「多么」）。
 *
 * 顺带把 2026-11-02 / 11-09 两次踩坑的教训收在这里：
 *   · 「写一」这类假窗口 —— 由「一个」挡住；
 *   · 「今天 / 明天」切出来的「天天」 —— 时间词本来就不该当检索信号
 *     （时间由 `at` 表达，不由词频表达），整族一起挡。
 */
const STOP_BIGRAMS = new Set([
  '一个', '一下', '一切', '一起', '一样', '一直', '一点', '一些', '一边', '一定',
  '什么', '怎么', '怎样', '如何', '为什么',
  '多少', '几个', '哪个', '哪些', '这些', '那些', '这样', '那样', '这那',
  '这个', '那个', '这里', '那里', '这边', '那边',
  '没有', '可以', '能够', '应该', '需要', '必须', '已经', '曾经', '正在',
  '因为', '所以', '如果', '但是', '而且', '然后', '就是', '还是', '或者',
  '不是', '不会', '不能', '不要', '不用', '不过', '不如', '不管',
  '我们', '你们', '他们', '她们', '它们', '自己', '别人', '大家',
  '时候', '现在', '刚才', '以后', '以前', '之后', '之前',
  // 2026-11-09 的坑：时间词只会在滑窗里切出「天天」这种假词。
  '今天', '昨天', '明天', '后天', '天天',
]);

/**
 * 否定中缀：`A不B` / `A没B` 这种三字结构要**整词**留着。
 *
 * 「睡不着 / 打不开 / 连不上 / 找不到」这四个词靠 2 字滑窗切出来的是
 * 「睡不 / 不着」「打不 / 不开」—— 既不是词，又因为当过假词的人少而拿到高 idf
 * （这是这张表里记过两次的老毛病）。整词留一个，比留两段假词好。
 */
const NEG_MIDS = new Set(['不', '没']);

/** 短英文 token（≤3 个字母）：全文匹配要查词边界，否则 `ui` 会撞上 `build`。 */
const SHORT_LATIN = /^[a-z]{1,3}$/;

/**
 * 永远不能当**词首**的字。
 *
 * `么` 只在「什么 / 怎么 / 多么 / 那么 / 这么」里当尾巴 ——
 * 它开头的窗口（「么用」「么样」）百分之百是跨词边界的假词。
 * `们` 同理（“们都”“们已”）。
 */
const NO_START = new Set(['么', '们']);

/** 「X一 + 个」里的那一截：`写一` `看一` `说一` 都是「一个」被切开的前半段。 */
const MEASURE_AFTER_ONE = new Set(['个', '次', '条', '种', '件', '把', '些', '下']);


/**
 * 拆 token。中文按 2 字滑窗（不引分词库：零依赖是硬约束），
 * 英文/路径按 `[\w.-]+` 切。
 *
 * 为什么中文要滑窗而不是整串：用户搜「白质路由」时，档案里可能写的是
 * 「白质层的路由」—— 整串 `includes` 命不中，2 字滑窗能命中「白质」「路由」。
 *
 * 为什么会跨词：滑窗是机械的，「mnemon 的存储」会切出「的存」这种不存在的东西。
 * 这种 token 在 `includes` 里极难命中（等于白跑一趟打分），但更坏的是它会让
 * **只命中噪声词**的档案挤进结果。所以含虚词的窗口直接丢。
 */
export function tokenize(q) {
  const s = String(q ?? '').trim().toLowerCase();
  if (s === '') return [];
  const out = new Set();

  // 英文 / 数字 / 路径片段
  for (const m of s.match(/[a-z0-9_][a-z0-9_.\/-]*/g) ?? []) {
    if (m.length >= 2 && !LOW_VALUE.has(m)) out.add(m);
  }

  // 中文：连续汉字段，2 字滑窗（1 字太泛，3 字太长容易漏）
  for (const run of s.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (run.length === 1) {
      if (!WEAK_CHARS.has(run) && !STOP_BIGRAMS.has(run)) out.add(run);
      continue;
    }
    /** 被三字否定词占掉的窗口起点（`睡不着` 占了 0 与 1）。 */
    const skip = new Set();
    for (let i = 0; i + 3 <= run.length; i += 1) {
      if (!NEG_MIDS.has(run[i + 1])) continue;
      const tri = run.slice(i, i + 3);
      // 三字里的**首字**得是能承载意思的字；尾字允许是「着 / 了」
      // （睡不着 / 吃不了 / 受不了 —— 这个「着 / 了」是完成体，不是助词噪声）。
      if (WEAK_CHARS.has(run[i])) continue;
      out.add(tri);
      skip.add(i);
      skip.add(i + 1);
    }
    for (let i = 0; i + 2 <= run.length; i++) {
      if (skip.has(i)) continue;
      const w = run.slice(i, i + 2);
      if (WEAK_CHARS.has(w[0]) || WEAK_CHARS.has(w[1])) continue;
      // 剩下的「不 / 没」窗口：除了上面整词收过的，一律是跨词边界的假词（「不喜」「没能」）。
      if (NEG_MIDS.has(w[0]) || NEG_MIDS.has(w[1])) continue;
      if (NO_START.has(w[0])) continue;
      // 「写一 + 个」：这一截是「一个」被切开的前半段，曾经让一句和库毫无关系的
      // 查询漏进一篇档案（D2，2026-11-02 那次）。量词跟着一起来的，一起挡。
      if (w[1] === '一' && MEASURE_AFTER_ONE.has(run[i + 2] ?? '')) continue;
      if (STOP_BIGRAMS.has(w)) continue;
      out.add(w);
    }
  }

  return [...out];
}

/** 一次准备：把六个字段都转小写、量好长度，算一遍 hay（给 df 用）。 */
export function prepareDoc(doc) {
  const fields = {
    title: String(doc.title ?? '').toLowerCase(),
    description: String(doc.description ?? '').toLowerCase(),
    triggers: (doc.triggers ?? []).join(' ').toLowerCase(),
    tags: (doc.tags ?? []).join(' ').toLowerCase(),
    rel: String(doc.rel ?? '').toLowerCase(),
    body: String(doc.body ?? '').toLowerCase(),
  };
  const lens = {};
  for (const f of FIELDS) lens[f] = fields[f].length;
  return { doc, fields, lens, hay: FIELDS.map((f) => fields[f]).join(' ') };
}

/** 一个 token 在文本里出现了几次。空 token 返回 0，别让 indexOf('') 死循环。 */
export function countOccurrences(text, term) {
  if (text === '' || term === '') return 0;
  let n = 0;
  let at = 0;
  while ((at = text.indexOf(term, at)) !== -1) {
    n += 1;
    at += term.length;
  }
  return n;
}

/**
 * 一个 token 在文本里出现几次（**带词边界**）。
 *
 * 只对 ≤3 个字母的短英文 token 生效：`ui` 用裸 `includes` 会撞上 `build`、
 * `doc` 会撞上 `docker`、`fix` 会撞上 `prefix` —— 而这些英文词在正文里到处都是，
 * 一个「界面」扩出来的 `ui` 足以把三篇讲构建的档案顶进结果。
 *
 * 为什么不做成全局词边界：中文没有空格，`indexOf` 命中的位置前后本来就可能是汉字，
 * 加边界会把「白质路由」里命中「路由」这种情况一起判掉。
 */
export function countTerm(text, term) {
  if (text === '' || term === '') return 0;
  if (!SHORT_LATIN.test(term)) return countOccurrences(text, term);
  const isWordChar = (ch) => /[a-z0-9_]/.test(ch);
  let n = 0;
  let at = 0;
  while ((at = text.indexOf(term, at)) !== -1) {
    const before = at > 0 ? text[at - 1] : '';
    const after = text[at + term.length] ?? '';
    if (!isWordChar(before) && !isWordChar(after)) n += 1;
    at += term.length;
  }
  return n;
}

/**
 * 语料统计：文档数、每个字段的平均长度、每个 token 的 df（出现在几篇里）。
 *
 * df 按「任意字段里出现就算」算 —— 和 BM25 对整篇文档的定义一致。
 * 平均长度**含全部文档**（哪怕这次按桶过滤），这样同一个查询的 IDF 才稳定。
 */
export function buildStats(prepared, tokens) {
  const N = prepared.length;
  const avg = {};
  for (const f of FIELDS) {
    const total = prepared.reduce((n, p) => n + p.lens[f], 0);
    avg[f] = Math.max(1, total / Math.max(1, N));
  }
  const df = new Map();
  for (const t of tokens) {
    let n = 0;
    for (const p of prepared) if (countTerm(p.hay, t) > 0) n += 1;
    df.set(t, n);
  }
  return { N, avg, df };
}

/** IDF：越常见越小。df=0 时返回 0（没人有的词，不贡献分）。 */
export function idfOf(N, df) {
  if (!df || df <= 0 || !N || N <= 0) return 0;
  return Math.log(1 + (N - df + 0.5) / (df + 0.5));
}

/**
 * 给一篇（已 prepare 的）档案打分。
 *
 * 公式：score = Σ整串命中加成 + Σ_token Σ_field w_f × idf(t) × BM25_tf(t, f)
 *   BM25_tf = tf × (k1+1) / (tf + k1 × (1 - b + b × len_f / avg_f))
 *
 * @param {object} p prepareDoc 的结果
 * @param {string} query 原始查询串
 * @param {string[]} tokens 已扩展的 tokens
 * @param {{N:number,avg:object,df:Map}} stats
 * @param {{expanded?:Set<string>}} [opts] expanded = 哪些 token 是**扩展出来的**（打 EXPAND_WEIGHT 折）
 */
export function scorePrepared(p, query, tokens, stats, opts = {}) {
  const q = String(query ?? '').trim().toLowerCase();
  const N = stats?.N || 1;
  const expanded = opts.expanded instanceof Set ? opts.expanded : null;
  let score = 0;
  const where = new Set();

  // 整串命中：固定加成，不乘 IDF（理由见 WEIGHTS 的注释）
  if (q !== '') {
    for (const [f, w] of Object.entries(WEIGHTS.exact)) {
      // 短英文同样要词边界：「ui」整串命中不该靠 `build` 里的 ui 拿 12 分。
      if (p.fields[f] && countTerm(p.fields[f], q) > 0) {
        score += w;
        where.add(f);
      }
    }
  }

  let tokenMatches = 0;
  for (const t of tokens) {
    // 扩展词打折：乘在 idf 上 == 乘这一 token 的全部字段贡献（同一 token 的各字段项是线性的）
    const mul = expanded && expanded.has(t) ? EXPAND_WEIGHT : 1;
    const idf = idfOf(N, stats?.df?.get(t) ?? 0) * mul;
    if (idf <= 0) continue;
    let hit = false;
    for (const [f, w] of Object.entries(WEIGHTS.token)) {
      const text = p.fields[f];
      if (!text) continue;
      const tf = countTerm(text, t);
      if (tf === 0) continue;
      const avg = Math.max(1, stats?.avg?.[f] || 1);
      const norm = 1 - BM25.b + BM25.b * (p.lens[f] / avg);
      const sat = (tf * (BM25.k1 + 1)) / (tf + BM25.k1 * norm);
      score += w * idf * sat;
      hit = true;
      where.add(f);
    }
    if (hit) tokenMatches += 1;
  }

  return { score, tokenMatches, where: [...where] };
}

/**
 * 单篇打分（给外部/测试用）。没有传 stats 时按「只有这一篇」的语料算 ——
 * 那种情况下 IDF 会偏小，所以**检索路径永远应该传 stats**。
 */
export function scoreDoc(doc, query, tokens, stats) {
  const p = prepareDoc(doc);
  return scorePrepared(p, query, tokens, stats ?? buildStats([p], tokens));
}


/**
 * 检索结果分档。
 *
 * ── 为什么要分档 ──
 *
 * 只排序不分档的话，一个「正文里偶然出现一次查询词」的档案照样会进结果列表 ——
 * 它排最后，但模型看不出「最后」是什么意思，于是照样可能去 forever_read 读全文。
 * 分档把「这份结果有多可信」变成结果自带的属性，模型不用自己猜。
 *
 * ── 阈值为什么是绝对分 ──
 *
 * mnemon 用的是 0.25 / 0.6 的归一化分，我们这边是整数累加：
 * 光「正文每 token 命中一次」就 1 分，同一个词在标题和正文各出现一次能到 5 分。
 * 所以默认阈值（3 / 8）也是绝对值，跟着 `WEIGHTS` 一起调，别拿比例套。
 */
export const TIERS = ['low', 'medium', 'unknown', 'high'];

export function tierOf(score, settings) {
  const low = Number(settings?.searchScoreLow) || 0;
  const mid = Number(settings?.searchScoreMid) || low;
  if (score <= 0) return 'unknown';
  if (score < low) return 'low';
  if (score < mid) return 'medium';
  return 'high';
}

/** 门槛：分档前先按绝对分砍掉噪声。`low` 与 `unknown` 不进结果。 */
const KEEP_TIERS = new Set(['medium', 'high']);

/**
 * 被取代的档案在排序里打几折。
 *
 * 不是删、不是隐藏 —— 旧的仍然查得到（同一件事的过程本身有价值）。
 * 只是**排到后面**，让「当前口径」先出现。
 */
export const SUPERSEDED_PENALTY = 0.35;

/**
 * 路径归一：反斜杠转正斜杠、连续斜杠压成一个、去掉开头的 `./` 与 `/`、去掉结尾 `/`。
 *
 * 为什么要压连续斜杠：`dsh//x.md` 与 `dsh/x.md` 在磁盘上是同一个文件，
 * 但字符串比较时是两个 —— 不归一的话，被取代的档案查不出来（静默失效，最难查）。
 */
export function normRel(value) {
  const s = String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  // Windows 路径不分大小写：`work/a.md` 与 `WORK/a.md` 是同一篇。
  // 版本链 / 账本的 key 必须一致，否则「恢复后账本仍自作主张」这种怪事会出来。
  // 只折索引 key，不改任何实际路径或文件名。
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/**
 * 建「谁取代了谁」的索引。
 *
 * 每篇档案可以在 frontmatter 里声明 `supersedes: [被它取代的路径…]`。
 * 这是**显式标记**，不是相似度推断 —— 只有写的人确知「这篇取代了那篇」才标。
 * 猜出来的取代关系比没有更危险：它会静默地把正确的档案压下去。
 *
 * 链式也能处理：A←B←C（B 取代 A，C 取代 B）→ A 与 B 都被标为「被取代」，
 * C 不被标。至于「A 的取代者是 B，但 B 自己也被 C 取代」这种，用 `by` 就能追。
 *
 * @param {object[]} docs 全部档案（**必须传全量**，只传子集会漏掉索引）
 * @returns {Map<string, {rel:string,title:string}>} 被取代的 rel → 取代它的那篇
 */
export function buildSupersedeIndex(docs) {
  const index = new Map();
  for (const d of docs ?? []) {
    // key 归一（Windows 折大小写），value.rel 保留实际路径 ——
    // 下游要用它去找文件 / 显示，不能把磁盘上的大小写改掉。
    const rel = String(d.rel ?? '');
    const key = normRel(rel);
    const targets = Array.isArray(d.supersedes) ? d.supersedes : d.supersedes ? [d.supersedes] : [];
    for (const t of targets) {
      const target = normRel(t);
      // 不替代自己（写错时别把档案压到自己的后面）
      if (target === '' || target === key) continue;
      index.set(target, { rel, title: String(d.title ?? rel) });
    }
  }
  return index;
}

/**
 * 把「已归档 / 已不在皮层」的取代者账本并进 supersede 索引（2026-12-05 补）。
 *
 * 背景：`supersedes` 写在**新版**的 frontmatter 里。新版被归档、文件搬出 cortex
 * 之后，重建索引就再也扫不到这条边了 —— 旧档会悄悄变回「当前口径」，拿 100 分。
 * 归档时账本会留下 `旧档 → 取代者`，这里把它补回来。
 *
 * 去留规则：**源档案还在 cortex 就以前者为准**。frontmatter 能重算、能改；
 * 账本只是「源已经搬走」时的历史兜底。源恢复回 cortex 后，账本条目自动让位。
 *
 * @param {Map<string, {rel:string,title:string}>} index buildSupersedeIndex 的结果（原地改）
 * @param {Map<string, {rel:string,title:string,at?:number}>|null|undefined} edges 账本
 * @param {object[]} docs 当前 cortex 全量
 */
export function mergeArchivedSupersedes(index, edges, docs) {
  if (!edges || edges.size === 0) return index;
  const inCortex = new Set((docs ?? []).map((d) => normRel(d.rel)));
  for (const [target, edge] of edges) {
    const key = normRel(target);
    const source = String(edge?.rel ?? '');
    if (key === '' || source.trim() === '') continue;
    if (inCortex.has(normRel(source))) continue;
    if (index.has(key)) continue;
    index.set(key, {
      rel: source,
      title: String(edge.title ?? source),
      archived: true,
    });
  }
  return index;
}

/**
 * 在皮层里检索。
 *
 * 排序：分数高的在前，同分按「更新时间新的在前」——
 * 同一主题写过两版时，新的那版才是当前口径。
 *
 * **被 supersedes 指向的档案**：分数不变（还能过门槛、还能出现），
 * 但排序分打个折，并带上 `supersededBy`，让调用方一眼看出「这是旧版」。
 *
 * 门槛：query 非空时必须**至少命中一个 token**，否则「的」这种字会把全库都捞出来。
 * 整串命中（exact）也算过门槛。过了门槛还要过分档线，见 {@link tierOf}。
 *
 * ── 2026-11-01 加的三样 ──
 *
 * 1. **查询扩展**：tokenize 之后再过 expandTokens，「文档」会带出「档案 / 存档 / 资料」。
 * 2. **BM25F**：IDF + 词频饱和 + 长度归一，见 {@link scorePrepared}。
 * 3. **corpus 参数**：算 IDF 用哪批文档。调用方传「全量」最准；
 *    不传就用 docs 自己（比如 dedup 预检，只有标题/触发词、没有正文）。
 *
 * @param {object[]} docs 要打分的档案（可带正文，也可只有 frontmatter）
 * @param {string} query
 * @param {{ limit?:number, buckets?:string[], settings?:object, supersedeIndex?:Map, corpus?:object[] }} [opts]
 */
export function searchDocs(docs, query, opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8));
  const buckets = Array.isArray(opts.buckets) && opts.buckets.length ? new Set(opts.buckets) : null;
  const q = String(query ?? '').trim();
  const rawTokens = tokenize(q);
  // 把原句一起传进去：三四字的同义词组（海马体 / 档案库 / 睡不着 / 要做的事）
  // 在 2 字滑窗里永远配不上，只能靠「原句里出现过它」来认。
  const { tokens, added } = expandTokens(rawTokens, q);
  // 「哪些 token 是扩展出来的」—— 打分时它们要打 EXPAND_WEIGHT 折。
  // added 里是 `原词≈扩展词` 的字符串，取右半边；原词本身不会出现在这里（expandTokens 会跳过 seen）。
  const expandedSet = new Set(added.map((s) => String(s).slice(String(s).indexOf('≈') + 1)));
  // 没传索引就自己建（传进来的那份可能是子集，调用方更清楚）
  const superseded = opts.supersedeIndex ?? buildSupersedeIndex(docs);

  if (q === '') {
    // 空查询 = 列最近更新的几篇，给「不知道搜什么」时一个入口
    return docs
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, limit)
      .map((d) => ({
        ...pick(d),
        score: 0,
        tokenMatches: 0,
        where: [],
        tier: 'unknown',
        ...(superseded.has(normRel(d.rel)) ? { supersededBy: superseded.get(normRel(d.rel)) } : {}),
      }));
  }

  // 语料统计用全量（IDF 才稳定）；打分只对 docs 里的。
  const corpus = Array.isArray(opts.corpus) && opts.corpus.length > 0 ? opts.corpus : docs;
  const preparedCorpus = corpus.map(prepareDoc);
  const stats = buildStats(preparedCorpus, tokens);
  const prepared = docs.map(prepareDoc);

  const scored = [];
  let filtered = 0;
  for (const p of prepared) {
    const d = p.doc;
    if (buckets && !buckets.has(d.bucket)) continue;
    const r = scorePrepared(p, q, tokens, stats, { expanded: expandedSet });
    if (r.score <= 0) continue;
    // 门槛：没有整串命中时，至少要命中一个 token
    if (r.tokenMatches === 0 && r.where.length === 0) continue;
    const tier = tierOf(r.score, opts.settings);
    if (!KEEP_TIERS.has(tier)) {
      filtered += 1;
      continue;
    }
    const by = superseded.get(normRel(d.rel));
    scored.push({
      ...pick(d),
      ...r,
      tier,
      ...(by ? { supersededBy: by } : {}),
    });
  }

  scored.sort((a, b) => {
    // ① 未过时的先于过时的。打过折的排序分不会影响「过不过分档线」，
    //    只影响谁排在前面 —— 旧的仍然查得到，只是往后站。
    const sa = a.supersededBy ? a.score * SUPERSEDED_PENALTY : a.score;
    const sb = b.supersededBy ? b.score * SUPERSEDED_PENALTY : b.score;
    return (
      sb - sa ||
      b.score - a.score ||
      b.tokenMatches - a.tokenMatches ||
      (b.updatedAt || 0) - (a.updatedAt || 0)
    );
  });
  // `filtered` 挂在数组上：调用方要能说清「不是没有，是被分档砍掉了」。
  const out = scored.slice(0, limit);
  out.filtered = filtered;
  out.supersededCount = scored.filter((d) => d.supersededBy).length;
  // 同义词扩展过哪些词：给回执/账本用，也让「为什么这条会出来」有据可查。
  // 只留前 12 条 —— 长查询（比如写前查重拿整条标题去比）能扩出几百条，没必要全带回。
  out.expanded = added.slice(0, 12);
  return out;
}

/** 检索结果只带摘要，**不带正文** —— 正文要 forever_read 二次取，这是省 token 的关键。 */
function pick(d) {
  return {
    rel: d.rel,
    bucket: d.bucket,
    title: d.title,
    description: d.description,
    triggers: d.triggers,
    tags: d.tags,
    chars: d.bodyChars,
    updatedAt: d.updatedAt,
    supersedes: Array.isArray(d.supersedes) ? d.supersedes : d.supersedes ? [d.supersedes] : [],
  };
}

/**
 * 从正文里截一段命中上下文，给调用方判断「值不值得读全文」。
 * 找不到命中位置就取开头。
 */
export function excerpt(body, query, radius = 90) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  if (text === '') return '';
  const q = String(query ?? '').trim().toLowerCase();
  let at = q === '' ? -1 : text.toLowerCase().indexOf(q);
  if (at < 0) {
    // 整串没中，退而找第一个 2 字 token
    for (const t of tokenize(query)) {
      at = text.toLowerCase().indexOf(t);
      if (at >= 0) break;
    }
  }
  if (at < 0) return text.slice(0, radius * 2) + (text.length > radius * 2 ? '…' : '');
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
