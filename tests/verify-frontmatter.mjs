/**
 * 皮层 frontmatter 往返：#03 的回归钉子。
 *   node verify-frontmatter.mjs
 *
 * 钉四件事：
 *   1. 连续 updateDoc 不再让正文首尾空行膨胀（字节级幂等）；
 *   2. 双引号、Windows 反斜杠路径、含逗号的触发词逐字往返；
 *   3. `source` 与未知扩展键在 update 后还在；
 *   4. 正文里出现 `\n---foo` 不会被误当成 frontmatter 分界。
 *
 * 全部用 os.tmpdir() 的临时目录，不碰真实 ~/.dsh/forever。
 */
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore, slugify } from '../lib/store.js';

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

const dir = await mkdtemp(join(tmpdir(), 'forever-frontmatter-'));
const sameArray = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

try {
  const store = await new ForeverStore({ dir }).init();

  console.log('\n【1】createDoc：引号 / 反斜杠 / 逗号 / source');
  const title = '引号 "x" 与 C:\\Users\\test';
  const description = '描述里有 "双引号" 和 C:\\Users\\test';
  const triggers = ['心跳', 'a,b', 'C:\\Users\\x'];
  const tags = ['t,1', 'tag-2'];
  const body = '第一段\n\n## 小节\n反斜杠 C:\\Users\\test 与引号 "x"，逗号 , 也留着。';
  const created = await store.createDoc({
    bucket: 'work',
    title,
    description,
    triggers,
    tags,
    body,
    source: 'chat-1',
  });
  ok('建出来了', created.created === true, created.rel ?? created.reason);
  const rel = created.rel;
  const doc0 = await store.readDoc(rel);
  ok('title 逐字相等', doc0.meta.title === title, doc0.meta.title);
  ok('description 逐字相等', doc0.meta.description === description, doc0.meta.description);
  ok('triggers 逐字相等（含逗号词）', sameArray(doc0.meta.triggers, triggers), JSON.stringify(doc0.meta.triggers));
  ok('tags 逐字相等（含逗号词）', sameArray(doc0.meta.tags, tags), JSON.stringify(doc0.meta.tags));
  ok('body 逐字相等', doc0.body === body, JSON.stringify(doc0.body));
  ok('source 在', doc0.meta.source === 'chat-1', String(doc0.meta.source));

  console.log('\n【2】连续 3 次 updateDoc：正文不膨胀、内容不漂');
  const nextTriggers = ['心跳', 'a,b', 'C:\\Users\\x', '新词'];
  for (let i = 0; i < 3; i += 1) {
    const wrote = await store.updateDoc(rel, { triggers: nextTriggers });
    ok(`第 ${i + 1} 次 update 成功`, wrote.updated === true);
  }
  const doc1 = await store.readDoc(rel);
  ok('title 没漂', doc1.meta.title === title, doc1.meta.title);
  ok('description 没漂', doc1.meta.description === description, doc1.meta.description);
  ok('body 长度不变', doc1.body.length === body.length, `${body.length} → ${doc1.body.length}`);
  ok('body 逐字不变', doc1.body === body, JSON.stringify(doc1.body));
  ok('source 没丢', doc1.meta.source === 'chat-1', String(doc1.meta.source));
  ok('triggers 是新的那组', sameArray(doc1.meta.triggers, nextTriggers), JSON.stringify(doc1.meta.triggers));

  console.log('\n【3】同样的内容再写：文件字节完全不变');
  const file = join(dir, 'cortex', rel);
  const beforeBytes = await readFile(file, 'utf8');
  const again = await store.updateDoc(rel, { triggers: nextTriggers });
  const afterBytes = await readFile(file, 'utf8');
  ok('没改内容就不落盘', again.changed === false);
  ok('字节完全一样', beforeBytes === afterBytes);
  const doc2 = await store.readDoc(rel);
  ok('再读一遍 body 仍然逐字相等', doc2.body === body);

  console.log('\n【4】未知扩展键要保留');
  const raw = await readFile(file, 'utf8');
  const withCustom = raw.replace(/^---\n/, '---\ncustomKey: custom-value\n');
  await writeFile(file, withCustom, 'utf8');
  await store.updateDoc(rel, { triggers: ['心跳'] });
  const doc3 = await store.readDoc(rel);
  ok('customKey 还在', doc3.meta.customKey === 'custom-value', String(doc3.meta.customKey));
  ok('source 还在', doc3.meta.source === 'chat-1', String(doc3.meta.source));

  console.log('\n【5】正文里的 ---foo 不是分界');
  const trickyBody = '第一行\n---not-a-separator\n第三行';
  const trickyTitle = '正文里带分隔线';
  const tricky = await store.createDoc({ bucket: 'work', title: trickyTitle, triggers: ['怪正文'], body: trickyBody });
  const trickyDoc = await store.readDoc(tricky.rel);
  ok('整段正文都在', trickyDoc.body === trickyBody, JSON.stringify(trickyDoc.body));
  ok('标题没被截断', trickyDoc.meta.title === trickyTitle, trickyDoc.meta.title);

  console.log('\n【6】手写的旧格式也认（单引号 / 裸数组）');
  const legacyRel = `work/${slugify('手写档案')}.md`;
  await writeFile(
    join(dir, 'cortex', legacyRel),
    ["---", "title: '手写档案'", 'triggers: [心跳, 旧的]', 'source: manual', '---', '', '旧正文', ''].join('\n'),
    'utf8',
  );
  const legacy = await store.readDoc(legacyRel);
  ok('单引号标题', legacy.meta.title === '手写档案', legacy.meta.title);
  ok('裸数组触发词', sameArray(legacy.meta.triggers, ['心跳', '旧的']), JSON.stringify(legacy.meta.triggers));
  ok('旧正文', legacy.body === '旧正文', JSON.stringify(legacy.body));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);