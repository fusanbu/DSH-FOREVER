/**
 * L4 盘点：**只出报告，不动任何文件**。
 *   node inventory-l4.mjs [--out 报告路径] [--dir 数据目录]
 *
 * 输出什么：
 *   ① 总览（篇数 / 字数 / 分桶 / 触发词卫生 / 被取代 / 无时间戳）；
 *   ② 疑似同题组（标题 bigram 相似度或共用触发词），每组给出「最新那篇」；
 *   ③ 主题簇（按 L0/L1/…/心跳/面板/检索/galaxy… 归类，只用于导航，不用于合并）；
 *   ④ 每篇清单（字数、更新时间、触发词数、标记）；
 *   ⑤ 建议先处理的三类：同题组、触发词问题、错题本候选。
 *
 * 为什么只提案不执行：合并是判断（哪篇是当前口径、哪篇只是过程），
 * 程序猜不出来；写错一条长期记忆的代价，远高于多点几次。
 *
 * 零依赖，和插件其他脚本一样。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

import { ForeverStore } from './lib/store.js';
import { DEFAULT_SETTINGS, isGenericTrigger, localDay } from './lib/model.js';
import { tokenize, buildSupersedeIndex, normRel } from './lib/recall.js';

const argOf = (name, fallback = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const dataDir = resolve(
  argOf('dir', process.env.DSH_HOME ? join(process.env.DSH_HOME, 'forever') : join(homedir(), '.dsh', 'forever')),
);
const outPath = resolve(argOf('out', join(process.cwd(), `L4-inventory-${localDay()}.md`)));

const store = await new ForeverStore({ dir: dataDir }).init();
const docs = await store.listCortex({ withBody: true });
const routes = await store.readRoutes();
const built = await store.buildRoutes();
const superseded = buildSupersedeIndex(docs);

const DAY = 24 * 3600 * 1000;
const now = Date.now();
const ageDays = (ts) => (Number(ts) > 0 ? Math.floor((now - Number(ts)) / DAY) : null);
const short = (s, n = 46) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

const genericOf = (d) => (d.triggers ?? []).filter((t) => isGenericTrigger(t));
const conflictKeys = new Map();
for (const c of built.conflicts) {
  for (const rel of [c.a, c.b]) {
    if (!conflictKeys.has(rel)) conflictKeys.set(rel, []);
    conflictKeys.get(rel).push(c.key);
  }
}
const noRoute = new Set(built.noRoute ?? []);

// ── 主题簇：只是导航，不用于「合并」 ───────────────────────────────
// 只按**标题 + 触发词**判，不看正文：正文里几乎每篇都会提到 L0/L1/AGENTS.md，
// 拿正文判会把一切归进「L0 基因」（第一版就踩了这个坑，25 篇全归一类）。
const THEMES = [
  ['L0 基因', /L0|基因|AGENTS\.md|persona|boundary/i],
  ['L1 习惯', /L1|习惯|USER\.md|钉住|pinned/i],
  ['L2 白质', /L2|白质|路由|触发词/i],
  ['L3 海马体', /L3|海马体|钩子|人物线|milestone|sticky/i],
  ['L4 皮层', /L4|皮层|档案|supersedes|版本链/i],
  ['检索', /检索|搜索|打分|分档|召回|RAG|BM25|同义词|向量/i],
  ['心跳', /心跳|beat|调度|能量/i],
  ['面板 / UI', /面板|界面|视觉|动效|主题|css|布局|面板/i],
  ['记忆系统', /记忆|forever|FOREVER|galaxy|mnemon/i],
  ['人格 / 说话', /人格|人设|心声|颜文字|口头|称呼|文风|说话|对话层/i],
  ['拍照 / 形象', /拍照|自拍|立绘|画风|头像|生图|形象/i],
  ['DSH 插件', /DSH|插件|profile|安装|市场|打包|pnpm/i],
  ['工程杂项', /GPT-SoVITS|wallpaper|鸣潮|NSIS|runtime|pwsh/i],
];
const themeOf = (d) => {
  const title = String(d.title ?? '');
  const trig = (d.triggers ?? []).join(' ');
  let best = '其他';
  let bestScore = 0;
  for (const [name, re] of THEMES) {
    // 标题命中权重 3，触发词命中权重 1；同分按 THEMES 的顺序（越靠前越具体）
    const score = (title.match(re) ?? []).length * 3 + (trig.match(re) ?? []).length;
    if (score > bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
};

// ── 疑似同题组：标题 bigram Jaccard ≥ 0.42 或 共用 ≥2 个非泛触发词 ──
const titleSets = new Map(docs.map((d) => [d.rel, new Set(tokenize(d.title))]));
const jac = (a, b) => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
};
const sharedTriggers = (a, b) => {
  const bt = new Set((b.triggers ?? []).map((x) => String(x).trim().toLowerCase()));
  return (a.triggers ?? [])
    .map((x) => String(x).trim().toLowerCase())
    .filter((x) => x !== '' && !isGenericTrigger(x) && bt.has(x));
};

const parent = new Map(docs.map((d) => [d.rel, d.rel]));
const find = (x) => {
  let cur = x;
  while (parent.get(cur) !== cur) cur = parent.get(cur);
  let p = x;
  while (parent.get(p) !== p) {
    const next = parent.get(p);
    parent.set(p, cur);
    p = next;
  }
  return cur;
};
const union = (a, b) => {
  const ra = find(a);
  const rb = find(b);
  if (ra !== rb) parent.set(ra, rb);
};
let bestPair = { score: 0, a: '', b: '' };
for (let i = 0; i < docs.length; i += 1) {
  for (let j = i + 1; j < docs.length; j += 1) {
    const score = jac(titleSets.get(docs[i].rel), titleSets.get(docs[j].rel));
    const shared = sharedTriggers(docs[i], docs[j]);
    if (score > bestPair.score) bestPair = { score, a: docs[i].title, b: docs[j].title };
    if (score >= 0.42 || shared.length >= 2) union(docs[i].rel, docs[j].rel);
  }
}
const groups = new Map();
for (const d of docs) {
  const root = find(d.rel);
  if (!groups.has(root)) groups.set(root, []);
  groups.get(root).push(d);
}
const sameTopic = [...groups.values()]
  .filter((g) => g.length >= 2)
  .map((g) => g.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)))
  .sort((a, b) => b.length - a.length);

// ── 主题级重复：标题不像，但讲的是同一个子系统 ─────────────────────
// 评审说的「9 组同题」是按标题前六个字猜的；实际标题相似度最高的一对只有 0.39，
// 还是「设计」和「实测记录」这种姊妹篇。真正的重复在主题层：
// 同一个子系统被写成了十几篇连续记录 —— 那要的是「总览 + 版本链」，不是并成一篇。
const themeBuckets = new Map();
for (const d of docs) {
  const t = themeOf(d);
  if (!themeBuckets.has(t)) themeBuckets.set(t, []);
  themeBuckets.get(t).push(d);
}
const themeSorted = [...themeBuckets.entries()]
  .map(([theme, list]) => [theme, list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))])
  .sort((a, b) => b[1].length - a[1].length);
/** 「写这套系统自己」的主题：整理收益最大，也最容易越整越乱。 */
const SELF_THEMES = new Set([
  'L0 基因', 'L1 习惯', 'L2 白质', 'L3 海马体', 'L4 皮层', '检索', '心跳', '面板 / UI', '记忆系统',
]);
const selfDocs = docs.filter((d) => SELF_THEMES.has(themeOf(d)));

