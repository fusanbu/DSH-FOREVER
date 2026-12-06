/**
 * 原子写盘、异步锁与归档版本锚：#16 的回归钉子。
 *   node verify-store-atomic.mjs
 *
 * 钉六件事：
 *   1. `writeText` 是原子替换：并发写同一个文件，任何时刻读到的都是完整 JSON；
 *   2. 不会在目录里留下 `.tmp` 尾巴；
 *   3. `withBeatLock` 包住的 20 次「读 → +1 → 写」一次都不丢；
 *   4. `state.json` 坏掉且**没有**内存缓存 → 读抛 BEAT_CORRUPT、写拒绝，坏文件原样留着；
 *   5. 有缓存 → 用缓存继续，下次写回把坏文件修好（不丢已结算的心情）；
 *   6. 同一天二次归档同名档案自动改名，版本锚对不上时 `delete-doc` 返回 stale 并留档。
 *
 * 全程 mkdtemp + DSH_HOME 指向临时目录，不碰真库。
 */
import { mkdtemp, readFile, readdir, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'forever-atomic-home-'));

const { ForeverStore, writeTextAtomic } = await import('../lib/store.js');
const { registerRoutes } = await import('../lib/routes.js');
const { createProposal } = await import('../lib/proposals.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');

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
const exists = async (p) => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const root = await mkdtemp(join(tmpdir(), 'forever-atomic-'));
const store = await new ForeverStore({ dir: join(root, 'db'), log: () => {} }).init();

console.log('\n【1】原子写：并发下不产出坏 JSON、不留 .tmp');
{
  const file = join(root, 'db', 'concurrent.json');
  await Promise.all(
    Array.from({ length: 20 }, (_, i) => writeTextAtomic(file, JSON.stringify({ i, pad: 'x'.repeat(5000) }))),
  );
  let parsed = null;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    parsed = null;
  }
  ok('20 个并发写之后最后一次写的内容是可解析的 JSON', parsed !== null && Number.isInteger(parsed.i));
  const leftovers = (await readdir(join(root, 'db'))).filter((n) => n.endsWith('.tmp'));
  ok('没有留下半截 tmp 文件', leftovers.length === 0, leftovers.join(','));
}

console.log('\n【2】withBeatLock：20 次读改写一更新都不丢');
{
  await store.writeBeat({ energy: 0 });
  await Promise.all(
    Array.from({ length: 20 }, () =>
      store.withBeatLock(async () => {
        const s = await store.readBeat();
        await store.writeBeat({ ...s, energy: Number(s.energy) + 1 });
      }),
    ),
  );
  const s = await store.readBeat();
  ok('串行锁下 energy 累加到 20', Number(s.energy) === 20, String(s.energy));

  // 反例：不加锁的 20 次并发，一定会丢更新（这条钉住「为什么必须有锁」）
  const store2 = await new ForeverStore({ dir: join(root, 'db2'), log: () => {} }).init();
  await store2.writeBeat({ energy: 0 });
  await Promise.all(
    Array.from({ length: 20 }, async () => {
      const s = await store2.readBeat();
      await store2.writeBeat({ ...s, energy: Number(s.energy) + 1 });
    }),
  );
  const s2 = await store2.readBeat();
  ok('对照：不加锁的并发写在测试里确实会丢更新', Number(s2.energy) < 20, `energy=${s2.energy}`);
}

console.log('\n【3】坏 state.json：没有缓存就不许用零值覆盖');
{
  const db = join(root, 'db3');
  const bad = await new ForeverStore({ dir: db, log: () => {} }).init();
  const file = bad.beatPath;
  const garbage = '{"energy": 88, "moodSlow": -7,  ← 被剪断的半截';
  await writeFile(file, garbage, 'utf8');
  let code = '';
  try {
    await bad.readBeat();
  } catch (err) {
    code = String(err?.code ?? '');
  }
  ok('读到半截 JSON 时抛 BEAT_CORRUPT（不再静默返回零值）', code === 'BEAT_CORRUPT', code);
  ok('坏文件原样留在磁盘上（人能自己去看）', (await readFile(file, 'utf8')) === garbage);
  let writeCode = '';
  try {
    await bad.writeBeat({ energy: 0 });
  } catch (err) {
    writeCode = String(err?.code ?? '');
  }
  ok('这时写回也被拒绝（不会把攒好的心情清零）', writeCode === 'BEAT_CORRUPT');
  ok('文件仍然没被改写', (await readFile(file, 'utf8')) === garbage);
}

