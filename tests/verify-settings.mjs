/**
 * 设置落盘与「数据目录搬家」：#07 的回归钉子。
 *   node verify-settings.mjs
 *
 * 钉五件事：
 *   1. 面板上那六个开关（模糊 / 认狠话 / 预取 / 预算 / 在场闸 / 睡多久）过一遍
 *      `sanitizePatch` 不会被吃掉 —— 以前它们**全部**被静默丢弃；
 *   2. `DEFAULT_SETTINGS` 里每一个键都能原样穿过白名单（漏一个就是一次静默失忆）；
 *   3. 搬家后默认目录里留的是**只有 dataDir 的指针**，完整设置只有一份；
 *   4. 「重启」时两段式加载能顺着指针找回新目录，且新目录里的旧 `dataDir` 覆盖不了指针；
 *   5. 真跑一遍 `apply()`：切目录后 store 真的搬过去了（临时文件 + 注入的东西都在新根上）。
 *
 * 全程用 os.tmpdir()，`DSH_HOME` 也指向临时目录 —— 不碰真实 ~/.dsh/forever。
 */
import { mkdtemp, readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_SETTINGS, dataDirOf } from '../lib/model.js';
import { sanitizePatch, apply } from '../index.js';
import {
  bootstrapSettingsPath,
  settingsPathOf,
  loadSettingsChain,
  writeSettingsFiles,
  migrateDataDir,
} from '../lib/settings-home.js';
import { ForeverStore } from '../lib/store.js';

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
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 4000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return true;
    await sleep(25);
  }
  return false;
};

const root = await mkdtemp(join(tmpdir(), 'forever-settings-'));
const prevHome = process.env.DSH_HOME;
process.env.DSH_HOME = join(root, 'home');
const defDir = () => join(root, 'home', 'forever');

