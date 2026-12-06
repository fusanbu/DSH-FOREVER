/**
 * 设置的「家」：引导指针、两段式加载、改 dataDir 时的搬家。
 *
 * ── 为什么单独抽一个文件（2026-11-26）──
 *
 * 设置文件本身住在 `dataDir` 里，而「dataDir 是哪儿」又只能从设置文件里读。
 * 这是个先有鸡还是先有蛋的环，以前靠「读之前先算一次目录」绕过去了 ——
 * 代价是改过 dataDir 之后：设置写进新目录、默认目录一个字线索都没留，
 * 重启读回默认值；而 store 又用读文件**之前**算好的旧目录初始化，
 * 于是 L1~L4 写旧处、草稿/提案写新处，两边各自都能跑，合起来才是「记忆少了一半」。
 *
 * 现在的解法只有一条：**搬家时在默认目录留一条指针**（只含 dataDir），
 * 重启先读指针、再读真目录里的完整设置。
 *
 * 另一条铁律：**任何时刻只有一份完整设置**。指针是唯一的例外，
 * 而它只有一个字段 —— 哪天它和完整设置说法不一致，指针不算数，
 * 因为完整设置才是主人在面板上改的那一份。
 */
import { existsSync } from 'node:fs';
import { readFile as readFileAsync, mkdir as mkdirAsync } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { dataDirOf } from './model.js';
// 设置也是「读一次、写一次」的真相源：写到一半崩了会被下次启动读成默认值，
// 于是自动写盘一律走原子替换（2026-11-26 #16）。
import { writeTextAtomic } from './store.js';

/** 当前生效设置对应的设置文件位置。 */
export function settingsPathOf(settings) {
  const dir = dataDirOf(settings);
  return { dir, file: join(dir, 'settings.json') };
}

/**
 * 引导指针的落点：**永远是默认数据目录**（`$DSH_HOME/forever`），
 * 哪怕 `dataDir` 已经搬到别处。`$DSH_HOME` 变了它跟着变 ——
 * 换一个 DSH_HOME 就是另一台机器，不该继承上一条指针。
 */
export function bootstrapSettingsPath() {
  const dir = dataDirOf({});
  return { dir, file: join(dir, 'settings.json') };
}

/**
 * 两段式读设置。
 *
 * 第一段：默认目录的 `settings.json` —— 要么是首次启动的全量设置，
 *        要么是搬家后留下的指针（只有 `dataDir`）。
 * 第二段：指针指向的目录里的完整设置。
 *
 * `scoped` 里的 `dataDir` **一律忽略**：指针才是「家在哪儿」的唯一来源。
 * 不忽略的话，一个过期的 `dataDir: ''` 就能让启动在两个目录之间来回跳，
 * 而每一次都「看起来读到了设置」。
 *
 * @returns {Promise<{settings: object, readBack: object, bootDir: string, activeDir: string, pointer: boolean}>}
 */
export async function loadSettingsChain({
  base = {},
  sanitize = (value) => value,
  readFile = readFileAsync,
  warn = () => {},
} = {}) {
  const boot = bootstrapSettingsPath();
  let readBack = {};
  try {
    readBack = JSON.parse(await readFile(boot.file, 'utf8'));
  } catch {
    /* 没有设置文件 = 首次启动，用默认值 */
  }
  let settings = { ...base, ...sanitize(readBack) };
  const pointerDir = dataDirOf(settings);
  const pointer = pointerDir !== boot.dir;

  if (pointer) {
    try {
      const scoped = JSON.parse(await readFile(join(pointerDir, 'settings.json'), 'utf8'));
      const { dataDir: _ignored, ...rest } = scoped ?? {};
      readBack = { ...readBack, ...rest };
      settings = { ...settings, ...sanitize(rest) };
    } catch {
      // 指针在、目标文件不在：多半是搬了一半 / 手工删了。
      // 用指针 + 默认值启动 —— 至少面板还能打开，能看见自己的设置。
      warn(`数据目录 ${pointerDir} 里没有可读的 settings.json，按默认值启动`);
    }
  }

  return { settings, readBack, bootDir: boot.dir, activeDir: dataDirOf(settings), pointer };
}

/**
 * 落盘：指针 + 完整设置。
 *
 * 顺序是**先指针、后完整设置**。中途崩掉时最坏是「指针指向新目录、
 * 新目录里还没有完整设置」—— 启动退回默认值；反过来则会留下两份
 * 说法不同的完整设置，那才是修不回来的那种坏。
 */
export async function writeSettingsFiles(
  settings,
  { writeFile = writeTextAtomic, mkdir = mkdirAsync } = {},
) {
  const { dir, file } = settingsPathOf(settings);
  const boot = bootstrapSettingsPath();
  const pointer = dir !== boot.dir;
  if (pointer) {
    await mkdir(boot.dir, { recursive: true });
    await writeFile(boot.file, `${JSON.stringify({ dataDir: settings.dataDir ?? '' }, null, 2)}\n`, 'utf8');
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  return { dir, file, pointer };
}

/**
 * 整棵目录复制。不用 `fs.cp`：它在不同 Node 版本上对「目标已存在」的处理
 * 不一致（合并 / 抛错都出现过），而这件事宁可二十行写清楚。
 */
export async function copyTree(src, dst) {
  const { readdir, mkdir, copyFile } = await import('node:fs/promises');
  await mkdir(dst, { recursive: true });
  const walk = async (rel) => {
    const ents = await readdir(join(src, rel), { withFileTypes: true });
    for (const ent of ents) {
      const r = rel ? join(rel, ent.name) : ent.name;
      if (ent.isDirectory()) {
        await mkdir(join(dst, r), { recursive: true });
        await walk(r);
      } else if (ent.isFile()) {
        await copyFile(join(src, r), join(dst, r));
      }
    }
  };
  await walk('');
}

/**
 * 换数据目录时该不该搬、搬什么。返回 `true` = 可以切过去。
 *
 *   · 目标已有 `cortex/` 或 `semantic/` → **接上**那套现成档案（不复制、不覆盖）；
 *   · 旧目录压根不存在                 → 直接切（没东西可搬）；
 *   · 父 / 子目录                      → 拒绝（会一边走一边写自己）；
 *   · 其它                             → 整棵复制过去。
 */
export async function migrateDataDir(
  fromDir,
  toDir,
  { exists = existsSync, copy = copyTree, warn = () => {}, log = () => {} } = {},
) {
  if (!fromDir || !toDir) return true;
  const a = resolve(fromDir);
  const b = resolve(toDir);
  if (a === b) return true;
  if (b.startsWith(a + sep) || a.startsWith(b + sep)) {
    warn(`数据目录不能是原目录的父/子目录：${fromDir} → ${toDir}`);
    return false;
  }
  if (exists(join(b, 'cortex')) || exists(join(b, 'semantic'))) return true;
  if (!exists(a)) return true;
  try {
    await copy(a, b);
    log(`数据目录已搬家：${a} → ${b}`);
    return true;
  } catch (err) {
    warn(`数据目录搬家失败：${err?.message ?? err}`);
    return false;
  }
}