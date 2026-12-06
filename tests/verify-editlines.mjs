/**
 * 行号对齐回归（2026-10-29 审查报告 P0-3）。
 *
 * 验三件事：
 *   1. 文件顶部有 HTML 注释时，`contractItemsOf` / `parseSections` 给出的行号
 *      必须与**原始文件**一致（早先剥注释不保留换行，整体前移，点 A 改 B）。
 *   2. `_editLineAt` 的 `expect` 内容比对生效：文件被别处改过时拒绝写入。
 *   3. `updateDoc` 与 `readDoc` 对称地拒绝 `..` 越界路径。
 *
 * 跑法：node verify-editlines.mjs
 */
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForeverStore } from '../lib/store.js';
import { contractItemsOf, parseSections } from '../lib/model.js';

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

const dir = await mkdtemp(join(tmpdir(), 'forever-lines-'));
const store = await new ForeverStore({ dir, log: () => {} }).init();
const userPath = join(dir, 'semantic', 'USER.md');
const USER = [
  '# 契约',
  '',
  '<!-- 一行一条。',
  '     多行注释 -->',
  '',
  '- 一条边界',
  '',
  '## 分组',
  '',
  '- 条目 A',
  '- 条目 B',
  '',
].join('\n');
await writeFile(userPath, USER, 'utf8');

console.log('\n【1】有注释时行号不漂');
const rawLines = USER.split(/\r?\n/);
const items = await store.listContractItems();
for (const it of items) {
  ok(`行号 ${it.id} → 原始第 ${it.line} 行`, rawLines[it.line]?.trim() === it.raw, it.text);
}
const secs = parseSections(USER);
const flat = secs.flatMap((s) => s.items);
ok('parseSections 的行号也同一口径', flat.every((it) => rawLines[it.line]?.trim() === it.raw));

console.log('\n【2】改 / 删落在正确的那一行');
const a = items.find((i) => i.text === '条目 A');
await store.updateContractItem(a.id, '- 条目 A 改过', a.raw);
let text = await readFile(userPath, 'utf8');
let lines = text.split(/\r?\n/);
ok('A 被改', lines[a.line] === '- 条目 A 改过');
ok('B 没被连累', lines[a.line + 1] === '- 条目 B');

const b = items.find((i) => i.text === '条目 B');
await store.deleteContractItem(b.id, b.raw);
text = await readFile(userPath, 'utf8');
ok('B 被删', !text.includes('条目 B'));
ok('A 还在', text.includes('条目 A 改过'));

console.log('\n【3】原文对不上就拒绝');
let rejected = '';
try {
  await store.updateContractItem(a.id, '- 被误改', '完全不一样的原文');
} catch (err) {
  rejected = err.message;
}
ok('expect 不匹配时抛错', rejected.includes('请刷新'), rejected);
text = await readFile(userPath, 'utf8');
ok('拒绝时没有写坏文件', text.includes('条目 A 改过'));

console.log('\n【4】路径校验读写对称');
let pathErr = '';
try {
  await store.updateDoc('../../evil.md', { title: 'x' });
} catch (err) {
  pathErr = err.message;
}
ok('updateDoc 拒绝 ..', pathErr.includes('非法路径'), pathErr);

console.log('\n【5】整篇重写前自动备份');
// 2026-11-09：钉住（`[!]`）整套删了 —— L1 现在是契约层，整层都是边界，
// 没有「少数派要额外保护」这回事。原来那条「缺一条就整单拒绝」的校验
// 也跟着删掉。但**整篇重写仍然是最危险的动作**：一次手滑就能把边界清空，
// 而且没人会发现（模型照常工作，只是某些禁令不再被念）。
// 现在换成一招更朴素的：落盘前无条件备份旧文件，给它一个能撤回的机会。
{
  const KEEP = [
    '# 契约',
    '',
    '- 旧边界一',
    '- 旧边界二',
    '',
  ].join('\n');
  await writeFile(userPath, KEEP, 'utf8');

  const res = await store.writeContract('# 契约\n\n- 新边界\n');
  ok('返回了备份路径', typeof res.backup === 'string' && res.backup !== '', res.backup);
  ok('备份文件真的存在', (await readFile(res.backup, 'utf8')) === KEEP);
  ok('新内容已落盘', (await readFile(userPath, 'utf8')).includes('新边界'));

  // 空文件不该产生备份（没有要保住的东西），也不该报错。
  await writeFile(userPath, '', 'utf8');
  const empty = await store.writeContract('# 契约\n\n- 又一条\n');
  ok('旧文件是空的时候不备份', empty.backup === null, String(empty.backup));

  // 行级操作不该产生备份：它们只动一行，本来就没有「整篇丢掉」的风险。
  const after = await store.listContractItems();
  const one = after.find((i) => i.text === '又一条');
  const upd = await store.updateContractItem(one.id, '- 又一条改过', one.raw);
  ok('行级改不备份', upd.backup === undefined);
}