// ── 标签 ───────────────────────────────────────────────────────────
const PITFALL = /根因|踩坑|坑|翻车|失败|错误|排障|排查|修法|为什么|教训/;
const isPitfall = (d) => PITFALL.test(d.title) || PITFALL.test(String(d.body ?? '').slice(0, 500));
const updated = (d) => (d.updatedAt ? new Date(d.updatedAt).toISOString().slice(0, 10) : '无');

// ── 报告 ───────────────────────────────────────────────────────────
const totalChars = docs.reduce((n, d) => n + (d.bodyChars ?? 0), 0);
const byBucket = new Map();
for (const d of docs) byBucket.set(d.bucket || '(根)', (byBucket.get(d.bucket || '(根)') ?? 0) + 1);
const genericCount = docs.reduce((n, d) => n + genericOf(d).length, 0);
const noTrigger = docs.filter((d) => (d.triggers ?? []).length === 0).length;
const noTime = docs.filter((d) => !Number(d.updatedAt)).length;
const old60 = docs.filter((d) => (ageDays(d.updatedAt) ?? 0) > 60).length;

const L = [];
L.push(`# FOREVER · L4 皮层盘点（${localDay()}）`);
L.push('');
L.push(`> 数据目录：\`${dataDir}\``);
L.push('> 这份报告**只读**，没有改任何一篇档案；所有「建议」都要人点头才会执行。');
L.push('');
L.push('## 怎么读');
L.push('');
L.push('- **疑似同题组**：标题/触发词很像的几篇，可能是同一件事的连续记录。建议每组只留最新一篇当「现行」，其余用 `supersedes` 串起来（不删，检索排后面）。');
L.push('- **主题簇**：只是导航用的归类，不表示要合并。');
L.push('- **每篇清单**里的 ⚠：被取代 / 触发词冲突 / 全泛词 / 无触发词 / 无时间戳。');
L.push('');
L.push('## 总览');
L.push('');
L.push('| 项 | 值 |');
L.push('| --- | --- |');
L.push(`| 档案 | ${docs.length} 篇 |`);
L.push(`| 正文字数 | ${totalChars.toLocaleString()} 字符 |`);
L.push(`| 分桶 | ${[...byBucket.entries()].map(([k, v]) => `${k} ${v}`).join(' · ')} |`);
L.push(`| 触发词 | ${Object.keys(routes.routes ?? {}).length} 条路由（${genericCount} 个泛词被挡在白质外） |`);
L.push(`| 没有触发词 / 全是泛词 | ${noTrigger} 篇 / ${noRoute.size} 篇 |`);
L.push(`| 被 supersedes 指向（旧版） | ${superseded.size} 篇 |`);
L.push(`| 没有时间戳（updatedAt=0） | ${noTime} 篇 |`);
L.push(`| 超过 60 天没动 | ${old60} 篇 |`);
L.push(`| 主题簇 | ${new Set(docs.map(themeOf)).size} 个 |`);
L.push(`| 疑似同题组 | ${sameTopic.length} 组（涉及 ${sameTopic.reduce((n, g) => n + g.length, 0)} 篇） |`);
L.push(`| 自指档案（写这套记忆系统自己） | ${selfDocs.length} 篇 |`);
L.push('');

