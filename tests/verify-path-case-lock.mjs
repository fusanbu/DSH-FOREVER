/**
 * Windows 大小写路径：`work/a.md` 与 `WORK/a.md` 是同一个文件，必须共用一把锁。
 *   node verify-path-case-lock.mjs
 *
 * 只折锁的 key，不改实际文件名：面板用哪种写法保存，文件还是原来那个名字。
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForeverStore, writeTextAtomic } from '../lib/store.js';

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

if (process.platform !== 'win32') {
  console.log('（非 Windows：文件名大小写敏感，这条不适用，跳过）');
  process.exit(0);
}

const dir = await mkdtemp(join(tmpdir(), 'forever-case-'));
try {
  const s = await new ForeverStore({ dir, log: () => {} }).init();
  const made = await s.createDoc({
    bucket: 'work',
    title: '大小写档案',
    description: '初始简介',
    body: '初始正文',
  });
  ok('档案建在 work/', made.rel.startsWith('work/'), made.rel);
  const file = made.rel.split('/').slice(1).join('/');
  const upperRel = `WORK/${file}`;

  // 一边用 work/a.md 改简介，一边用 WORK/a.md 改正文：同一个文件，两处都要留住。
  await Promise.all([
    s.updateDoc(`work/${file}`, { description: '面板改的简介' }),
    s.updateDoc(upperRel, { body: '另一边改的正文' }),
  ]);

  const d = await s.readDoc(made.rel);
  ok('两种写法读的是同一篇', d !== null);
  ok('简介保住了', d?.meta?.description === '面板改的简介', String(d?.meta?.description));
  ok('正文保住了', d?.body?.trim() === '另一边改的正文', String(d?.body).slice(0, 20));

  const names = await readdir(join(dir, 'cortex', 'work'));
  ok('实际文件名保持原样（没被改成大写）', names.includes(file), names.join(','));
  ok('目录里只有这一篇（没有大小写副本）', names.filter((n) => n.endsWith('.md')).length === 1, names.join(','));

  const lowerFile = join(dir, 'note.txt');
  const upperFile = join(dir, 'NOTE.txt');
  await Promise.all([
    writeTextAtomic(lowerFile, 'lower'),
    writeTextAtomic(upperFile, 'upper'),
    writeTextAtomic(lowerFile, 'final-lower'),
    writeTextAtomic(upperFile, 'final-upper'),
  ]);
  const rootNames = await readdir(dir);
  // Windows 上 `note.txt` 与 `NOTE.txt` 是同一个文件；最后落盘的写者决定磁盘上显示哪种大小写，
  // 所以只要求「只有一个文件」，不要求恰好是小写。
  ok(
    'writeTextAtomic 混合大小写并发无 EPERM 且仅留一个文件',
    rootNames.filter((n) => n.toLowerCase() === 'note.txt').length === 1,
    rootNames.join(','),
  );
  ok('没有留下 .tmp 尾巴', rootNames.every((n) => !n.endsWith('.tmp')));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