try {
  // ── 1. 六个开关 ────────────────────────────────────────────────────
  console.log('\n【1】sanitizePatch 认得这六个开关');
  const patch = {
    fuzzEnabled: false,
    beatStrongNegative: true,
    prefetchEnabled: false,
    personBudget: 1500,
    beatSleepAskPresentMin: 45,
    beatSleepHours: 6.5,
  };
  const kept = sanitizePatch(patch);
  ok('fuzzEnabled 保留', kept.fuzzEnabled === false, String(kept.fuzzEnabled));
  ok('beatStrongNegative 保留', kept.beatStrongNegative === true, String(kept.beatStrongNegative));
  ok('prefetchEnabled 保留', kept.prefetchEnabled === false, String(kept.prefetchEnabled));
  ok('personBudget 保留', kept.personBudget === 1500, String(kept.personBudget));
  ok('beatSleepAskPresentMin 保留', kept.beatSleepAskPresentMin === 45, String(kept.beatSleepAskPresentMin));
  ok('beatSleepHours 保留', kept.beatSleepHours === 6.5, String(kept.beatSleepHours));

  console.log('\n【2】边界值被夹住，脏值被丢掉');
  const clamped = sanitizePatch({ personBudget: 1, beatSleepAskPresentMin: 99999, beatSleepHours: 100 });
  ok('personBudget 下限 100', clamped.personBudget === 100, String(clamped.personBudget));
  ok('beatSleepAskPresentMin 上限 1440', clamped.beatSleepAskPresentMin === 1440, String(clamped.beatSleepAskPresentMin));
  ok('beatSleepHours 上限 24', clamped.beatSleepHours === 24, String(clamped.beatSleepHours));
  const dirty = sanitizePatch({ fuzzEnabled: 'no', beatSleepHours: 'abc' });
  ok('非布尔开关被丢掉', !('fuzzEnabled' in dirty));
  ok('非数字时长被丢掉', !('beatSleepHours' in dirty));

  console.log('\n【3】DEFAULT_SETTINGS 每个键都能穿过白名单');
  const allKeys = Object.keys(DEFAULT_SETTINGS);
  const survived = sanitizePatch({ ...DEFAULT_SETTINGS });
  const dropped = allKeys.filter((k) => !(k in survived));
  ok('零丢失', dropped.length === 0, dropped.length ? dropped.join(', ') : `${allKeys.length} 个键全在`);

  // ── 4. 首次启动：完整设置落在默认目录 ──────────────────────────────
  console.log('\n【4】首次启动 → 默认目录里是完整设置');
  const base = { ...DEFAULT_SETTINGS, dataDir: '', fuzzEnabled: false };
  const first = await loadSettingsChain({ base, sanitize: sanitizePatch });
  ok('没有指针时 activeDir = 默认目录', first.activeDir === dataDirOf({}), first.activeDir);
  ok('pointer=false', first.pointer === false);
  await writeSettingsFiles(base);
  const defFile = join(defDir(), 'settings.json');
  const defWritten = await readJson(defFile);
  ok('默认目录写的是完整设置', Object.keys(defWritten).length > 50, `${Object.keys(defWritten).length} 个键`);
  ok('fuzzEnabled 落盘', defWritten.fuzzEnabled === false);

  // ── 5. 搬家：指针 + 新目录完整设置 ────────────────────────────────
  console.log('\n【5】改 dataDir → 默认目录只留指针');
  const customA = join(root, 'forever-A');
  await mkdir(join(customA, 'cortex', 'work'), { recursive: true });
  await writeFile(join(customA, 'cortex', 'work', '搬家样本.md'), '---\ntitle: 搬家样本\n---\n\n正文\n', 'utf8');

  const moved = await migrateDataDir(defDir(), customA, {});
  ok('目标已是一套库 → 接上、不覆盖', moved === true);
  ok('原有档案没被改动', await exists(join(customA, 'cortex', 'work', '搬家样本.md')));

  const next = { ...base, dataDir: customA, fuzzEnabled: false, beatStrongNegative: true };
  const wrote = await writeSettingsFiles(next);
  ok('写入点在新目录', wrote.dir === customA, wrote.dir);
  const pointer = await readJson(join(defDir(), 'settings.json'));
  ok('默认目录只剩 dataDir 一个键', Object.keys(pointer).length === 1, JSON.stringify(Object.keys(pointer)));
  ok('指针指向新目录', pointer.dataDir === customA, pointer.dataDir);
  const fullNew = await readJson(join(customA, 'settings.json'));
  ok('新目录里是完整设置', fullNew.fuzzEnabled === false && fullNew.beatStrongNegative === true);
  ok('新目录里有 dataDir 自己', fullNew.dataDir === customA, String(fullNew.dataDir));

  // ── 6. 模拟重启 ───────────────────────────────────────────────────
  console.log('\n【6】模拟重启：顺着指针找回新目录');
  const restart = await loadSettingsChain({ base: { ...DEFAULT_SETTINGS }, sanitize: sanitizePatch });
  ok('activeDir 是新目录', restart.activeDir === customA, restart.activeDir);
  ok('pointer=true', restart.pointer === true);
  ok('设置值跟着搬过去', restart.settings.fuzzEnabled === false && restart.settings.beatStrongNegative === true);
  ok('store 会用新目录初始化', dataDirOf(restart.settings) === customA);

  console.log('\n【7】新目录里的 dataDir 覆盖不了指针');
  await writeFile(
    join(customA, 'settings.json'),
    `${JSON.stringify({ ...next, dataDir: '' }, null, 2)}\n`,
    'utf8',
  );
  const stubborn = await loadSettingsChain({ base: { ...DEFAULT_SETTINGS }, sanitize: sanitizePatch });
  ok('仍然用指针指的目录', stubborn.activeDir === customA, stubborn.activeDir);
  ok('settings.dataDir 也跟着指针', stubborn.settings.dataDir === customA, String(stubborn.settings.dataDir));
  await writeSettingsFiles(next); // 复原，别影响下一段

  // ── 8. 搬家规则 ───────────────────────────────────────────────────
  console.log('\n【8】搬家规则：空目录复制 / 父子目录拒绝');
  const from = join(root, 'forever-from');
  await mkdir(join(from, 'cortex', 'work'), { recursive: true });
  await writeFile(join(from, 'cortex', 'work', '旧档案.md'), '旧内容', 'utf8');
  const to = join(root, 'forever-to');
  const copied = await migrateDataDir(from, to, {});
  ok('空目标 → 复制成功', copied === true);
  const copiedBody = await readFile(join(to, 'cortex', 'work', '旧档案.md'), 'utf8').catch(() => null);
  ok('档案内容到位', copiedBody === '旧内容', String(copiedBody));

  const childOfFrom = join(from, 'sub');
  const refusedChild = await migrateDataDir(from, childOfFrom, {});
  ok('目标是子目录 → 拒绝', refusedChild === false);
  const parentOfFrom = root;
  const refusedParent = await migrateDataDir(from, parentOfFrom, {});
  ok('目标是父目录 → 拒绝', refusedParent === false);

  // ── 9. 端到端：真跑 apply() ───────────────────────────────────────
  console.log('\n【9】端到端：apply() 起在自定义目录 + 面板切目录');
  process.env.DSH_HOME = join(root, 'home2');
  const boot2 = bootstrapSettingsPath();
  const dataB = join(root, 'live-B');
  const dataC = join(root, 'live-C');
  const handlers = new Map();
  const logs = [];
  const warns = [];
  const ctx = {
    logger: { info: (m) => logs.push(m), warn: (m) => warns.push(m) },
    effect(fn) {
      const d = fn();
      return typeof d === 'function' ? d : undefined;
    },
    on() {
      return () => {};
    },
    get() {
      return undefined;
    },
    systemPrompt: { section: () => ({ dispose() {} }), context: () => ({ dispose() {} }) },
    tools: { register: () => () => {}, guard: () => () => {} },
    webServer: {
      register: (r) => {
        handlers.set(r.path, r.handler);
        return () => {};
      },
    },
  };
  apply(ctx, { dataDir: dataB, qqEnabled: false, beatEnabled: false, vectorEnabled: false });
  const started = await waitFor(() => exists(join(dataB, 'index', 'triggers.json')));
  ok('store 起在 dataDir 指定的目录', started, dataB);
  ok('L1 建在自定义目录', await exists(join(dataB, 'semantic', 'USER.md')));
  ok('默认目录没有被当成数据根（没有 cortex）', !(await exists(join(boot2.dir, 'cortex'))));
  ok('设置了路由处理器', handlers.has('/api/forever/config'));

  // 先在 B 里写一篇档案，等下切目录时要被搬走
  const storeB = await new ForeverStore({ dir: dataB }).init();
  const doc = await storeB.createDoc({ bucket: 'work', title: '搬家样本 B', triggers: ['搬家样本'], body: '正文' });
  ok('B 目录建了一篇档案', doc.created === true, doc.rel ?? doc.reason);

  const post = (path, body) =>
    new Promise((resolve, reject) => {
      const chunks = [Buffer.from(JSON.stringify(body))];
      const req = {
        method: 'POST',
        url: path,
        headers: { host: '127.0.0.1:6318', origin: '', 'content-type': 'application/json' },
        on(event, cb) {
          if (event === 'data') setImmediate(() => cb(chunks[0]));
          if (event === 'end') setImmediate(cb);
          return req;
        },
        destroy() {},
      };
      let payload = '';
      const res = {
        headersSent: false,
        writeHead() {
          this.headersSent = true;
        },
        end(text) {
          payload = text;
          try {
            resolve(JSON.parse(text || '{}'));
          } catch (err) {
            reject(err);
          }
        },
      };
      handlers.get(path)(req, res).catch(reject);
    });

  const saveReply = await post('/api/forever/config', {
    patch: { dataDir: dataC, fuzzEnabled: false, beatStrongNegative: true, prefetchEnabled: false },
  });
  ok('保存设置成功', saveReply.ok === true, JSON.stringify(saveReply).slice(0, 160));
  ok('返回值里的 dataDir 是新目录', saveReply.value?.dataDir === dataC, String(saveReply.value?.dataDir));
  ok('开关跟着存进内存', saveReply.value?.fuzzEnabled === false && saveReply.value?.prefetchEnabled === false);

  const movedOver = await waitFor(() => exists(join(dataC, 'index', 'triggers.json')));
  ok('store 已重建在新目录', movedOver, join(dataC, 'index', 'triggers.json'));
  ok('档案整棵搬了过去', await exists(join(dataC, 'cortex', doc.rel)));
  ok('迁移连同原目录的 settings.json 一起复制', await exists(join(dataC, 'settings.json')));
  const pointer2 = await readJson(join(boot2.dir, 'settings.json')).catch(() => ({}));
  ok('默认目录留了指针', pointer2.dataDir === dataC, String(pointer2.dataDir));

  const restart2 = await loadSettingsChain({ base: { ...DEFAULT_SETTINGS }, sanitize: sanitizePatch });
  ok('重启后定位到 live-C', restart2.activeDir === dataC, restart2.activeDir);
  ok('重启后开关仍生效', restart2.settings.fuzzEnabled === false && restart2.settings.beatStrongNegative === true);
} finally {
  if (prevHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = prevHome;
  await rm(root, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);