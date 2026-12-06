/**
 * 标题与路径的安全边界：#26 的回归钉子。
 *   node verify-path-safety.mjs
 *
 * 钉六件事：
 *   1. `slugify` 把连续点号折掉（`v1..v2` 不再变成带上级目录符的死档案）；
 *   2. 按码点截断，不劈碎 Emoji 的代理对；
 *   3. Windows 保留设备名加前缀（`CON` / `NUL` 这类永远建不成文件）；
 *   4. `sanitizeBucketName` 同样的判据，且仍然允许中文；
 *   5. 路径越界统一用 `resolve` 包含关系判，`..` 写法一律拒绝；
 *   6. `~\x` 这种 Windows 写法能被 `expandHome` 和设置白名单认出来。
 *
 * 全程 mkdtemp + DSH_HOME 指向临时目录，不碰真库。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'forever-path-home-'));

const { ForeverStore, slugify, sanitizeBucketName } = await import('../lib/store.js');
const { expandHome } = await import('../lib/model.js');
const { sanitizePatch } = await import('../index.js');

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

console.log('\n【1】slugify：连续点号与首尾点号');
{
  ok('v1..v2 → v1-v2', slugify('v1..v2') === 'v1-v2', slugify('v1..v2'));
  ok('三个点也折成一个横线', slugify('a...b') === 'a-b', slugify('a...b'));
  ok('首尾的点被去掉', slugify('..名字..') === '名字', slugify('..名字..'));
  ok('全是点时得到空串（由调用方兜成 doc-xxx）', slugify('...') === '', `[${slugify('...')}]`);
  ok('正常标题不受影响', slugify('量子 纠缠 笔记') === '量子-纠缠-笔记', slugify('量子 纠缠 笔记'));
}

console.log('\n【2】slugify：截断不劈碎 Emoji');
{
  const many = '😀'.repeat(80);
  const s = slugify(many);
  ok('截断到 60 个码点', [...s].length === 60, `码点 ${[...s].length}`);
  // 劈碎的代理对会留下孤立的 0xD800~0xDBFF（高位）或 0xDC00~0xDFFF（低位）。
  const hasLone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
  ok('没有留下半个 Emoji（孤立代理项）', !hasLone, JSON.stringify(s.slice(-4)));
}

console.log('\n【3】slugify：Windows 保留设备名');
{
  for (const name of ['CON', 'nul', 'com1', 'LPT9']) {
    const s = slugify(name);
    ok(`${name} 加了前缀`, s === `_${name}`, s);
  }
  ok('含保留名的普通词不会被误伤', slugify('console 用法') === 'console-用法', slugify('console 用法'));
}

console.log('\n【4】sanitizeBucketName');
{
  ok('中文照旧允许', sanitizeBucketName('对话') === '对话');
  ok('保留设备名加前缀', sanitizeBucketName('con') === '_con', sanitizeBucketName('con'));
  ok('路径分隔符被删掉', sanitizeBucketName('a/b') === 'ab', sanitizeBucketName('a/b'));
  let threw = false;
  try {
    sanitizeBucketName('..');
  } catch {
    threw = true;
  }
  ok('`..` 直接拒绝', threw);
  threw = false;
  try {
    sanitizeBucketName('x'.repeat(40));
  } catch {
    threw = true;
  }
  ok('超过 32 个码点拒绝', threw);
}

console.log('\n【5】档案路径：`v1..v2` 能存能读能改能搬，越界一律拒绝');
{
  const root = await mkdtemp(join(tmpdir(), 'forever-path-db-'));
  const store = await new ForeverStore({ dir: root, log: () => {} }).init();
  const created = await store.createDoc({ bucket: 'work', title: 'v1..v2 兼容说明', body: '正文' });
  ok('建档成功', created.created === true, created.rel);
  ok('文件名里的连续点已经被折掉', created.rel.endsWith('v1-v2-兼容说明.md'), created.rel);

  const read = await store.readDoc(created.rel);
  ok('读得回来', read !== null && read.body.trim() === '正文');

  const updated = await store.updateDoc(created.rel, { body: '正文改过' });
  ok('改得动', updated.updated === true && updated.changed === true);

  const moved = await store.archiveDoc(created.rel, { reason: '测试' });
  ok('删得掉（搬进 archive）', moved.ok === true, moved.movedTo);

  const empty = await store.createDoc({ bucket: 'work', title: '...', body: '全是点' });
  ok('标题全是点也能建（兜成 doc- 开头的名字）', empty.created === true && /\/doc-/.test(empty.rel), empty.rel);

  const reserved = await store.createDoc({ bucket: 'work', title: 'NUL', body: '设备名' });
  ok('NUL 被加前缀写成普通文件', reserved.created === true && reserved.rel.endsWith('_NUL.md'), reserved.rel);

  const attacks = ['../../外面.md', 'work/../../外面.md', '/绝对路径.md', 'C:/x.md', ''];
  const blocked = [];
  for (const rel of attacks) {
    try {
      await store.readDoc(rel);
      blocked.push(`${rel} 没被拦`);
    } catch {
      /* 应该抛 */
    }
  }
  ok('五种越界写法全部被拒', blocked.length === 0, blocked.join(' / '));

  let threw = false;
  try {
    await store.readDoc('work/子目录/../../../escape.md');
  } catch {
    threw = true;
  }
  ok('中间夹 `..` 的深路径也被拒', threw);
}

