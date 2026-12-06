/**
 * L4 版本链（supersedes）验收。
 *   node verify-supersede.mjs
 *
 * 要解决的真问题：`dsh-memory-galaxy` 有 9 篇档案，是同一个插件从 V3 到 V4.3
 * 的连续记录。搜「galaxy 为什么失效」会把 9 篇一起端出来，其中 8 篇是当时的判断，
 * 最新那篇可能已经推翻了前面几篇 —— 模型分不清哪个是当前口径。
 *
 * 设计取舍：
 *   · **不删除、不隐藏**：同一件事的过程本身有价值（为什么改、怎么错的）
 *   · **只降权 + 标注**：「⚠ 已被 XX 取代」，排到后面
 *   · **凭显式标记**，不靠相似度推断 —— 猜错了会静默压掉正确的档案
 */
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore } from '../lib/store.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { buildSupersedeIndex, searchDocs, normRel } from '../lib/recall.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

const S = { ...DEFAULT_SETTINGS };

/** 造一篇假档案（不走磁盘，只验检索逻辑）。 */
const doc = (rel, title, body, extra = {}) => ({
  rel, bucket: rel.split('/')[0], title, description: extra.description ?? '',
  triggers: extra.triggers ?? [], tags: extra.tags ?? [], status: 'active',
  bodyChars: body.length, body, updatedAt: extra.updatedAt ?? Date.now(),
  supersedes: extra.supersedes ?? [],
});

console.log('\n【1】索引：谁取代了谁');
const idx = buildSupersedeIndex([
  doc('dsh/v1.md', 'V1 初版', '初版做法'),
  doc('dsh/v2.md', 'V2 修订', '修订做法', { supersedes: ['dsh/v1.md'] }),
  doc('dsh/v3.md', 'V3 终版', '终版做法', { supersedes: ['dsh/v2.md'] }),
]);
ok('v1 被 v2 取代', idx.get('dsh/v1.md')?.rel === 'dsh/v2.md');
ok('v2 被 v3 取代', idx.get('dsh/v2.md')?.rel === 'dsh/v3.md');
ok('v3 没被取代', idx.has('dsh/v3.md') === false);
ok('索引里带标题（给界面用）', idx.get('dsh/v1.md')?.title === 'V2 修订');

console.log('\n【2】边界：自己取代自己、空值、多余符号');
const idx2 = buildSupersedeIndex([
  doc('a/x.md', 'X', '正文', { supersedes: ['a/x.md'] }),
  doc('a/y.md', 'Y', '正文', { supersedes: ['./a/z.md', '\\a\\w.md'] }),
]);
ok('自取代被忽略', idx2.has('a/x.md') === false);
ok('./ 前缀被归一', idx2.get('a/z.md')?.rel === 'a/y.md');
ok('反斜杠被归一', idx2.get('a/w.md')?.rel === 'a/y.md');
ok('normRel 本身', normRel('.\\dsh\\\\x.md') === 'dsh/x.md', normRel('.\\dsh\\\\x.md'));

console.log('\n【3】检索：过时的排后面，但不消失');
const docs = [
  doc('dsh/v1.md', 'Galaxy 失效根因 V1', '当初认为是代理陷阱，实际是取值顺序'),
  doc('dsh/v2.md', 'Galaxy 失效根因 V2', '推翻 V1：真因是可选服务缺失', { supersedes: ['dsh/v1.md'] }),
];
const hits = searchDocs(docs, 'Galaxy 失效根因', { settings: S, limit: 10 });
ok('两篇都查得到（没被删）', hits.length === 2, `${hits.length} 篇`);
ok('新的排第一', hits[0].rel === 'dsh/v2.md', hits[0].rel);
ok('旧的排第二', hits[1].rel === 'dsh/v1.md');
ok('旧的带 supersededBy', hits[1].supersededBy?.rel === 'dsh/v2.md', JSON.stringify(hits[1].supersededBy));
ok('新的不带 supersededBy', !hits[0].supersededBy);
ok('计数对', hits.supersededCount === 1, `${hits.supersededCount}`);