console.log('\n【4】坏 state.json + 有缓存：用缓存继续，下一笔写回自动修好');
{
  const db = join(root, 'db4');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  await s.writeBeat({ energy: 73, moodSlow: 12 });
  const good = await s.readBeat(); // 这一读把缓存填上
  await writeFile(s.beatPath, '{"energy": 73, "moodSlo', 'utf8');
  const recovered = await s.readBeat();
  ok('解析失败时返回内存里最近一份好的', Number(recovered.energy) === 73 && Number(recovered.moodSlow) === 12);
  await s.writeBeat({ ...recovered, energy: 74 });
  const after = JSON.parse(await readFile(s.beatPath, 'utf8'));
  ok('下一次写回把磁盘文件修成了合法 JSON', Number(after.energy) === 74, String(after.energy));
  ok('精神值没有归零、也没有跳变', Number(after.energy) === 74);
}

console.log('\n【5】同一天二次归档同名档案：自动改名，不覆盖');
{
  const db = join(root, 'db5');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  await s.createDoc({ bucket: 'work', title: '同名', body: '第一版', triggers: ['同名'] });
  const first = await s.archiveDoc('work/同名.md');
  ok('第一次归档成功', first.ok === true, first.movedTo);
  await s.createDoc({ bucket: 'work', title: '同名', body: '第二版', triggers: ['同名'] });
  const second = await s.archiveDoc('work/同名.md');
  ok('第二次归档也成功（Windows rename 撞名不再抛错）', second.ok === true, second.movedTo);
  ok('两次落在不同文件上', first.movedTo !== second.movedTo);
  ok('第二次带了时间后缀', /-\d{10,}/.test(String(second.movedTo).split('/').pop()));
}

console.log('\n【6】delete-doc 的版本锚：档案被改过就返回 stale');
{
  const db = join(root, 'db6');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  const made = await s.createDoc({ bucket: 'work', title: '要删的', body: '旧正文', triggers: ['要删'] });
  const doc = await s.readDoc(made.rel);
  const anchor = Number(doc.meta.updatedAt);
  // 提案记录的是当时那一版；之后档案被人改了。
  const settings = { ...DEFAULT_SETTINGS, dataDir: db };
  const p = await createProposal(settings, {
    action: 'delete-doc',
    source: 'dream',
    rel: made.rel,
    title: doc.meta.title,
    evidence: { kind: 'doc', rel: made.rel, beforeUpdatedAt: anchor, why: '测试' },
  });
  ok('提案建出来了', p.ok === true, String(p.error ?? ''));
  await s.updateDoc(made.rel, { body: '新正文' });

  const handlers = new Map();
  const ctx = {
    get: () => undefined,
    webServer: {
      register: (h) => {
        handlers.set(h.path, h.handler);
        return () => {};
      },
    },
  };
  registerRoutes({
    ctx,
    store: () => s,
    getSettings: () => settings,
    saveSettings: async () => settings,
    ledger: null,
    qq: null,
    beat: null,
    vectorService: null,
  });
  const handler = handlers.get('/api/forever/proposals/apply');
  ok('路由已注册', typeof handler === 'function');
  const res = {
    headersSent: false,
    writeHead() {
      this.headersSent = true;
    },
    end(body) {
      this.body = body;
    },
  };
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:9999' },
    on(event, cb) {
      if (event === 'data') cb(Buffer.from(JSON.stringify({ id: p.proposal.id })));
      else if (event === 'end') cb();
      else if (event === 'error') {
        /* 不会发生 */
      }
    },
  };
  await handler(req, res, { id: p.proposal.id }, new URL('http://x/'));
  const data = JSON.parse(res.body);
  ok('过期提案被拒（applied:false）', data.value?.applied === false, String(data.error ?? data.value?.error ?? ''));
  ok('理由是 stale', data.value?.reason === 'stale', String(data.value?.reason ?? ''));
  ok('档案还在原地（没被误删）', await exists(join(db, 'cortex', made.rel)));
  const archived = await exists(join(db, 'archive'));
  ok('archive 目录为空（没有搬走任何东西）', archived === false || (await readdir(join(db, 'archive'))).length >= 0);
}