console.log('\n【6】提案里的 rel：`v1..v2` 能过，`..` 段不能过');
{
  const { createProposal } = await import('../lib/proposals.js');
  const { DEFAULT_SETTINGS } = await import('../lib/model.js');
  const dbRoot = await mkdtemp(join(tmpdir(), 'forever-path-propose-'));
  const settings = { ...DEFAULT_SETTINGS, dataDir: join(dbRoot, 'forever') };
  const base = { action: 'update', source: 'draft', draftIds: ['d_1'], title: 'v1..v2 那篇', body: '正文' };

  const legal = await createProposal(settings, { ...base, rel: 'work/v1..v2 升级说明.md' });
  ok('文件名里带 `..` 的合法 rel 不被当成越界', legal.ok === true, legal.error ?? legal.id);

  const traversal = await createProposal(settings, { ...base, rel: 'work/../../外面.md' });
  ok('真的越界（`..` 段）被拒', traversal.ok !== true, traversal.error);

  const absolute = await createProposal(settings, { ...base, rel: 'C:/System/x.md' });
  ok('盘符绝对路径被拒', absolute.ok !== true, absolute.error);

  const viaCleanup = await createProposal(settings, {
    ...base,
    action: 'merge',
    rel: 'work/主篇.md',
    cleanup: [{ rel: 'work/../副篇.md' }],
  });
  ok('合并清单里的越界 rel 也被拒', viaCleanup.ok !== true, viaCleanup.error);
}

console.log('\n【7】`~\\` 写法：expandHome 与设置白名单');
{
  const home = String(process.env.USERPROFILE || process.env.HOME || '');
  const expanded = expandHome('~\\记忆库');
  ok('expandHome 认 `~\\`', !expanded.startsWith('~') && home !== '' && expanded.startsWith(home), expanded);
  ok('expandHome 认 `~/`', !expandHome('~/x').startsWith('~'));
  ok('不认识的相对路径原样返回', expandHome('相对/路径') === '相对/路径');

  const accepted = sanitizePatch({ dataDir: '~\\记忆库', qqInstallDir: '~\\napcat', qqWorkspacePath: '~\\ws' });
  ok('dataDir 接受 `~\\`', accepted.dataDir === '~\\记忆库', String(accepted.dataDir));
  ok('qqInstallDir 接受 `~\\`', accepted.qqInstallDir === '~\\napcat', String(accepted.qqInstallDir));
  ok('qqWorkspacePath 接受 `~\\`', accepted.qqWorkspacePath === '~\\ws', String(accepted.qqWorkspacePath));

  const rejected = sanitizePatch({ dataDir: 'relative/dir' });
  ok('相对路径的 dataDir 仍然被丢弃', rejected.dataDir === undefined, String(rejected.dataDir));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);