console.log('\n【4】分数不变（只影响排序，不影响是否够格）');
ok('旧版分数仍保留', hits[1].score > 0, `${hits[1].score} 分`);
ok('旧版分档仍可能 high', hits[1].tier === 'high', hits[1].tier);

console.log('\n【5】只有一篇时，过时的照样给');
const only = searchDocs([doc('dsh/v1.md', 'Galaxy 失效根因 V1', '当初认为是代理陷阱')], 'Galaxy 失效根因', {
  settings: S,
  supersedeIndex: new Map([['dsh/v1.md', { rel: 'dsh/v2.md', title: 'V2' }]]),
});
ok('单篇也能出来', only.length === 1);
ok('带标记', only[0].supersededBy?.rel === 'dsh/v2.md');

console.log('\n【6】落盘：frontmatter 真的写了 supersedes');
const dir = await mkdtemp(join(tmpdir(), 'forever-sup-'));
let st = null;
try {
  st = await new ForeverStore({ dir }).init();
  const c = await st.createDoc({
    bucket: 'dsh',
    title: '测试 V2',
    description: 'replaces v1',
    triggers: ['测试'],
    supersedes: ['dsh/测试-v1.md'],
    body: '内容',
  });
  ok('建成功', c.created === true);
  ok('返回值带 supersedes', c.supersedes?.[0] === 'dsh/测试-v1.md');
  const raw = await readFile(join(dir, 'cortex', c.rel), 'utf8');
  ok('frontmatter 里有这一行', raw.includes('supersedes: ["dsh/测试-v1.md"]'), raw.split('\n').find((l) => l.includes('supersedes')));
  const list = await st.listCortex();
  const back = list.find((d) => d.rel === c.rel);
  ok('读回能解析', Array.isArray(back.supersedes) && back.supersedes[0] === 'dsh/测试-v1.md');
  const idx3 = buildSupersedeIndex(list);
  ok('索引认得它', idx3.get('dsh/测试-v1.md')?.rel === c.rel);

  console.log('\n【7】没有版本链的档案不写这一行（不留噪声）');
  const plain = await st.createDoc({ bucket: 'dsh', title: '普通档案', body: 'x' });
  const raw2 = await readFile(join(dir, 'cortex', plain.rel), 'utf8');
  ok('没有 supersedes 行', !raw2.includes('supersedes'));
  ok('读回是空数组', (await st.listCortex()).find((d) => d.rel === plain.rel).supersedes.length === 0);
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log('\n【8】L2 路由：触发词直达版本链末端，不再把旧档当门牌');
{
  const dir = await mkdtemp(join(tmpdir(), 'forever-sup-route-'));
  try {
    const st = await new ForeverStore({ dir }).init();
    const a = await st.createDoc({ bucket: 'work', title: '直达旧版', triggers: ['直达词'], body: 'v1' });
    const b = await st.createDoc({
      bucket: 'work',
      title: '直达中间版',
      triggers: ['中间词'],
      body: 'v2',
      supersedes: [a.rel],
    });
    const c = await st.createDoc({
      bucket: 'work',
      title: '直达最新版',
      triggers: ['最新词'],
      body: 'v3',
      supersedes: [b.rel],
    });
    const built = await st.buildRoutes();
    ok('旧档的触发词改指链末端', built.routes['直达词']?.rel === c.rel, String(built.routes['直达词']?.rel));
    ok('不再指回旧档', built.routes['直达词']?.rel !== a.rel);
    ok('末端标题也跟着换', built.routes['直达词']?.title === '直达最新版');
    ok('中间档的触发词同样指到末端', built.routes['中间词']?.rel === c.rel, String(built.routes['中间词']?.rel));
    ok('最新版自己的触发词不受影响', built.routes['最新词']?.rel === c.rel);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