L.push('## 标题级同题（只提案，不合并）');
L.push('');
L.push(
  '> 评审说的「9 组同题」是按**标题前六个字**归堆的，不是真重复。' +
    '这里用标题 bigram 相似度（≥0.42）或共用 ≥2 个非泛触发词来判，阈值更严。',
);
L.push('');
if (sameTopic.length === 0) {
  L.push(
    `0 组。全库里标题最像的一对是「${esc(short(bestPair.a, 34))}」和「${esc(short(bestPair.b, 34))}」，` +
      `相似度 ${bestPair.score.toFixed(2)} —— 是「设计」和「实测记录」那种姊妹篇，相关，但不是同一篇。`,
  );
} else {
  sameTopic.forEach((g, i) => {
    L.push(`### 第 ${i + 1} 组 · ${g.length} 篇`);
    L.push('');
    L.push('| 角色 | 档案 | 字数 | 更新 | 触发词 |');
    L.push('| --- | --- | --- | --- | --- |');
    g.forEach((d, idx) => {
      const role = idx === 0 ? '现行候选' : '历史';
      L.push(
        `| ${role} | ${esc(short(d.title, 52))} <br><code>${esc(d.rel)}</code> | ${d.bodyChars ?? 0} | ${updated(d)} | ${(d.triggers ?? []).length} |`,
      );
    });
    L.push('');
    L.push(`> 建议：确认「${esc(short(g[0].title, 30))}」是当前口径后，其余 ${g.length - 1} 篇标上 \`supersedes\`。`);
    L.push('');
  });
}
L.push('');

L.push('## 主题级重复（真正的整理重点）');
L.push('');
L.push('这些**不是重复的篇**，是同一件事被写成了连续记录。整理目标不是合并成一篇：');
L.push('**一篇「现行总览」+ 一条 supersedes 版本链 + 错题本单独留。**');
L.push('');
L.push('| 主题 | 篇数 | 最新一篇 | 建议 |');
L.push('| --- | --- | --- | --- |');
for (const [theme, list] of themeSorted) {
  if (list.length < 4) continue;
  // 「手册」不算：交接手册/操作手册不等于权威总览，容易误判。
  const authority = list.find((d) => /唯一权威|总览|准则/.test(String(d.title ?? '')));
  const advice = authority
    ? '已有权威/手册，先确认它是不是当前口径'
    : list.length >= 8
      ? '先写总览，再把旧文串成版本链'
      : '补一篇总览，旧文标 supersedes';
  L.push(`| ${esc(theme)} | ${list.length} | ${esc(short(list[0].title, 40))} | ${advice} |`);
}
L.push('');

