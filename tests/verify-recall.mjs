/**
 * 中文分词与同义词扩展：#09 的回归钉子。
 *   node verify-recall.mjs
 *
 * 钉四件事：
 *   1. 常用实词（性能 / 会话 / 重要 / 说明 / 难过 / 睡不着 / 打不开 …）分词非空
 *      —— 以前它们被单字虚词表连带砍成 `[]`，搜它们等于搜空气；
 *   2. 虚词按**词**挡（一个 / 什么 / 怎么 / 多少），而不是按字连坐；
 *   3. `A不B / A没B` 三字结构保留整词；
 *   4. 三四字同义词短语靠原句扫描触发；短英文 token 查词边界（`ui` 不撞 `build`）。
 */
import { tokenize, scoreDoc, searchDocs, prepareDoc, buildStats, countTerm } from '../lib/recall.js';
import { expandTokens, SYNONYM_GROUPS } from '../lib/synonyms.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`);
  }
};

console.log('\n【1】常用实词不能再被吞掉');
const words = [
  '性能', '技能', '会话', '本地', '地址',
  '难过', '重要', '摘要', '记得', '后端', '说明',
];
for (const w of words) {
  const toks = tokenize(w);
  ok(`「${w}」分词非空`, toks.length > 0, JSON.stringify(toks));
}

console.log('\n【2】「A不/没B」整词保留');
for (const w of ['睡不着', '打不开', '连不上', '找不到', '受不了']) {
  const toks = tokenize(w);
  ok(`「${w}」整词保留`, toks.includes(w), JSON.stringify(toks));
}
{
  const toks = tokenize('我晚上睡不着觉好难过');
  ok('整句里认得出「睡不着」', toks.includes('睡不着'), JSON.stringify(toks));
  ok('整句里认得出「难过」', toks.includes('难过'));
}

console.log('\n【3】虚词按词挡，而不是连坐');
for (const w of ['一个', '什么', '怎么', '多少', '没有', '可以']) {
  ok(`「${w}」是停用词（分词为空）`, tokenize(w).length === 0, JSON.stringify(tokenize(w)));
}
{
  // 「写一」是「一个」被切开的前半段 —— 它曾经让一句无关查询漏进档案。
  const toks = tokenize('怎么用 Rust 写一个 WebAssembly 编译器');
  ok('没有「写一」这种假窗口', !toks.includes('写一'), JSON.stringify(toks));
  ok('「编译」「译器」还在', toks.includes('编译') && toks.includes('译器'), JSON.stringify(toks));
  ok('「怎么」没混进来', !toks.includes('怎么'));
}

console.log('\n【4】同义词：2 字正常扩，三四字靠原句');
{
  const r = expandTokens(tokenize('文档放哪了'), '文档放哪了');
  ok('2 字「文档」扩出「档案」', r.tokens.includes('档案'), JSON.stringify(r.added.slice(0, 4)));

  for (const [q, want] of [
    ['海马体怎么没用', '钩子'],
    ['档案库在哪', '皮层'],
    ['我晚上睡不着觉', '失眠'],
    ['要做的事还没列', '待办'],
    ['她的说话方式是什么', '人格'],
  ]) {
    const got = expandTokens(tokenize(q), q);
    ok(`原句「${q}」扩出「${want}」`, got.tokens.includes(want), JSON.stringify(got.added.slice(0, 4)));
  }

  // 2026-11-28 第 6 批：余温预取要靠这两组同义词换说法。
  const insomnia = expandTokens(tokenize('昨晚熬夜'), '昨晚熬夜');
  ok('「熬夜」扩出「失眠 / 睡不着」', insomnia.tokens.includes('失眠') && insomnia.tokens.includes('睡不着'), JSON.stringify(insomnia.added.slice(0, 4)));
  const sorry = expandTokens(tokenize('对不起'), '对不起');
  ok('「对不起」扩出「道歉」', sorry.tokens.includes('道歉'), JSON.stringify(sorry.added.slice(0, 4)));

  // 不给原句时，多字短语确实配不上 —— 这是「为什么要多传一个参数」的证据。
  const without = expandTokens(tokenize('海马体怎么没用'));
  ok('不给原句就配不上多字短语（说明原句扫描是必需的）', !without.tokens.includes('钩子'));

  // 单字词不参与原句扫描：「烦」不该把整组心情词拉进来
  const single = expandTokens([], '烦死了');
  ok('单字不扩', single.tokens.length === 0, JSON.stringify(single.tokens));

  // 表里每一组的成员都必须是「真的换着说」—— 只做结构自检：
  // 组不空、成员非空串、没有重复成员（重复会让 added 里出现两遍）。
  let bad = 0;
  for (const g of SYNONYM_GROUPS) {
    const set = new Set(g.map((w) => String(w).toLowerCase().trim()).filter(Boolean));
    if (set.size === 0 || set.size !== g.length) bad += 1;
  }
  ok('同义组没有空组 / 重复成员', bad === 0, bad ? `${bad} 组有问题` : `${SYNONYM_GROUPS.length} 组`);
}

console.log('\n【5】短英文查词边界，不靠子串撞词');
{
  ok('ui 不撞 build', countTerm('the build finished', 'ui') === 0);
  ok('ui 不撞 suite / uuid', countTerm('uuid suite', 'ui') === 0);
  ok('独立的 ui 算命中', countTerm('改一下 ui 面板', 'ui') === 1);
  ok('doc 不撞 docker', countTerm('docker compose', 'doc') === 0);
  ok('fix 不撞 prefix', countTerm('prefix fix', 'fix') === 1);
  // 长词仍然按子串（中文没有空格，不能一律加边界）
  ok('长词照旧子串命中', countTerm('白质层的路由', '路由') === 1);

  const docs = [
    { rel: 'a.md', bucket: 'work', title: 'build 脚本', triggers: [], tags: [], body: '这里讲构建' },
    { rel: 'b.md', bucket: 'work', title: 'ui 面板', triggers: [], tags: [], body: '界面布局' },
  ];
  const hits = searchDocs(docs, 'ui', { settings: DEFAULT_SETTINGS, limit: 5 });
  ok('「ui」只命中标题里有 ui 的那篇', hits.length === 1 && hits[0].rel === 'b.md', hits.map((h) => h.rel).join(','));
}

console.log('\n【6】噪声查询不再误召回');
{
  // 真实语料下的 D1 是「烤面包要多少度」——这里用一个最小语料复现同一类误召。
  const docs = [
    {
      rel: 'memory/做梦检测器.md',
      bucket: 'memory',
      title: '做梦：七个检测器与扫描账本',
      triggers: ['做梦', '检测器'],
      tags: [],
      body: '多少个检测器、多少轮扫一次、多少分才记一笔。',
    },
  ];
  const hits = searchDocs(docs, '烤面包要多少度', { settings: DEFAULT_SETTINGS, limit: 5 });
  ok('「烤面包要多少度」在只有「多少」的语料里 0 命中', hits.length === 0, `${hits.length} 条`);

  const prepped = docs.map(prepareDoc);
  const tokens = tokenize('烤面包要多少度');
  const score = scoreDoc(docs[0], '烤面包要多少度', tokens, buildStats(prepped, tokens));
  ok('而且打分为 0', score.score === 0, `score ${score.score}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);