console.log('\n【6】带行内注释的条目要能改能删（2026-11-26）');
{
  const WITH_NOTE = [
    '# 契约',
    '',
    '- 不许动 L0 <!-- 这条是硬边界，写在 2026-10-29 -->',
    '- 正文里带箭头的也要能看见：A --> B',
    '- [x] 别把记忆当待办 <!-- 备注 -->',
    '',
  ].join('\n');
  await writeFile(userPath, WITH_NOTE, 'utf8');

  const list = await store.listContractItems();
  const texts = list.map((i) => i.text);
  ok('带注释的条目在面板里', texts.some((t) => t.includes('不许动 L0')), JSON.stringify(texts));
  ok('面板上不带注释残渣', texts.every((t) => !t.includes('<!--') && !t.includes('硬边界')), JSON.stringify(texts));
  ok('正文含箭头 --> 的条目不再隐身', texts.some((t) => t.includes('A --> B')), JSON.stringify(texts));

  // 面板拿到的是剥过注释的 raw，用它去改带注释的那一行 —— 以前永远报「内容已变」。
  const withNote = list.find((i) => i.text.includes('不许动 L0'));
  let err = '';
  try {
    await store.updateContractItem(withNote.id, '- 不许动 L0（改过）', withNote.raw);
  } catch (e) {
    err = e.message;
  }
  ok('带注释的行按面板文本就能改', err === '', err);
  let txt = await readFile(userPath, 'utf8');
  ok('改完注释也没了（整行换成新内容）', txt.includes('- 不许动 L0（改过）') && !txt.includes('硬边界'), txt);

  // 删除同样要放行
  const list2 = await store.listContractItems();
  const arrow = list2.find((i) => i.text.includes('A --> B'));
  let derr = '';
  try {
    await store.deleteContractItem(arrow.id, arrow.raw);
  } catch (e) {
    derr = e.message;
  }
  ok('正文含箭头的行能删', derr === '', derr);
  txt = await readFile(userPath, 'utf8');
  ok('真的删掉了', !txt.includes('A --> B'), txt);

  // 但内容真的变了还是要拒绝 —— 这条保护不能被放宽。
  let still = '';
  try {
    await store.updateContractItem(list2[0].id, '- 乱改', '别的事情');
  } catch (e) {
    still = e.message;
  }
  ok('内容对不上照样拒绝', still.includes('请刷新'), still);
}

console.log('\n【7】`###` 也能当分组标题（和渲染器同一档）');
{
  const THREE = ['# 契约', '', '### 小分组', '', '- 条目甲', ''].join('\n');
  await writeFile(userPath, THREE, 'utf8');
  const list = await store.listContractItems();
  const jia = list.find((i) => i.text === '条目甲');
  ok('### 下面的条目归进这个分组', jia?.group === '小分组', String(jia?.group));
  ok('### 本身不被当成条目', !list.some((i) => i.text.startsWith('###')), JSON.stringify(list.map((i) => i.text)));

  const { renderContractLayer } = await import('../lib/prompt.js');
  const rendered = renderContractLayer(THREE, { contractBudget: 1200 });
  ok('渲染时 ### 是分组行', rendered.includes('### 小分组') && !rendered.includes('- ###'), rendered);
  ok('条目照常带 -', rendered.includes('- 条目甲'), rendered);
}

console.log('\n【8】预算把标题和尾注算进去');
{
  const { renderContractLayer, renderRoutes } = await import('../lib/prompt.js');
  const many = ['# 契约', '', ...Array.from({ length: 80 }, (_, i) => `- 边界第 ${i} 条，说清代价`)].join('\n');
  const budget = 400;
  const out = renderContractLayer(many, { contractBudget: budget });
  ok('契约层实际发出不超过预算', out.length <= budget, `${out.length} / ${budget}`);
  ok('契约层确实发了一部分', out.includes('- 边界第 0 条'), '');

  const routes = {
    routes: {
      词a: { rel: 'x/a.md', title: 'a', bucket: 'x' },
      词b: { rel: 'x/b.md', title: 'b', bucket: 'x' },
    },
  };
  const small = renderRoutes(routes, { l2Budget: 200, l2WordsPerDoc: 1 });
  ok('门牌实际发出不超过预算', small.length <= 200, `${small.length} / 200`);
}

console.log('\n【9】每类词数读设置里的 l2WordsPerDoc');
{
  const { renderRoutes } = await import('../lib/prompt.js');
  const routes = {
    routes: {
      甲词: { rel: 'x/a.md', title: 'a', bucket: 'x' },
      乙词: { rel: 'x/b.md', title: 'b', bucket: 'x' },
      丙词: { rel: 'x/c.md', title: 'c', bucket: 'x' },
      丁词: { rel: 'x/d.md', title: 'd', bucket: 'x' },
    },
  };
  const one = renderRoutes(routes, { l2Budget: 1800, l2WordsPerDoc: 1 });
  const four = renderRoutes(routes, { l2Budget: 1800, l2WordsPerDoc: 4 });
  const row = (s) => s.split('\n').find((l) => l.startsWith('- x')) ?? '';
  const count = (s) => row(s).split('/').length;
  ok('l2WordsPerDoc=1 → 每类只列 1 个词', count(one) === 1, row(one));
  ok('默认 4 → 列 4 个词', count(four) === 4, row(four));
  ok('调大预算能装下全部分类', four.length > one.length);
}

await rm(dir, { recursive: true, force: true });
console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
