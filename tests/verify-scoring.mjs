/**
 * 检索打分验收（2026-11-01 换成 BM25F 之后）。
 *   node verify-scoring.mjs
 *
 * 要证明的几件事：
 *   ① IDF —— 常见词不该压过稀有词；
 *   ② 词频 —— 出现多次比出现一次分高（但会饱和）；
 *   ③ 长度归一 —— 同样命中一次，短档案不吃亏；
 *   ④ 同义词 —— 查「文档」能捞到写着「档案」的；
 *   ⑤ 整串命中 —— 标题里原句出现，强过正文里偶然提到；
 *   ⑥ 没有正文的档案（写前查重那种）不崩；
 *   ⑦ 空查询列最近更新。
 *
 * 全部用合成语料，不碰真实记忆。
 */
import { searchDocs, tokenize } from '../lib/recall.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`); }
};

// 分档全放行，只看排序
const S = { ...DEFAULT_SETTINGS, searchScoreLow: 0, searchScoreMid: 0 };

const mk = (rel, title, body, extra = {}) => ({
  rel,
  bucket: rel.split('/')[0],
  title,
  description: extra.description ?? '',
  triggers: extra.triggers ?? [],
  tags: extra.tags ?? [],
  status: 'active',
  bodyChars: body.length,
  body,
  updatedAt: extra.updatedAt ?? 0,
  supersedes: extra.supersedes ?? [],
});

console.log('\n【1】IDF：满库都有的词，不该压过只出现一次的词');
const commonFiller = Array.from({ length: 12 }, (_, i) =>
  mk(`fill/f${i}.md`, `填充 ${i}`, '常见词 常见词 常见词'),
);
const rareDoc = mk('t/rare.md', '稀有', '这里有个 罕见符 zzz 只出现一次');
const commonDoc = mk('t/common.md', '常见', '常见词 常见词 常见词 常见词 常见词');
const idfHits = searchDocs([rareDoc, commonDoc, ...commonFiller], 'zzz 常见词', { settings: S, limit: 5 });
ok('稀有词所在的那篇排第一', idfHits[0]?.rel === 't/rare.md', idfHits[0]?.rel);

console.log('\n【2】词频：出现多次比出现一次分高');
const tfFew = mk('t/few.md', '信号少', '信号');
const tfMany = mk('t/many.md', '信号多', '信号信号信号信号信号');
const tfHits = searchDocs([tfFew, tfMany], '信号', { settings: S, limit: 5 });
ok('出现 5 次的排前面', tfHits[0]?.rel === 't/many.md', `${tfHits[0]?.rel} ${tfHits[0]?.score?.toFixed(2)}`);

console.log('\n【3】长度归一：同样命中一次，短档案分更高');
const shortDoc = mk('t/short.md', '短', '长度');
const longDoc = mk('t/long.md', '长', `长度 ${'填充'.repeat(120)}`);
const lenHits = searchDocs([shortDoc, longDoc], '长度', { settings: S, limit: 5 });
ok('短档案排前面', lenHits[0]?.rel === 't/short.md', `${lenHits[0]?.rel} ${lenHits[0]?.score?.toFixed(2)}`);

console.log('\n【4】同义词：查「文档」能捞到写着「档案」的');
const archiveDoc = mk('t/archive.md', '档案层设计', '档案怎么分桶', { triggers: ['档案'] });
const synHits = searchDocs([archiveDoc, mk('t/x.md', '无关', '今天天气不错')], '文档', { settings: S, limit: 5 });
ok('命中了「档案」那篇', synHits[0]?.rel === 't/archive.md', synHits[0]?.rel);
ok('回执里带扩展记录', (synHits.expanded ?? []).some((x) => x.includes('文档') && x.includes('档案')), (synHits.expanded ?? []).join(', '));

console.log('\n【5】整串命中：标题原句强过正文里偶然提到');
const titleDoc = mk('t/title.md', '删桶连坐', '正文别的内容');
const bodyDoc = mk('t/body.md', '别的东西', '正文里提到了删桶连坐这件事');
const exactHits = searchDocs([titleDoc, bodyDoc], '删桶连坐', { settings: S, limit: 5 });
ok('标题命中排第一', exactHits[0]?.rel === 't/title.md', `${exactHits[0]?.rel} ${exactHits[0]?.score?.toFixed(2)}`);

console.log('\n【6】没有正文（写前查重用）不崩');
let noBodyOk = false;
try {
  const hits = searchDocs(
    [{ ...mk('t/nb.md', '只有标题和触发词', ''), body: undefined }, mk('t/other.md', '别处', '')],
    '只有标题',
    { settings: S, limit: 5 },
  );
  noBodyOk = hits.length > 0 && hits[0].rel === 't/nb.md';
} catch (err) {
  noBodyOk = false;
  console.log('    抛错：', err.message);
}
ok('没有正文也能按标题命中', noBodyOk);

console.log('\n【7】空查询：列最近更新的');
const older = mk('t/old.md', '旧', 'x', { updatedAt: 1000 });
const newer = mk('t/new.md', '新', 'x', { updatedAt: 2000 });
const emptyHits = searchDocs([older, newer], '', { settings: S, limit: 5 });
ok('新的排前面', emptyHits[0]?.rel === 't/new.md', emptyHits[0]?.rel);

console.log('\n【8】tokenize 仍然只切两字窗口（A不B 例外，2026-11-26）');
ok('「心情不好」留着「心情」', tokenize('心情不好').includes('心情'), tokenize('心情不好').join(','));
// 2026-11-26 起 `A不B` 不再被拆成「情不 / 不好」两段假词，而是整词「情不好」。
ok('「心情不好」带整词「情不好」', tokenize('心情不好').includes('情不好'), tokenize('心情不好').join(','));
ok('不再出现跨词边界的「情不」', !tokenize('心情不好').includes('情不'), tokenize('心情不好').join(','));

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
