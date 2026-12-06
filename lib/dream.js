/**
 * 做梦：闭馆整理。
 *
 * 这里是**纯检测**（不读盘、不写盘、不调模型）—— 它只把「看起来不对的东西」
 * 挑出来，成品由梦境那一轮的模型写，由主人签字才落盘。
 *
 * ── 为什么检测和判断要分开 ──
 *
 * 检测漏了可以接受（下次再梦到）；判断错了会污染（改错记忆比不改坏得多）。
 * 所以检测器只给线索和证据，一句「应该改成什么」都不给 ——
 * 那是模型读完上下文之后的事。
 *
 * ── 为什么只认「相对时间」这一类 ──
 *
 * 「明天/今晚/下周」是记忆里唯一**写下去就开始腐烂**的东西：
 * 绝对日期不会变质，相对时间第二天就是错的。
 * 有效期过了的钩子另有一套标〔已过时〕的机制，不用梦来重复处理。
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tokenize } from './recall.js';

/** `lib/` 的上一层 = 插件根。存活断言要靠它去盘上问「这个文件还在不在」。 */
const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 写完就过期的时间词。`今天/这周` 也在内：隔两天就说不通了。 */
const REL_TIME = /明天|明早|明晚|今晚|后天|昨天|昨晚|前天|下周|下星期|下个月|这周|本周|这个月|月底|月初|明年/;
const DAY = 86400000;