L.push('## 主题簇（导航用）');
L.push('');
for (const [theme, list] of themeSorted) {
  L.push(
    `- **${theme}**（${list.length} 篇）：${list.slice(0, 6).map((d) => short(d.title, 22)).join('；')}${list.length > 6 ? '；…' : ''}`,
  );
}
L.push('');

L.push('## 每篇清单');
L.push('');
L.push('| 桶 | 标题 | 字数 | 更新 | 触发词 | 标记 |');
L.push('| --- | --- | --- | --- | --- | --- |');
const sorted = docs.slice().sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)) || (b.updatedAt || 0) - (a.updatedAt || 0));
for (const d of sorted) {
  const flags = [];
  const by = superseded.get(normRel(d.rel));
  if (by) flags.push(`被取代 → ${short(by.title, 18)}`);
  const ck = conflictKeys.get(d.rel);
  if (ck?.length) flags.push(`冲突 ${ck.join('/')}`);
  const g = genericOf(d);
  if (g.length) flags.push(`泛词 ${g.join('/')}`);
  if ((d.triggers ?? []).length === 0) flags.push('无触发词');
  if (!Number(d.updatedAt)) flags.push('无时间戳');
  if (isPitfall(d)) flags.push('错题本');
  L.push(
    `| ${esc(d.bucket)} | ${esc(short(d.title, 44))} | ${d.bodyChars ?? 0} | ${updated(d)} | ${(d.triggers ?? []).length} | ${esc(flags.join(' · ')) || '—'} |`,
  );
}
L.push('');

L.push('## 建议先处理的三类');
L.push('');
const todoThemes = themeSorted.filter(([, list]) => list.length >= 4).slice(0, 8);
L.push('1. **主题级重复**（同一子系统写了 4 篇以上；先写总览，再串版本链，别并成一篇）：');
if (todoThemes.length === 0) L.push('   - 暂时没有 4 篇以上的主题。');
for (const [theme, list] of todoThemes) {
  L.push(`   - ${theme} ${list.length} 篇，最新：${esc(short(list[0].title, 36))}`);
}
L.push('2. **触发词问题**：');
const trigIssues = docs
  .map((d) => ({ d, generic: genericOf(d), conflict: conflictKeys.get(d.rel) ?? [], none: (d.triggers ?? []).length === 0 }))
  .filter((x) => x.generic.length || x.conflict.length || x.none);
if (trigIssues.length === 0) L.push('   - 没有。');
for (const x of trigIssues.slice(0, 15)) {
  const why = [
    x.generic.length ? `泛词 ${x.generic.join('/')}` : '',
    x.conflict.length ? `冲突 ${x.conflict.join('/')}` : '',
    x.none ? '没有触发词' : '',
  ].filter(Boolean).join('；');
  L.push(`   - ${esc(short(x.d.title, 38))} — ${why}`);
}
L.push('3. **错题本候选**（含根因 / 踩坑 / 失败，建议单独保留、不要合并进总览）：');
const pits = docs.filter(isPitfall).slice(0, 12);
if (pits.length === 0) L.push('   - 没有。');
for (const d of pits) L.push(`   - ${esc(short(d.title, 44))} <code>${esc(d.rel)}</code>`);
L.push('');
L.push('---');
L.push('');
L.push('下一步（要人点头）：先挑「主题级重复」里最大的那个，确认哪篇是当前口径；');
L.push('需要的话先补一篇总览，其余的用 `supersedes` 串起来（不删）。');
L.push('');

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, L.join('\n'), 'utf8');
console.log(`报告已写出：${outPath}`);
console.log(`档案 ${docs.length} 篇 / ${totalChars} 字符；疑似同题 ${sameTopic.length} 组；主题簇 ${new Set(docs.map(themeOf)).size} 个；泛词 ${genericCount}；无触发词 ${noTrigger}。`);
console.log(`旧版 ${superseded.size} 篇；无时间戳 ${noTime} 篇。`);