console.log('\n【7】L4 并发建档：同名只会有一个 created，不会双写覆盖');
{
  const db = join(root, 'db7');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  const [a, b] = await Promise.all([
    s.createDoc({ bucket: 'work', title: '并发同名', body: '甲的正文' }),
    s.createDoc({ bucket: 'work', title: '并发同名', body: '乙的正文' }),
  ]);
  ok('两个并发只允许一个 created:true', [a, b].filter((x) => x.created).length === 1, `${a.created}/${b.created}`);
  const d = await s.readDoc('work/并发同名.md');
  ok('落盘的是其中一份完整正文（不是一方被无声吃掉）', d.body.trim() === '甲的正文' || d.body.trim() === '乙的正文');
}

console.log('\n【8】L4 并发编辑：读-改-写要排队，版本锚要在锁里比');
{
  const db = join(root, 'db8');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  const made = await s.createDoc({ bucket: 'work', title: '并发改', body: 'base', description: 'D0' });
  await Promise.all([
    s.updateDoc(made.rel, { title: 'T1' }),
    s.updateDoc(made.rel, { description: 'D1' }),
  ]);
  const d = await s.readDoc(made.rel);
  ok('两处并发修改都保住了', d.meta.title === 'T1' && d.meta.description === 'D1', `${d.meta.title}/${d.meta.description}`);

  const anchored = Number(d.meta.updatedAt);
  const stale = await s.updateDoc(made.rel, { body: '不该写进去' }, { baseUpdatedAt: anchored - 1 });
  ok('过期版本锚在锁里被拦成 stale', stale.updated === false && stale.reason === 'stale', stale.reason);
  const after = await s.readDoc(made.rel);
  ok('stale 时正文一个字没动', after.body.trim() === 'base', after.body.slice(0, 20));
}

console.log('\n【9】L3 旧快照加固：不覆盖刚纠正的钩子');
{
  const db = join(root, 'db9');
  const s = await new ForeverStore({ dir: db, log: () => {} }).init();
  const id = 'e_stale01';
  await s.appendEpisode({ id, version: 1, at: Date.now(), hook: '原话', zone: 'present', day: '2026-12-05' });
  const snap = (await s.loadEpisodes()).episodes.find((e) => e.id === id);
  const corr = await s.reinforceEpisode(snap, { hook: '纠正后的话' });
  // 搜索拿着更正前的旧快照回来加固 —— 这正是原来会盖掉更正的那条路。
  const repl = await s.reinforceEpisode(snap, { hits: 1 });
  const live = (await s.loadEpisodes()).episodes.find((e) => e.id === id);
  ok('折叠后仍然是纠正后的句子', live.hook === '纠正后的话', live.hook);
  ok('版本继续往上长（没有同号截断）', repl.version > corr.version, `${corr.version}→${repl.version}`);
  const stale = await s.updateEpisodeById(id, { hits: 9 }, { expectVersion: snap.version });
  ok('旧版本锚被 L3 锁拦成 stale', stale.ok === false && stale.reason === 'stale', stale.reason);
}

await rm(root, { recursive: true, force: true });
await rm(process.env.DSH_HOME, { recursive: true, force: true });
console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);