function fmtDay(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '未知';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 扫「写的时候对、现在不一定对」的钩子。
 *
 * 判据只有一条：**写入超过 minAgeDays 天，里面还挂着相对时间词**。
 * 余温不扫 —— 它本来就不注入，「那天晚上」对它来说是氛围，不是日程。
 * 已经收工（转存进档案）的也不扫 —— 已经结案了，改它没有意义。
 *
 * @param {Array} episodes 折叠后的钩子（带 zone / at / version）
 * @param {number} [now]
 * @param {{minAgeDays?: number}} [options]
 */
export function scanStaleEpisodes(episodes, now = Date.now(), { minAgeDays = 1 } = {}) {
  const out = [];
  for (const e of episodes ?? []) {
    if (!e || typeof e.hook !== 'string' || e.hook === '') continue;
    if (e.zone === 'moment') continue;
    if (e.open === false) continue;
    const at = Number(e.at) || 0;
    if (at <= 0) continue;
    const ageDays = Math.floor((now - at) / DAY);
    if (ageDays < minAgeDays) continue;
    const hit = REL_TIME.exec(e.hook);
    if (!hit) continue;
    out.push({
      kind: 'stale-episode',
      episodeId: String(e.id ?? ''),
      version: Number(e.version) || 1,
      zone: String(e.zone ?? ''),
      before: e.hook,
      // 证据只陈述事实，不说「应该改成什么」—— 那是模型的事。
      why: `写入已 ${ageDays} 天，里面还写着「${hit[0]}」`,
      ageDays,
      writtenDay: fmtDay(at),
    });
  }
  // 放得越久越先看：三周前的「明天」比昨天的更该被改。
  return out.sort((a, b) => b.ageDays - a.ageDays);
}

/**
 * 做梦的总入口：把各检测器的结果拼成一份候选清单。
 *
 * 各检测器**互不影响**：一个炸了不该让整场梦作废，所以分开 catch，
 * 失败的那类在报告里留一句原因。
 *
 * @param {{episodes?: Array, detectors?: string[]}} input
 * @param {number} [now]
 */
// ── 重复检测（2026-11-06）─────────────────────────────────────────
//
// 为什么先筛再读：41 篇两两 820 对，全读约一百万字。字面信号能把这 820 对
// 压到几十对，后面只读那些。库到三百篇时，两两是一万四千对 —— 那时字面信号
// 还是够用的（它是 O(n²) 的廉价计算），真正读不起的是全文。
//
// 将来接上向量，换掉的只是这里的「召回」那一步：
// 向量的 cosine 决定哪几对值得看，下面的证据（撞了哪些词、重叠多少）照旧要用 ——
// 因为主人要靠证据判断该不该合并，光给一个 0.83 的分数他没法决定。

const L_DUP_MIN_SCORE = 0.12;

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');

function bigrams(s) {
  const t = norm(s);
  const out = new Set();
  for (let i = 0; i + 1 < t.length; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function sharedOf(a, b) {
  const out = [];
  for (const x of a) if (b.has(x)) out.push(x);
  return out;
}

/**
 * 语义重复的候选对。
 *
 * ── 为什么正文用 `tokenize` 而不是字符 3-gram ──
 *
 * 实测过：41 篇真实档案里，3-gram 的 Jaccard 最高只有 0.10，
 * 连「契约 1200 字 vs 契约 25%」这种明显同主题的也才 0.020 ——
 * 两篇两千字的文章，具体用词差异太大，字符三元组几乎不重叠。
 * `tokenize` 带过滤（去单字、去停用词），集合更小更干净，同一对能到 0.089。
 *
 * ── 为什么分数不是「像不像」的结论 ──
 *
 * 三种字面信号加权出来的数，只用来排序和筛掉明显无关的。
 * 真正拍板的是读到证据的模型，再后面是主人。
 *
 * @param {Array} docs listCortex({withBody:true}) 的结果
 * @param {{maxPairs?:number, minScore?:number}} [opts]
 */
export function scanDuplicates(docs, { maxPairs = 15, minScore = L_DUP_MIN_SCORE } = {}) {
  const list = (docs ?? []).filter((d) => d && d.rel && d.status !== 'archived');
  const prepared = list.map((d) => ({
    rel: String(d.rel),
    title: String(d.title ?? ''),
    triggers: new Set((Array.isArray(d.triggers) ? d.triggers : []).map(norm).filter(Boolean)),
    titleGram: bigrams(d.title),
    words: new Set(tokenize(String(d.body ?? ''))),
    supersedes: new Set((Array.isArray(d.supersedes) ? d.supersedes : []).map((x) => String(x).replace(/\\/g, '/'))),
  }));

  const out = [];
  for (let i = 0; i < prepared.length; i += 1) {
    for (let j = i + 1; j < prepared.length; j += 1) {
      const a = prepared[i];
      const b = prepared[j];
      // 已经有取代关系的，是人自己标过的版本链，不用再提一遍。
      if (a.supersedes.has(b.rel) || b.supersedes.has(a.rel)) continue;

      const shared = sharedOf(a.triggers, b.triggers);
      const trigSim =
        a.triggers.size + b.triggers.size > 0
          ? (2 * shared.length) / (a.triggers.size + b.triggers.size)
          : 0;
      const titleSim = jaccard(a.titleGram, b.titleGram);
      const wordSim = jaccard(a.words, b.words);
      const score = 0.4 * trigSim + 0.4 * wordSim + 0.2 * titleSim + (shared.length > 0 ? 0.05 : 0);
      if (score < minScore) continue;

      const reasons = [];
      if (shared.length > 0) reasons.push(`触发词都有「${shared.join('、')}」`);
      if (titleSim >= 0.2) reasons.push(`标题相似 ${Math.round(titleSim * 100)}%`);
      if (wordSim >= 0.06) reasons.push(`正文用词重叠 ${Math.round(wordSim * 100)}%`);

      out.push({
        kind: 'duplicate-doc',
        a: a.rel,
        b: b.rel,
        titleA: a.title,
        titleB: b.title,
        score: Math.round(score * 100) / 100,
        sharedKeys: shared,
        reasons,
        why: reasons.length > 0 ? reasons.join('；') : '几项字面信号都不高，但凑到了阈值',
      });
    }
  }
  return out.sort((x, y) => y.score - x.score).slice(0, maxPairs);
}

/** 死路由要账本覆盖多少天才敢判。少于这个数只报「数据不够」，不报「词写偏了」。 */
export const DEAD_ROUTE_MIN_DAYS = 7;

/**
 * 死路由：路由表里有，但账本里一次都没被撞过。
 *
 * ── 为什么按档案聚合，不按词报 ──
 *
 * 「一个新词没响过」不是问题，「这篇的入口全没用」才是问题。
 * 按 rel 攒起来，模型才能判断是整篇没人用、还是某一个词写得偏 —— 这两件事处理方式完全不同。
 *
 * @param {{routes?: object, routeHits?: object, coverageDays?: number}} input
 */
export function scanDeadRoutes({ routes = {}, routeHits = {}, coverageDays = 0 } = {}) {
  const byRel = new Map();
  for (const [key, info] of Object.entries(routes ?? {})) {
    const rel = String(info?.rel ?? '');
    if (rel === '') continue;
    const hits = Number(routeHits?.[key]) || 0;
    const bucket = byRel.get(rel) ?? { rel, title: String(info?.title ?? ''), dead: [], alive: [] };
    (hits > 0 ? bucket.alive : bucket.dead).push(key);
    byRel.set(rel, bucket);
  }
  const out = [];
  for (const b of byRel.values()) {
    if (b.dead.length === 0) continue;
    const why =
      b.alive.length === 0
        ? `账本覆盖 ${coverageDays} 天，这篇的入口词（${b.dead.join('、')}）一次都没被撞过 —— 可能整篇没人用，也可能词全写偏了`
        : `账本覆盖 ${coverageDays} 天，「${b.dead.join('、')}」一次都没被撞过（这篇别的词是活的：${b.alive.join('、')}）`;
    out.push({
      kind: 'dead-route',
      rel: b.rel,
      title: b.title,
      deadKeys: b.dead,
      aliveKeys: b.alive,
      why,
    });
  }
  // 整篇全死的先看：那比「有一个词写偏了」严重得多。
  return out.sort((a, b) => a.aliveKeys.length - b.aliveKeys.length || a.rel.localeCompare(b.rel));
}

/**
 * 撞词：两篇抢同一个触发词，先写的那篇赢，后写的那条入口**静默失效**。
 *
 * 规则本身没错（一个词只能指一篇），问题是后写那篇的人不知道它没生效。
 * 所以这里只负责把冲突摆出来，分家还是换词由模型判断。
 */
export function scanRouteConflicts(conflicts = []) {
  const byKey = new Map();
  for (const c of conflicts ?? []) {
    const key = String(c?.key ?? '');
    if (key === '') continue;
    const cur = byKey.get(key) ?? { key, winner: String(c?.a ?? ''), losers: new Set() };
    if (c?.b) cur.losers.add(String(c.b));
    byKey.set(key, cur);
  }
  return [...byKey.values()].map((x) => ({
    kind: 'route-conflict',
    key: x.key,
    winner: x.winner,
    losers: [...x.losers],
    why: `「${x.key}」被 ${x.winner} 先占了，${[...x.losers].join('、')} 的这个入口没生效（先写先得）`,
  }));
}

// ── 存活断言（2026-11-09 主人定）──────────────────────────────────────
//
// ── 为什么要这条 ──
//
// 2026-11-09 夜发现三篇标题写着「现行」的档案，内容全是已经拆掉的东西：
// `forever_habit` 这个工具不存在了、L1 预算不是 2800 是 1200、`[!]` 钉住整套删了、
// 近况不是 14 天是 10 天、L2 早就不是逐篇列了。
//
// 它们**每一句都曾经是真的**。问题不是写错，是代码变了而档案不会收到通知。
//
// 别的检测器都在比「文本和文本像不像」；这一条比的是「文本和现实对不对得上」。
//
// ── 第一版全错，这是第二版 ──
//
// 第一版把所有驼峰/下划线标识符都当成「本插件的符号」去源码里找，结果在真库上
// **报了 20 条，20 条都是误报**：`createImageJob` 属于另一个插件、`tts_infer`
// 是 Python 项目的函数、`smoke_out` 是 GPT-SoVITS 的脚本变量。
// 档案本来就会提到外部世界的东西，那些东西不在本插件的语料里，天经地义。
//
// 所以判据收窄到**只有本插件独有的命名空间**才查：
//
//   ① `forever_xxx`  —— 工具名。这个名字前缀只有 FOREVER 用。
//   ② `lib/xxx.js` —— 本插件的文件。**必须在这个插件的文件清单里**才算数，
//      否则 `lib/imagegen.js`（别的插件）也会被误报。
//   ③ `xxx.js` / `xxx.mjs` 这种裸文件名，同理只在清单里才查。
//
// 收窄的代价是漏：比如某个常量改名了、但档案里写的是普通中文描述，就抓不到。
// 宁可漏 —— 一次报 20 条假的一起淹没真问题，比漏掉一条更糟。

/** 本插件自己的文件（与 `tools.js` 的 `CODE_CORPUS_FILES` 同一份口径）。 */
const OWN_FILES = new Set([
  'index.js', 'client.js',
  'lib/zones.js', 'lib/tools.js', 'lib/tool-gate.js', 'lib/contract.js', 'lib/prompt.js',
  'lib/store.js', 'lib/model.js', 'lib/decay.js', 'lib/fuzz.js', 'lib/recall.js',
  'lib/dream.js', 'lib/dream-schedule.js', 'lib/dream-report.js', 'lib/heart.js',
  'lib/heartbeat.js', 'lib/inbox.js', 'lib/proposals.js', 'lib/workshop.js',
  'lib/room.js', 'lib/routes.js', 'lib/budget.js', 'lib/usage.js', 'lib/synonyms.js',
  'lib/vector.js', 'lib/vector-index.js', 'lib/vector-local.js', 'lib/vector-provider.js',
  'lib/vector-recall.js', 'lib/vector-service.js', 'lib/conversation.js', 'lib/chatty.js',
  'lib/channel.js', 'lib/channel-onebot.js', 'lib/media.js', 'lib/napcat.js',
  'lib/outreach.js', 'lib/prefetch.js', 'lib/session-log.js', 'lib/wizard.js',
  'lib/vector-service.js',
]);

/** `forever_xxx` 工具名。这个名字前缀只有本插件用。 */
const TOOL_TOKEN = /\bforever_[a-z][a-z0-9_]*\b/g;

/** `lib/xxx.js` 或裸的 `xxx.js` / `xxx.mjs`。 */
const FILE_TOKEN = /\b((?:lib\/)?[A-Za-z0-9_-]+\.(?:js|mjs))\b/g;

/**
 * 扫「档案里提到的本插件工具名 / 文件名，源码里还有没有」。
 *
 * @param {Array<{rel:string, title?:string, body?:string}>} docs
 * @param {Array<{rel:string, text:string}>} codeCorpus 源码与说明
 * @param {{maxHits?:number, toolNames?:string[]}} [opts]
 */
export function scanDeadAssertions(docs, codeCorpus, { maxHits = 20, toolNames = null } = {}) {
  const corpusText = (codeCorpus ?? []).map((f) => String(f?.text ?? '')).join('\n');
  // 有工具表就用工具表；没有才退回源码文本（老测试的兼容路径）。
  //
  // 为什么不能只靠文本：注释里写一句「forever_habit 这个工具不存在了」，
  // 文本里就多了一个 forever_habit —— 于是档案里提到它时反而「还活着」。
  // 文件同理：CODE_CORPUS_FILES 的清单本身就在 tools.js 文本里，
  // 拿文本证明文件存在，等于自己证明自己（2026-11-26 修）。
  const knownTools = Array.isArray(toolNames) && toolNames.length > 0
    ? new Set(toolNames.map((x) => String(x)))
    : null;
  if (corpusText.trim() === '' && !knownTools) return [];

  const out = [];
  for (const d of docs ?? []) {
    if (!d || !d.rel || d.status === 'archived') continue;
    const body = String(d.body ?? '');
    if (body === '') continue;

    const missingTools = new Set();
    const missingFiles = new Set();

    for (const m of body.matchAll(TOOL_TOKEN)) {
      const name = m[0];
      const alive = knownTools ? knownTools.has(name) : corpusText.includes(name);
      if (!alive) missingTools.add(name);
    }

    for (const m of body.matchAll(FILE_TOKEN)) {
      const raw = m[1];
      // 只查本插件清单里的文件。别的插件的 `lib/imagegen.js`、Python 的
      // `my_utils`、第三方的 `gradio_client` 全都不归这条管。
      const key = raw.includes('/') ? raw : `lib/${raw}`;
      const rel = OWN_FILES.has(raw) ? raw : OWN_FILES.has(key) ? key : null;
      if (rel === null) continue;
      // 问盘，不问源码文本。文件被删/改名时，文本里可能还留着它的名字。
      if (!existsSync(join(PLUGIN_ROOT, rel))) missingFiles.add(raw);
    }

    if (missingTools.size === 0 && missingFiles.size === 0) continue;
    const tools = [...missingTools];
    const files = [...missingFiles];
    out.push({
      kind: 'dead-assertion',
      rel: String(d.rel),
      title: String(d.title ?? ''),
      missingPaths: files,
      missingSymbols: tools,
      why:
        `这篇提到的本插件东西，源码里已经找不到：` +
        [
          tools.length ? `工具 ${tools.join('、')}` : '',
          files.length ? `文件 ${files.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('；') +
        ' —— 可能是删了、改名了，也可能它只是在讲历史。读一遍再决定。',
    });
  }
  return out
    .sort(
      (a, b) =>
        b.missingSymbols.length + b.missingPaths.length - (a.missingSymbols.length + a.missingPaths.length),
    )
    .slice(0, maxHits);
}

/**
 * 孤儿钩子：钩子说自己有出处，但那篇档案已经不认它了。
 *
 * ── 和 `findOrphans` 的分工 ──
 *
 * `decay.js` 的 `findOrphans` 查的是「淡化 + 没转存 + refs 空了/指向不存在」——
 * 那是「快忘了，但没地方落」。
 *
 * 这里查的是**另一半**：钩子还活着、refs 也指向一篇真实存在的档案，
 * 但那篇档案重写之后，钩子说的已经不是它的事了。
 * 2026-11-09 夜那三篇「假装现行」的旧档案就是这种：钩子指着它们，它们指着过去。
 *
 * 判据只看字面重叠：钩子的词和 refs 档案的标题+正文重叠太低 → 提示可能脱节。
 * 低门槛会误报，所以只在「重叠低于 8%」时报，并且要求钩子确实有 refs。
 *
 * @param {Array} episodes 折叠后的钩子
 * @param {Array<{rel:string,title?:string,body?:string,status?:string}>} docs
 * @param {{maxHits?:number, minOverlap?:number}} [opts]
 */
export function scanOrphanHooks(episodes, docs, { maxHits = 10, minOverlap = 0.08 } = {}) {
  const byRel = new Map();
  for (const d of docs ?? []) {
    if (!d || !d.rel) continue;
    byRel.set(String(d.rel).replace(/\\/g, '/'), d);
  }
  const out = [];
  for (const e of episodes ?? []) {
    if (!e || typeof e.hook !== 'string' || e.hook.trim() === '') continue;
    if (e.consolidatedAt) continue; // 已经转存过的不算
    const refs = (Array.isArray(e.refs) ? e.refs : []).map((r) => String(r).replace(/\\/g, '/'));
    if (refs.length === 0) continue; // 没出处的不归这条管（那是 findOrphans 的活）

    const hookTokens = new Set(tokenize(e.hook));
    if (hookTokens.size === 0) continue;

    const targets = refs.map((r) => byRel.get(r)).filter(Boolean);
    if (targets.length === 0) continue; // 指向的档案不存在 → 交给 findOrphans

    // 取重叠最高的那篇：只要有一篇还认得它，就不算脱节。
    let best = 0;
    let bestRel = '';
    for (const d of targets) {
      const docTokens = new Set(tokenize(`${d.title ?? ''} ${d.body ?? ''}`));
      if (docTokens.size === 0) continue;
      let inter = 0;
      for (const t of hookTokens) if (docTokens.has(t)) inter += 1;
      const ratio = inter / hookTokens.size;
      if (ratio > best) {
        best = ratio;
        bestRel = String(d.rel);
      }
    }
    if (best >= minOverlap) continue;
    out.push({
      kind: 'orphan-hook',
      episodeId: String(e.id ?? ''),
      hook: e.hook,
      refs,
      bestRel,
      overlap: Math.round(best * 100) / 100,
      why: `这条钩子说的事，和它指向的 ${bestRel || refs[0]} 重叠只有 ${Math.round(best * 100)}% —— 那篇档案可能被重写过，这条已经不该挂在它名下了`,
    });
  }
  return out.sort((a, b) => a.overlap - b.overlap).slice(0, maxHits);
}

// ── L1 回声检测（2026-11-09 主人定）──────────────────────────────────
//
// 要防的不是"重复"本身，是**两边各改一半**：同一条规矩在 L1 和某个功能的
// 说明里各写一遍，改了一个忘了另一个，于是机器这么做、文案那么说。
//
// 这条检测只回答一个问题：**L1 里这一句，是不是在别处已经有主了？**
// 它不判"该删哪个"——那要看那条规矩到底属于谁，是判断，不是检测。

/** L1 的内容行：去掉注释、标题、分组，和 `prompt.js` 的注入规则保持一致。 */
function contractLines(text) {
  const raw = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (t === '' || /^#/.test(t)) continue;
    out.push(t.replace(/^-\s+/, ''));
  }
  return out;
}

/**
 * 扫「L1 里的话在别处也有」的条目。
 *
 * ── 为什么用 tokenize 而不是逐字比对 ──
 *
 * 同一条规矩在 L1 里说「4 小时过期」，在工具说明里说「超过 4 小时就该退场」——
 * 字面不同、意思相同。逐字比对只能抓到复制粘贴，抓不到这个。
 * 用 `recall.js` 的 2 字滑窗分词算重叠，才能看见"换了说法但同一条规矩"。
 *
 * ── 为什么门槛调得高 ──
 *
 * 中文 2 字窗口天然会有噪声（「主人」「可以」到处都有）。门槛低一点就会
 * 每条都报警，报到最后没人看 —— 那比不报更坏。宁可漏，不可喊狼来了。
 *
 * @param {string} contractText `semantic/USER.md` 的原文
 * @param {Array<{rel:string,text:string}>} corpus 别处的东西（功能代码注释、说明、README…）
 * @param {{minRatio?:number, minTokens?:number, maxHits?:number}} [opts]
 */
export function scanContractEcho(contractText, corpus, { minRatio = 0.5, minTokens = 4, maxHits = 10 } = {}) {
  const items = contractLines(contractText);
  if (items.length === 0) return [];
  const docs = (corpus ?? [])
    .filter((d) => d && typeof d.text === 'string' && d.text !== '')
    .map((d) => ({ rel: String(d.rel ?? '?'), tokens: new Set(tokenize(d.text)) }));
  if (docs.length === 0) return [];

  const out = [];
  for (const item of items) {
    const tokens = tokenize(item);
    // 太短的条目不判：三五个字的句子里"重叠"没有意义（「别手改」和谁都能撞）。
    if (tokens.length < minTokens) continue;
    let best = null;
    for (const d of docs) {
      const shared = tokens.filter((t) => d.tokens.has(t));
      const ratio = shared.length / tokens.length;
      if (ratio < minRatio) continue;
      if (!best || ratio > best.ratio) best = { rel: d.rel, ratio, shared };
    }
    if (!best) continue;
    out.push({
      kind: 'contract-echo',
      item,
      rel: best.rel,
      ratio: Math.round(best.ratio * 100) / 100,
      sharedKeys: best.shared.slice(0, 8),
      why: `L1 里这句和 ${best.rel} 的重叠 ${Math.round(best.ratio * 100)}%（撞了：${best.shared.slice(0, 5).join('、')}）—— 要么它有主了该搬走，要么两处正在各说各的`,
    });
  }
  return out.sort((a, b) => b.ratio - a.ratio).slice(0, maxHits);
}

// ── L1 只读线索（2026-12-06 主人定）────────────────────────────────
//
// 两条线索，都**不进 candidates、不写提案**：
//   ① 可能改口：这条契约和后来的档案/钩子高度相关，后来的说法可能已经不一样；
//   ② 可能是一次性：条目里带着「这次 / 今天 / 暂时」，像一次任务被写成了长期约定。
//
// 检测器只负责把「原条目 + 证据」摆出来。**相关不等于矛盾**，判断交给梦里的模型。

const ONESHOT_RE = /这次|本次|今天|今晚|这周|本周|这阵子|这几天|暂时|临时|先这样|这个任务|这次任务|这单/;
const LONGTERM_RE = /每次|一直|总是|永远|长期|以后|默认|除非|每当/;

/**
 * 扫「像一次性要求、却被写成长期约定」的 L1 条目。
 *
 * 只认显式的限定词；同时带「每次 / 一直 / 默认 / 除非」的条目是正常的长期约定，不报。
 *
 * @param {string} contractText `semantic/USER.md` 的原文
 */
export function scanContractOneshot(contractText) {
  const out = [];
  for (const item of contractLines(contractText)) {
    if (!ONESHOT_RE.test(item) || LONGTERM_RE.test(item)) continue;
    const hit = item.match(ONESHOT_RE)?.[0] ?? '这次';
    out.push({
      kind: 'contract-oneshot',
      item,
      why: `条目里带着「${hit}」，像一次任务被写成了长期约定；确认它是不是只对当时那次有效`,
    });
  }
  return out.slice(0, 10);
}

/**
 * 扫「可能已经改口」的 L1 条目。
 *
 * 判据不是语义，是**相关性**：拿 L1 条目去撞 L4 档案和未收工钩子，
 * 重叠够高就把证据摆出来。相关不等于矛盾；这里只负责把「后来提过」的东西
 * 放到模型眼前，让它自己看说法有没有变。
 *
 * @param {string} contractText `semantic/USER.md` 的原文
 * @param {Array} docs L4 档案（带 body）
 * @param {Array} episodes 折叠后的钩子
 * @param {{minRatio?:number, minTokens?:number, maxHits?:number}} [opts]
 */
export function scanContractDrift(contractText, docs, episodes, { minRatio = 0.45, minTokens = 4, maxHits = 5 } = {}) {
  const items = contractLines(contractText);
  if (items.length === 0) return [];

  const docCorpus = (docs ?? [])
    .filter((d) => d && d.status !== 'archived')
    .map((d) => ({
      rel: String(d.rel ?? '?'),
      title: String(d.title ?? ''),
      tokens: new Set(tokenize([d.title, d.description, d.body].filter(Boolean).join('\n'))),
    }))
    .filter((d) => d.tokens.size > 0);

  const episodeCorpus = (episodes ?? [])
    .filter((e) => e && !e.consolidatedAt)
    .map((e) => ({
      id: String(e.id ?? ''),
      hook: String(e.hook ?? ''),
      tokens: new Set(tokenize(String(e.hook ?? ''))),
    }))
    .filter((e) => e.tokens.size > 0);

  const bestOf = (tokens, corpus) => {
    let best = null;
    for (const d of corpus) {
      const shared = tokens.filter((t) => d.tokens.has(t));
      const ratio = shared.length / tokens.length;
      if (ratio < minRatio) continue;
      if (!best || ratio > best.ratio) best = { ...d, ratio: Math.round(ratio * 100) / 100, shared };
    }
    return best;
  };

  const out = [];
  for (const item of items) {
    const tokens = tokenize(item);
    if (tokens.length < minTokens) continue;
    const doc = bestOf(tokens, docCorpus);
    const episode = bestOf(tokens, episodeCorpus);
    if (!doc && !episode) continue;
    const evidence = [];
    if (doc) evidence.push(`档案 ${doc.rel}`);
    if (episode) evidence.push(`钩子 ${episode.id || '?'}`);
    out.push({
      kind: 'contract-drift',
      item,
      doc: doc ? { rel: doc.rel, title: doc.title, ratio: doc.ratio } : null,
      episode: episode ? { id: episode.id, hook: episode.hook, ratio: episode.ratio } : null,
      why: `和${evidence.join('、')}相关。相关不等于矛盾；如果后来的说法和这条不一样，就是改口了 —— 要判断`,
    });
  }
  return out
    .sort((a, b) => Math.max(b.doc?.ratio ?? 0, b.episode?.ratio ?? 0) - Math.max(a.doc?.ratio ?? 0, a.episode?.ratio ?? 0))
    .slice(0, maxHits);
}

/**
 * 做梦的总入口：把各检测器的结果拼成一份候选清单。
 *
 * 各检测器**互不影响**：一个炸了不该让整场梦作废，所以分开 catch，
 * 失败的那类在报告里留一句原因。
 *
 * @param {{episodes?: Array, routes?: object, routeHits?: object,
 *          coverageDays?: number, conflicts?: Array, detectors?: string[],
 *          contractText?: string, codeCorpus?: Array<{rel:string,text:string}>,
 *          toolNames?: string[]}} input
 * @param {number} [now]
 */
export function scanDreams(input = {}, now = Date.now()) {
  const wanted = Array.isArray(input.detectors) && input.detectors.length > 0
    ? input.detectors
    : ['stale-episode', 'dead-route', 'route-conflict', 'duplicate-doc', 'contract-echo', 'dead-assertion', 'orphan-hook'];
  const candidates = [];
  const errors = [];
  const notes = [];
  /**
   * 每个检测器**扫了多少、报了多少**。
   *
   * ── 为什么需要这个（2026-11-09）──
   *
   * 原来只返回 candidates：什么都没找到 = 空数组，和「这个检测器根本没跑起来」
   * 长得一模一样。今晚扫注释时真被这个坑了一次 —— 空报告读起来像「一切正常」，
   * 其实可能一个都没跑。
   *
   * 现在每个检测器都要报一行「扫了 N 条，报 M 条」。0 就是 0，
   * 让「什么都没找到」变成一个**可读的结论**，而不是一片沉默。
   */
  const ledger = [];

  const run = (name, fn) => {
    if (!wanted.includes(name)) return;
    const t0 = Date.now();
    try {
      // 检测器返回数组，或者 `{ list, scanned }`。挂属性在数组上能跑但脏，别那么写。
      const got = fn();
      const list = Array.isArray(got) ? got : Array.isArray(got?.list) ? got.list : [];
      const scanned = Array.isArray(got) ? null : (got?.scanned ?? null);
      candidates.push(...list);
      ledger.push({ detector: name, scanned, found: list.length, ms: Date.now() - t0 });
    } catch (err) {
      errors.push({ detector: name, error: String(err?.message ?? err) });
      ledger.push({ detector: name, scanned: null, found: 0, ms: Date.now() - t0, failed: true });
    }
  };

  run('stale-episode', () => ({
    list: scanStaleEpisodes(input.episodes, now),
    scanned: (input.episodes ?? []).length,
  }));

  run('dead-route', () => {
    const days = Number(input.coverageDays) || 0;
    if (days < DEAD_ROUTE_MIN_DAYS) {
      notes.push(
        `死路由没扫：账本只覆盖了 ${days} 天，要 ${DEAD_ROUTE_MIN_DAYS} 天以上才敢说「这个词没被撞过」——` +
          '现在报「全死了」是误报。',
      );
      return { list: [], scanned: 0 };
    }
    return { list: scanDeadRoutes(input), scanned: Object.keys(input.routes ?? {}).length };
  });

  run('route-conflict', () => ({
    list: scanRouteConflicts(input.conflicts),
    scanned: (input.conflicts ?? []).length,
  }));

  run('duplicate-doc', () => ({
    list: scanDuplicates(input.docs, { maxPairs: input.maxPairs }),
    scanned: (input.docs ?? []).filter((d) => d && d.status !== 'archived').length,
  }));

  run('contract-echo', () => {
    if (typeof input.contractText !== 'string') {
      notes.push('L1 回声没扫：没拿到契约正文（扫的是「L1 里的话在别处有没有主」，没正文就无从比）。');
      return { list: [], scanned: 0 };
    }
    if (!Array.isArray(input.codeCorpus) || input.codeCorpus.length === 0) {
      notes.push('L1 回声没扫：没拿到功能代码的语料（`codeCorpus` 为空）。');
      return { list: [], scanned: 0 };
    }
    return {
      list: scanContractEcho(input.contractText, input.codeCorpus),
      scanned: contractLines(input.contractText).length,
    };
  });

  // ── 2026-11-09 新增两条 ──
  run('dead-assertion', () => {
    if (!Array.isArray(input.codeCorpus) || input.codeCorpus.length === 0) {
      notes.push('存活断言没扫：没拿到源码语料（`codeCorpus` 为空），没法核对档案里提到的名字还在不在。');
      return { list: [], scanned: 0 };
    }
    return {
      list: scanDeadAssertions(input.docs, input.codeCorpus, { toolNames: input.toolNames }),
      scanned: (input.docs ?? []).filter((d) => d && d.status !== 'archived').length,
    };
  });

  run('orphan-hook', () => ({
    list: scanOrphanHooks(input.episodes, input.docs),
    scanned: (input.episodes ?? []).filter((e) => e && !e.consolidatedAt).length,
  }));

  // ── L1 只读线索（2026-12-06）──
  // 不放进 candidates：它们没有对应的 propose 落点，也不该被当成「可提案」的候选。
  // 只摆出「原条目 + 证据」，判断交给梦里的模型。
  const leads = [];
  let leadScanned = 0;
  if (typeof input.contractText === 'string' && input.contractText.trim() !== '') {
    leadScanned = contractLines(input.contractText).length;
    try {
      leads.push(...scanContractDrift(input.contractText, input.docs, input.episodes));
      leads.push(...scanContractOneshot(input.contractText));
    } catch (err) {
      notes.push(`L1 线索没扫：${String(err?.message ?? err)}`);
    }
  }

  return {
    at: now,
    detectors: wanted,
    candidates,
    leads,
    leadScanned,
    errors,
    notes,
    ledger,
    scanned: {
      episodes: Array.isArray(input.episodes) ? input.episodes.length : 0,
      routes: Object.keys(input.routes ?? {}).length,
      coverageDays: Number(input.coverageDays) || 0,
      conflicts: Array.isArray(input.conflicts) ? input.conflicts.length : 0,
      docs: Array.isArray(input.docs) ? input.docs.length : 0,
      codeCorpus: Array.isArray(input.codeCorpus) ? input.codeCorpus.length : 0,
    },
  };
}