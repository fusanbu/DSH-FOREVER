/**
 * 存储层：五层的读写。
 *
 * 铁律：
 * 1. **L3 只追加，不改行。** 再巩固 = 追加新版本（version+1、supersedes 指旧 id），
 *    读的时候按 id 折叠取最新。旧版本留在文件里，那是记忆的重写痕迹。
 * 2. **L4 每篇一个 md，frontmatter 里声明 triggers。** L2 从它聚合，不手写两份。
 * 3. **L0/L1 是给人读的 md。** 模型写 L1 时要整篇重写，所以写前先读。
 */
import { mkdir, readFile, readdir, writeFile, appendFile, stat, rm, rename, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import {
  LAYOUT,
  contractItemsOf,
  isGenericTrigger,
  localDay,
  normKey,
  parseFrontmatter,
  stripCommentsKeepLines,
} from './model.js';
import { ZONES } from './zones.js';
import { buildSupersedeIndex, mergeArchivedSupersedes, normRel } from './recall.js';

/**
 * 迁移指针的正文（去掉 HTML 注释后的两行）。
 *
 * 这是 AGENTS.md 迁移完成后**应该**长的样子；L1 页面只在「空」或「与它逐行相等」
 * 时隐藏只读分组 —— 多一行、改一个字都算用户写的规则，必须显示出来。
 */
export const GENOME_POINTER_LINES = [
  '人格已迁到 FOREVER 的 `genome/genome.md`（系统提示词常驻，只读）。',
  '这里只放 DSH 工作区指令。',
];

/**
 * AGENTS.md 是不是只剩迁移指针（或空）。
 *
 * ── 为什么从「≤2 行且含『人格已迁到』」改成全文匹配（2026-12-06）──
 *
 * 旧判据会把「第一行是迁移说明、第二行是用户新规则」也当成指针整组隐藏 ——
 * 而那个分组的用途恰恰是「规则写进了 AGENTS.md，至少让主人看得见」。
 * 少显示一条真实规则的代价，比多显示一段固定说明大得多：宁可多显示，不可漏。
 */
export function isGenomePointer(text) {
  const stripped = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (stripped === '') return true;
  const lines = stripped.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== GENOME_POINTER_LINES.length) return false;
  return lines.every((line, i) => line === GENOME_POINTER_LINES[i]);
}

/**
 * 「人格迁移过、但文件没了」——这是故障，不是新装。
 *
 * 判据要两条同时成立：
 *   · genome.md 正文为空
 *   · AGENTS.md 里还留着迁移指针（说明这台机器上人格确实搬走过）
 * 新装的 AGENTS.md 是空的/别的内容，不会命中；所以向导不会被误挡，也不会误报。
 */
export function genomeMissingState(genome, agents) {
  const empty = String(genome?.text ?? '').trim() === '';
  return empty && agents?.migrated === true && agents?.isPointer === true;
}

/** 缺失时顶在 system 里的那句 —— 模型必须看见人格丢了，而不是照常演。 */
export const GENOME_MISSING_NOTICE =
  '【L0 人格缺失】genome/genome.md 不存在或为空，但 AGENTS.md 里还留着迁移指针 —— '
  + '说明人格文件被删除或清空了。请立刻提醒主人检查，不要假装自己有三层人格设定。';

/** 读文件，不存在返回 null（不抛）。 */
export async function readText(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/** 文件存在吗（不抛）。 */
async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * 收尾：压掉连续空行、去尾空白、补一个换行。
 * 空行也占注入预算，删完一条常留下三个空行，得收掉。
 * L0 与 L1 的每条写入路径都走它，避免两边规则漂移。
 */
function tidyLines(lines) {
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n';
}

/** 同目录临时文件名：pid + 时间 + 随机段，避免两个写者撞同一个 tmp。 */
function tmpNameOf(path) {
  const nonce = `${process.pid.toString(36)}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
  return `${path}.${nonce}.tmp`;
}

/**
 * Windows 上换个名字覆盖正在被别人读的文件，会偶发 EPERM/EBUSY。
 * 退避重试三次（10/25/50ms）—— 这不是错误，是另一个进程手里正好开着句柄。
 * 其它错误（磁盘满、权限）不重试，直接抛。
 */
async function renameOverwrite(from, to) {
  let last = null;
  for (let i = 0; i < 3; i += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      last = err;
      const code = err?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      await new Promise((r) => setTimeout(r, 10 * (2 ** i)));
    }
  }
  throw last ?? new Error('rename 失败');
}

/**
 * 原子写：先写同目录 `.tmp`，再 rename 覆盖。
 *
 * ── 为什么必须这样做（2026-11-26 #16）──
 *
 * 原来的 `writeFile` 是**截断后重写**：文件先变成 0 字节，再一行行长回去。
 * 这中间任何一次读（心跳每 5 秒读一次 state.json）都会读到半截 JSON ——
 * 解析失败后旧代码返回全零默认值，接着被 `writeBeat` 写回磁盘，
 * 攒了几天的精神与慢轴心情当场清零。断电/强杀进程也会留下同样的半截文件。
 *
 * rename 在同一个卷上是原子的：读者要么看到旧内容，要么看到新内容，
 * 永远看不到「一半」。
 */
/**
 * 同一个文件的写必须排队。
 *
 * ── 为什么光有 rename 还不够（2026-11-26 实测）──
 *
 * Windows 上两个 rename 同时抢同一个目标文件名，后来那个会拿到 EPERM ——
 * 退避重试能救大多数，但 20 个并发写在同一个几十毫秒窗口里互相踩，
 * 重试三次也躲不开。于是「原子写」变成了「原子写，但并发时会炸」。
 *
 * 排队只锁「写 tmp + rename」这一小段（通常 1~3ms），不会挡住任何业务逻辑：
 * 读者照旧随时能读到完整文件，只是同路径的写者一个接一个。
 */
const writeChains = new Map();

export async function writeTextAtomic(path, text) {
  const resolved = resolve(path);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const prev = writeChains.get(key) ?? Promise.resolve();
  const run = prev.then(
    () => atomicWriteNow(path, text),
    () => atomicWriteNow(path, text),
  );
  const tail = run.catch(() => {});
  writeChains.set(key, tail);
  // 链尾自己收拾：没人排队了就把表里的项删掉，别让进程活久了攒一堆路径。
  tail.then(() => {
    if (writeChains.get(key) === tail) writeChains.delete(key);
  });
  return run;
}

async function atomicWriteNow(path, text) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = tmpNameOf(path);
  try {
    await writeFile(tmp, text, 'utf8');
    await renameOverwrite(tmp, path);
  } catch (err) {
    // 半截 tmp 不留在目录里：下次扫描会把它当成陌生文件。
    try {
      await unlink(tmp);
    } catch {
      /* 已经没了 */
    }
    throw err;
  }
}

/** 写文件，自动建父目录。走原子替换（见 writeTextAtomic）。 */
export async function writeText(path, text) {
  return writeTextAtomic(path, text);
}

/**
 * L4 单篇「读 → 改 → 写」锁（2026-12-05 补）。
 *
 * `writeTextAtomic` 只保证文件不会写到一半，**挡不住丢写**：
 * 两个写者同时「读整篇 → 改字段 → 整篇写回」，后写的会把先写的那次
 * 整段盖掉，而且两边都返回成功。beat / L1 / L3 都各自有串行锁，L4 一直漏着。
 *
 * 用模块级 Map（按绝对路径）而不是实例字段：同一进程里即便换了 store 实例
 * 指同一个目录，也要排在一条链上。跨进程不覆盖 —— 那需要文件锁，这套插件
 * 一直按「一个 DSH 进程一个写者」设计；原子写负责的是「读不到半截」。
 */
const docChains = new Map();

function withDocPathLock(full, fn) {
  // Windows 文件系统不分大小写：`work/a.md` 与 `WORK/a.md` 是同一个文件。
  // 锁按路径排队，key 不折叠大小写就会排成两支队伍、各自「读改写」，
  // 后写的那支照样能把前一支盖掉。**只折 key，不改实际文件名。**
  const resolved = resolve(full);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const prev = docChains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  docChains.set(key, tail);
  tail.then(() => {
    if (docChains.get(key) === tail) docChains.delete(key);
  });
  return run;
}

/** 追加一行。用于 L3 与心跳日志。 */
export async function appendLine(path, obj) {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(obj)}\n`, 'utf8');
}

/**
 * 档案 frontmatter 的固定字段。其余键（手写的扩展字段）在 update 时原样保留。
 *
 * ── 2026-11-26（#03）──
 * 写入统一走 `JSON.stringify`，读取侧 `parseFrontmatter` 再用 `JSON.parse` 还原。
 * 这样反斜杠、引号、含逗号的触发词都只经过一次编码，不会每次读写翻倍。
 */
const KNOWN_FM_KEYS = new Set([
  'title',
  'description',
  'triggers',
  'tags',
  'supersedes',
  'source',
  'status',
  'updatedAt',
]);

function toList(value) {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function fmValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => JSON.stringify(String(v ?? ''))).join(', ')}]`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return JSON.stringify(String(value ?? ''));
}

/** 正文首尾的结构空行只由这里统一加一层，避免「读一层、写两层」越滚越多。 */
function normalizeBody(body) {
  return String(body ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/** 把 meta 序列化成 frontmatter + 正文。createDoc / updateDoc 共用，保证往返幂等。 */
function serializeDoc(meta, body) {
  const lines = ['---'];
  const push = (key, value) => {
    if (value === undefined) return;
    lines.push(`${key}: ${fmValue(value)}`);
  };
  push('title', String(meta.title ?? ''));
  push('description', String(meta.description ?? ''));
  push('triggers', toList(meta.triggers).map((t) => String(t ?? '')).filter((t) => t !== ''));
  push('tags', toList(meta.tags).map((t) => String(t ?? '')).filter((t) => t !== ''));
  const supersedes = toList(meta.supersedes)
    .map((s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter((s) => s !== '');
  if (supersedes.length > 0) push('supersedes', supersedes);
  const source = String(meta.source ?? '').trim();
  if (source !== '') push('source', source);
  push('status', String(meta.status ?? 'active'));
  push('updatedAt', Number(meta.updatedAt) || Date.now());
  // 手写的扩展键：老代码 update 时按 7 字段模板重写会把它们连同 source 一起抹掉。
  for (const [key, value] of Object.entries(meta)) {
    if (KNOWN_FM_KEYS.has(key) || value === undefined) continue;
    lines.push(`${key}: ${fmValue(value)}`);
  }
  lines.push('---', '', normalizeBody(body), '');
  return lines.join('\n');
}

/** 用于判断「这次 update 到底有没有改内容」——只有 updatedAt 变不算改。 */
function fmFingerprint(meta, body) {
  return JSON.stringify({
    title: String(meta.title ?? ''),
    description: String(meta.description ?? ''),
    triggers: toList(meta.triggers).map((t) => String(t ?? '')).filter((t) => t !== ''),
    tags: toList(meta.tags).map((t) => String(t ?? '')).filter((t) => t !== ''),
    supersedes: toList(meta.supersedes)
      .map((s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter((s) => s !== ''),
    source: String(meta.source ?? '').trim(),
    status: String(meta.status ?? 'active'),
    extra: Object.keys(meta)
      .filter((k) => !KNOWN_FM_KEYS.has(k) && meta[k] !== undefined)
      .sort()
      .map((k) => [k, meta[k]]),
    body: normalizeBody(body),
  });
}

/** 递归列出目录下所有 .md 的相对路径（相对 root）。目录不存在返回 []。 */
export async function listMarkdown(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        out.push(relative(root, full).split(sep).join('/'));
      }
    }
  }
  await walk(root);
  out.sort();
  return out;
}

/**
 * 打开一个 FOREVER 存储。
 *
 * 所有路径由 `dataDir + LAYOUT` 决定，调用方只给根。**子结构不可配** —— 这是
 * 「根可配、子结构写死」的分工，避免用户把目录改成任意形状后索引全断。
 */
export class ForeverStore {
  /** @param {{dir:string, log?:(m:string)=>void}} opts */
  constructor({ dir, log }) {
    this.dir = dir;
    this.log = log ?? (() => {});
    this.ready = false;
    /**
     * 同名异步串行锁：`Map<name, Promise>`，每个名字一条链。
     *
     * 只锁「读 → 改 → 写」这一段，不锁模型调用 —— 把 60 秒的回合关进锁里，
     * 下一个心跳就只能干等，那比丢一次更新还糟。
     */
    this._locks = new Map();
    /** 最近一次读成功的 beat（解析失败时用它兜底，绝不拿零值覆盖磁盘）。 */
    this._beatCache = null;
    /** 磁盘上的 beat 坏掉、又没有任何缓存：标记一下，写回时拒绝覆盖。 */
    this._beatCorrupt = false;
    /**
     * 数据代数：本进程每写一次盘 +1。
     *
     * ── 为什么要有（2026-11-26 #24）──
     * `refreshInjection` 每 5 秒把皮层全文、海马体全部钩子、草稿数、做梦排期
     * 全读一遍 —— 一条心跳都没发生、一个字都没改，也照读。库到几百篇之后，
     * 这就是每 5 秒几 MB 的白读，而它换来的东西通常一个字都没变。
     *
     * 所以给它一个便宜的短路：**代数没变、外部 mtime 也没变，就别读**。
     * 代数只在本进程内有效，不落盘、不跨进程；人直接改文件的那一半靠 mtime 兜。
     */
    this.rev = 0;
  }

  /** 记一次「磁盘被我改了」。所有写入路径都要走到这里。 */
  _bump() {
    this.rev += 1;
  }

  /**
   * store 内部的唯一写入口：写盘 + 记代数。
   * **别再在类里直接调 `writeText`** —— 漏一次，注入缓存就会旧到下一次别的写入为止。
   */
  async _write(path, text) {
    const result = await writeText(path, text);
    this._bump();
    return result;
  }

  /** 追加一行（L3 / 心跳日志）也要记代数：append-only 也是变化。 */
  async _append(path, obj) {
    await appendLine(path, obj);
    this._bump();
  }

  /**
   * 外部变化的指纹：只看大小与 mtime，**不读正文**。
   *
   * 覆盖会改变注入内容的那几处：L1、L2、皮层目录树、海马体目录、草稿箱。
   * 一次 stat 走完全库，比读全部正文便宜两个数量级 —— 这就是「按需读盘」里
   * 「盘要不要读」那一半的判据。
   *
   * 没覆盖到的（比如人改了 `beat/state.json`）本来就不影响这几块注入文本。
   */
  async changeStamp() {
    const parts = [];
    const addFile = async (p) => {
      try {
        const st = await stat(p);
        parts.push(`${p}:${st.size}:${st.mtimeMs}`);
      } catch {
        parts.push(`${p}:-`);
      }
    };
    const addTree = async (dir) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = join(dir, e.name);
        if (e.isDirectory()) await addTree(full);
        else if (e.isFile()) await addFile(full);
      }
    };
    await addFile(this.genomePath);
    await addFile(this.l1Path);
    await addFile(this.l2Path);
    await addTree(this.l4Dir);
    await addTree(this.l3Dir);
    await addTree(this.path('inbox'));
    // 做梦记账：`injection.dream`（下次该不该做梦的那句提醒）读它。
    await addTree(this.path('dreams'));
    return parts.join('|');
  }

  /**
   * 串行执行 `fn`。同名调用排队，前一个失败不影响后一个。
   * 例子：`withBeatLock(async () => { const s = await readBeat(); ...; await writeBeat(s); })`
   */
  withLock(name, fn) {
    const prev = this._locks.get(name) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    // 链上只需要「什么时候结束」，失败信息交给调用方；吞掉是为了不让下一个人继承错误。
    this._locks.set(name, next.catch(() => {}));
    return next;
  }

  /** 心跳状态的读改写锁（beatTick / noteUserSignal / 所有写 state.json 的地方）。 */
  withBeatLock(fn) {
    return this.withLock('beat', fn);
  }

  /** L1 契约的读改写锁（整篇重写 / 按行增删改）。 */
  withL1Lock(fn) {
    return this.withLock('l1', fn);
  }

  /**
   * L3 锁：追加是原子的，但「读旧快照 → 追加新版本」不是。
   * 再巩固也走这条链（`updateEpisodeById`），保证每次都按最新折叠结果 +1，
   * 不会两个旧快照各写一个同版本号、后来者把更正盖回去。
   */
  withL3Lock(fn) {
    return this.withLock('l3', fn);
  }

  path(rel) {
    return join(this.dir, rel);
  }

  /**
   * L0 基因的正文现在由 FOREVER 自己管（2026-12-06）。
   *
   * ── 为什么从 AGENTS.md 搬出来 ──
   *
   * AGENTS.md 是 DSH 的**工作区指令**，注入成 user 消息：会被压缩、
   * 压缩后还会重注入并漂到尾部。人格是每轮都要、几乎不变、不能被摘要稀释的东西，
   * 应该站在 system prompt 里。所以人格搬到 `genome/genome.md`，
   * 由 FOREVER 挂 section；AGENTS.md 退回工作区指令，只留迁移指针。
   *
   * ── 仍然只读 ──
   *
   * 插件不提供写它的工具；面板也只看不改。改人格由主人直接改文件。
   * 向导的首次写入是唯一例外（见 writeGenomeOnce）。
   */
  get genomePath() {
    return this.path(LAYOUT.genome);
  }

  /**
   * DSH 原生的全局工作区指令文件。
   *
   * 它不再承载人格；L1 页面只读展示它的内容（防止「规则写进了这里、面板看不见」）。
   */
  get agentsPath() {
    const home = String(process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh');
    return join(home, 'AGENTS.md');
  }

  get l1Path() {
    return this.path(LAYOUT.l1);
  }

  get l2Path() {
    return this.path(LAYOUT.l2);
  }

  /** 版本链账本：源档案被归档后，这里仍记着「谁取代过谁」。 */
  get supersedesPath() {
    return this.path(LAYOUT.supersedes);
  }

  get l3Dir() {
    return this.path(LAYOUT.l3);
  }

  get l4Dir() {
    return this.path(LAYOUT.l4);
  }

  /**
   * 档案 rel → `{ safe, full }`，越界一律抛「非法路径」（2026-11-26 #26）。
   *
   * ── 为什么换掉 `safe.includes('..')` ──
   * 子串判据两头都不准：
   *   · 太严：标题里带 `v1..v2`（写完会被 slugify 折叠，但历史档案里真有）的
   *     正常档案，读/改/删全被判成越界 —— 一篇打不开也删不掉的死档案。
   *   · 太松：它只看 `..` 这两个字符，别的越界写法（盘符、绝对路径、别的分隔符）
   *     得靠别处再拦一遍，而「拦一遍」的地方越多越容易漏。
   *
   * `resolve` + 前缀比对是同一个判据的正向说法：**解析完必须还在 cortex 里**。
   */
  resolveDocPath(rel) {
    const safe = String(rel ?? '').replace(/\\/g, '/');
    if (safe.trim() === '' || safe.startsWith('/') || /^[a-zA-Z]:/.test(safe)) {
      throw new Error('非法路径');
    }
    const base = resolve(this.l4Dir);
    const full = resolve(base, safe);
    if (full === base || !full.startsWith(base + sep)) throw new Error('非法路径');
    return { safe, full };
  }

  get beatPath() {
    return this.path(LAYOUT.beat);
  }

  get beatLogPath() {
    return this.path(LAYOUT.beatLog);
  }

  get beatOutboxPath() {
    return this.path(LAYOUT.beatOutbox);
  }

  /** 建目录 + 落一份最小骨架（只在缺文件时写，绝不覆盖已有内容）。 */
  async init() {
    for (const rel of ['genome', 'semantic', 'index', 'episodic', 'cortex', 'beat']) {
      await mkdir(this.path(rel), { recursive: true });
    }
    await mkdir(join(this.l4Dir, 'identity'), { recursive: true });
    await mkdir(join(this.l4Dir, 'work'), { recursive: true });
    if ((await readText(this.l1Path)) === null) {
      await this._write(this.l1Path, '# 契约\n\n');
    }
    if ((await readText(this.beatPath)) === null) {
      await this._write(
        this.beatPath,
        `${JSON.stringify({ energy: 0, lastBeatAt: 0, silentRounds: 0, updatedAt: Date.now() }, null, 2)}\n`,
      );
    }
    this.ready = true;
    return this;
  }

  // ── L0 / L1 ────────────────────────────────────────────────────────

  /**
   * L0 整层读出来。**只读** —— 正文在 `genome/genome.md`，由 FOREVER 拼进 system。
   *
   * `exists` 用来区分两种空：
   *   · 新装（文件还没建）—— 正常，向导会来写
   *   · 迁移后文件丢了/被清空 —— 不是正常状态，注入层要明确报错，不能静默当没人格
   */
  async readGenome() {
    const raw = await readText(this.genomePath);
    const text = raw ?? '';
    return { text, chars: text.length, path: this.genomePath, exists: raw !== null };
  }

  /**
   * DSH 原生全局 AGENTS.md 的只读视图。
   *
   * 只给 L1 页面做旁路展示：模型如果绕开 `forever_contract` 把规则写进这里，
   * 主人至少能在 L1 页面看见。空 / 只剩迁移指针时 `isPointer=true`，前端整组隐藏。
   *
   * `migrated` 单独报：它说明「这台机器上人格已经搬走过」，于是 genome.md 缺失
   * 就不再是新装，而是一个该报出来的故障。
   */
  async readAgentsGlobal() {
    const text = (await readText(this.agentsPath)) ?? '';
    return {
      text,
      chars: text.length,
      path: this.agentsPath,
      isPointer: isGenomePointer(text),
      migrated: /人格已迁到/.test(text),
    };
  }

  async readContract() {
    return (await readText(this.l1Path)) ?? '';
  }

  /**
   * L0 的**唯一一个写入入口**，只给首次向导用。
   *
   * 为什么破这个例：新用户装上的那一刻 genome.md 是空的（或者根本没有），
   * 他手里只有「上一位助手」的人格文档。让他先去打开记事本粘贴一遍，
   * 是把自己该做的活推给人。
   *
   * 但这道口子必须**有形状**，否则「L0 只读」就成了一句空话：
   *   · 只在目标文件不存在、或正文空白时放行；已有内容一律拒绝。
   *     拒绝之后唯一的改法是用户自己改文件 —— 这正是设计想要的。
   *   · 不接受任意字符串，只接受向导产出的结构（调用方已经校验过）。
   *   · 不覆盖、不追加、不备份：空白文件没有需要保住的东西。
   *
   * @param {string} text 已经过用户确认的 L0 正文
   */
  async writeGenomeOnce(text) {
    const value = String(text ?? '').trim();
    if (value === '') throw new Error('基因正文是空的');

    const current = await readText(this.genomePath);
    if (current !== null && current.trim() !== '') {
      throw new Error('genome.md 已经有内容了：L0 只允许在空白时由向导写入一次，之后请直接改文件');
    }

    await this._write(this.genomePath, `${value}\n`);
    return { path: this.genomePath, chars: value.length };
  }

  /**
   * L1 整篇重写。
   *
   * 2026-11-09：钉住（`[!]`）整套删了 —— 那一层现在是「契约展示层」，
   * 整层都是边界，没有「少数派要保护」这回事。原来靠 `pinnedItemsOf` 做的
   * 「缺一条就整单拒绝」也跟着删掉。
   *
   * 但**整篇重写仍然是最危险的动作**：一次手滑就能把边界清空，而且没人会发现
   * （模型照常工作，只是某些禁令不再被念）。所以落盘前无条件备份一份到
   * `semantic/USER.md.bak-<时间>`，给它一个能撤回的机会。
   */
  async writeContract(text) {
    // 整篇重写 + 备份 + 写回是一个动作，必须串行：两个面板同时保存时，
    // 后写的那个不该基于「备份之前读到的那份」去覆盖（2026-11-26 #16）。
    return this.withL1Lock(() => this._writeContractUnlocked(text));
  }

  /** 真正干活的：调用方必须已经持有 L1 锁（`writeContract` / `appendContract`）。 */
  async _writeContractUnlocked(text) {
    const value = String(text ?? '');
    const current = await readText(this.l1Path);
    let backup = null;
    if (current !== null && current.trim() !== '') {
      /**
       * 时间戳带到毫秒（2026-11-26 #24）。
       *
       * 旧版只到秒：同一秒里连点两次保存（面板的「保存」很快，断言脚本也常这么干），
       * 第二份备份会把第一份**覆盖**掉 —— 以为存了两份，其实只剩最后一次。
       * 毫秒之后同秒两次也各留各的。
       */
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').replace('Z', '');
      backup = `${this.l1Path}.bak-${stamp}`;
      await this._write(backup, current);
      await this._pruneBackups();
    }
    await this._write(this.l1Path, value);
    return { path: this.l1Path, chars: value.length, backup };
  }

  /**
   * 备份只留最近 20 份（2026-11-26 #24）。
   *
   * 整篇重写是常有的动作（模型改一条边界也是整篇重写），而一份备份就是一份
   * 全量 `USER.md`。不清理的话，一年下来 `semantic/` 里会躺着几千个几乎一样的文件 ——
   * 没人会去看，只是让「打开文件夹」变得很吓人。20 份足够回滚到很久以前。
   */
  async _pruneBackups() {
    const KEEP = 20;
    const dir = dirname(this.l1Path);
    const base = `${this.l1Path.split(/[\\/]/).pop()}.bak-`;
    let names = [];
    try {
      names = (await readdir(dir)).filter((n) => n.startsWith(base)).sort();
    } catch {
      return;
    }
    if (names.length <= KEEP) return;
    for (const name of names.slice(0, names.length - KEEP)) {
      try {
        await unlink(join(dir, name));
      } catch {
        /* 删不掉（被占用）就下次再说，备份多一点不是错误 */
      }
    }
  }

  /**
   * L1 追加一条。契约是「一行一条」，用空行分隔即可 ——
   * 保持人可读，也让模型整体重写时不至于把结构搞乱。
   */
  async appendContract(line) {
    return this.withL1Lock(async () => {
      const current = await this.readContract();
      const trimmed = current.replace(/\s+$/, '');
      const next = `${trimmed}\n\n${String(line ?? '').trim()}\n`;
      return this._writeContractUnlocked(next);
    });
  }

  /**
   * 把 L1 拆成一条条，供界面逐条显示与增删改。
   *
   * 解析规则必须和 `prompt.js` 的 `renderContractLayer` 保持一致，否则界面上看到的
   * 「一条」和实际注入的「一行」会对不上 —— 那种不一致最难查。
   * 唯一的区别：这里**保留行号**，因为界面要按行改文件。
   */
  async listContractItems() {
    return contractItemsOf((await readText(this.l1Path)) ?? '');
  }

  /**
   * 按行删一条。
   *
   * 为什么按行号而不是按内容：内容可能重复（两条几乎一样的话），按内容删会删错。
   * 但行号会过期，所以删除前**校验该行原样匹配**，对不上就让界面刷新重来 ——
   * 宁可让用户多点一次，也不能静默删错一行。
   */
  async deleteContractItem(id, expect) {
    return this._editLineAt(this.l1Path, id, (lines, idx) => {
      lines.splice(idx, 1);
      return null;
    }, expect);
  }

  /** 按行改一条。`text` 是正文，`- ` 前缀由调用方决定是否保留。 */
  async updateContractItem(id, nextRaw, expect) {
    const replacement = String(nextRaw ?? '').trim();
    if (replacement === '') throw new Error('内容不能为空');
    return this._editLineAt(this.l1Path, id, (lines, idx) => {
      lines[idx] = replacement;
      return { raw: replacement };
    }, expect);
  }

  /**
   * 行级编辑的公共部分：读 → 定位 → 校验 → 改 → 写回。L0 与 L1 共用。
   * `mutate` 返回 `null`（表示删除）或要回给调用方的附加信息。
   * `expect` 是界面以为的那一行原文 —— 对不上说明文件在这期间变过，行号可能已经
   * 指向别的条目，必须让用户刷新，不能静默改错一行。
   */
  async _editLineAt(path, id, mutate, expect) {
    // 读 → 定位 → 校验 → 改 → 写回：整段串行。两个人同时改同一行时，
    // 后一个会看到前一个的结果，`expect` 对不上就报「刷新后再操作」——
    // 这正是它该做的事（2026-11-26 #16）。
    return this.withL1Lock(async () => {
      const raw = (await readText(path)) ?? '';
    const lines = raw.split(/\r?\n/);
    const idx = Number(String(id ?? '').replace(/^L/, ''));
    if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length) {
      throw new Error(`行号无效：${id}（文件可能已经改过，请刷新）`);
    }
    if (lines[idx].trim() === '') {
      throw new Error('那一行现在是空的，文件可能已经改过，请刷新');
    }
    // 内容比对。早先只查「非空」，注释说「校验该行原样匹配」但没实现 ——
    // 行号一旦漂移，就会把相邻的一条静默改掉。这里补上。
    //
    // ★ 2026-11-26：比对要**按剥掉行内注释后的文本**再做一次。
    // 面板拿到的是 `contractItemsOf` 剥注释之后的 `raw`，而磁盘上是带
    // `<!-- 备注 -->` 的原行 —— 只比原样的话，带注释的那一条永远报
    // 「这一行和你看到的不一样了」，改不动也删不掉。注释是给人看的，
    // 它不该让一条规矩变成只读。
    if (expect !== undefined) {
      const want = String(expect).trim();
      const got = lines[idx].trim();
      const bare = stripCommentsKeepLines(got).trim();
      if (want !== got && want !== bare) {
        throw new Error('这一行和你看到的不一样了（文件可能已被其它地方改过），请刷新后再操作');
      }
    }
    const before = lines[idx];
    const extra = mutate(lines, idx);
    const next = tidyLines(lines);
    await this._write(path, next);
    return { id, before, ...(extra ?? {}), chars: next.length };
    });
  }

  /** 新增一条到指定分组之后。L0 与 L1 共用。 */
  async _addLineAt(path, prefix, text, group, seed) {
    const body = String(text ?? '').trim();
    if (body === '') throw new Error('内容不能为空');
    return this.withL1Lock(async () => {
      const line = `${prefix}${body}`;
      const current = (await readText(path)) ?? seed;
      const lines = current.split(/\r?\n/);
      let at = lines.length;
      if (group !== '') {
        const hit = lines.findIndex(
          (l) => new RegExp(`^#{2,4}\\s+${group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`).test(l.trim()),
        );
        if (hit >= 0) {
          at = hit + 1;
          for (let i = hit + 1; i < lines.length; i++) {
            if (/^#{2,4}\s+/.test(lines[i].trim())) break;
            if (lines[i].trim() !== '') at = i + 1;
          }
        }
      }
      lines.splice(at, 0, line);
      const next = tidyLines(lines);
      await this._write(path, next);
      return { chars: next.length, line };
    });
  }

  /** 新增一条契约。`group` 为空则放在文件末尾。 */
  async addContractItem(text, { group = '' } = {}) {
    return this._addLineAt(this.l1Path, '- ', text, group, '# 契约\n');
  }

  // ── L4 皮层 ────────────────────────────────────────────────────────

  /** 列出皮层全部档案，带 frontmatter。`bucket` 是 cortex 下的一级目录。 */
  /**
   * 在 cortex 下建一个分组目录（bucket）。
   *
   * 分组就是**真实目录**：档案搬进去，listCortex 自然就按它分组了。
   * 所以要能建，也要能列出空目录（listCortex 只列 .md，空目录看不见）。
   *
   * 名字**允许中文**（主人要建「对话」这种）。
   * 只挡掉真正危险的东西：路径分隔符、父目录符号、Windows 保留字符、
   * 前后点和空格（Windows 目录名不允许以空格/点结尾）。
   */
  async createBucket(name) {
    const safe = sanitizeBucketName(name);
    const full = join(this.l4Dir, safe);
    try {
      const st = await stat(full);
      if (st.isDirectory()) return { created: false, bucket: safe, reason: 'exists' };
      throw new Error('同名文件已存在，无法建分组');
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
    await mkdir(full, { recursive: true });
    this._bump();
    // 不落 .keep 之类的占位文件：listBuckets 直接读目录，
    // 空目录天然看得见，多一个文件只会污染 cortex。
    return { created: true, bucket: safe };
  }

  /**
   * 递归列出一个目录下的**所有文件**（不只是 .md）。
   *
   * 为什么必须递归：`deleteBucket` 早先只看**直接子文件**，而 `listMarkdown`
   * 是递归扫描的 —— 一篇放在子目录里的档案，系统认为它在库里（能检索、能读），
   * 删除分组时却不算「非空」，于是被 `rm -rf` 连坐删掉。2026-11-01 第三方评审
   * 在沙箱里复现了这个 P0：建「试验桶/子目录/重要档案.md」，系统索引得到，
   * 删「试验桶」返回成功，档案永久消失。
   *
   * 数据安全上的原则：宁可拒绝十次，不可静默删掉一次。
   */
  async _listFilesDeep(dir) {
    const out = [];
    const walk = async (d) => {
      let entries;
      try {
        entries = await readdir(d, { withFileTypes: true });
      } catch (err) {
        if (err?.code === 'ENOENT') return;
        throw err;
      }
      for (const e of entries) {
        const full = join(d, e.name);
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.isFile()) {
          out.push(relative(dir, full).split(sep).join('/'));
        }
      }
    };
    await walk(dir);
    return out.sort();
  }

  /**
   * 删一个分组目录。
   *
   * **只允许删真正空的目录**。任何一个文件（含子目录里的、非 .md 的）都要先搬走 ——
   * 那些是长期记忆，静默连坐删掉是不可接受的。
   */
  async deleteBucket(name) {
    const safe = sanitizeBucketName(name);
    const full = join(this.l4Dir, safe);
    for (const fixed of ['identity', 'work']) {
      if (safe === fixed) throw new Error('内置分组不能删');
    }
    try {
      const st = await stat(full);
      if (!st.isDirectory()) throw new Error('同名的不是目录，删不了');
    } catch (err) {
      if (err && err.code === 'ENOENT') throw new Error('分组不存在');
      throw err;
    }
    const files = await this._listFilesDeep(full);
    if (files.length > 0) {
      const sample = files.slice(0, 5).map((f) => `「${f}」`).join('、');
      throw new Error(
        `分组里还有 ${files.length} 个文件（含子目录里的），先搬走再删：${sample}${files.length > 5 ? ' …' : ''}`,
      );
    }
    await rm(full, { recursive: true, force: true });
    this._bump();
    return { deleted: true, bucket: safe };
  }

  /** 列出 cortex 下所有一级目录（含空目录）。 */
  async listBuckets() {
    let entries;
    try {
      entries = await readdir(this.l4Dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  }

  /**
   * 列出皮层全部档案。
   *
   * `withBody` 决定要不要把正文一起带回来 —— 这直接决定上层能不能搜全文。
   *
   * 为什么要有这个开关，而不是永远带正文：这个函数有两类调用方。
   *   · UI / 概览 / 统计：只要标题与长度，77 篇带正文会让每次刷新多读 430KB；
   *   · 检索：**必须**有正文，否则「白质」就退回成一张关键词表 ——
   *     正文里的事实（某个报错的根因、某条命令的参数）根本搜不到。
   * 上一版正是在这里把读完的正文丢掉了：文件已经读进内存、解析过，
   * 最后只留下 `bodyChars` 一个长度，等于付了 IO 的钱却什么都没拿到。
   */
  async listCortex(opts = {}) {
    const withBody = opts.withBody === true;
    const files = await listMarkdown(this.l4Dir);
    const docs = [];
    for (const rel of files) {
      const full = join(this.l4Dir, rel);
      let text = '';
      let size = 0;
      try {
        const st = await stat(full);
        size = st.size;
        text = await readFile(full, 'utf8');
      } catch {
        continue;
      }
      const { meta, body } = parseFrontmatter(text);
      const segs = rel.split('/');
      const doc = {
        rel,
        path: full,
        bucket: segs.length > 1 ? segs[0] : '',
        file: segs[segs.length - 1],
        title: String(meta.title ?? segs[segs.length - 1].replace(/\.md$/i, '')),
        description: String(meta.description ?? ''),
        triggers: Array.isArray(meta.triggers) ? meta.triggers : meta.triggers ? [meta.triggers] : [],
        tags: Array.isArray(meta.tags) ? meta.tags : meta.tags ? [meta.tags] : [],
        status: String(meta.status ?? 'active'),
        /**
         * 这篇取代了哪些旧档案（相对路径数组）。
         *
         * 版本链的**唯一来源**：只有写的人确知「这篇取代了那篇」才标，
         * 不靠相似度推断 —— 猜出来的取代关系会静默把正确的档案压下去。
         */
        supersedes: Array.isArray(meta.supersedes)
          ? meta.supersedes
          : meta.supersedes
            ? [meta.supersedes]
            : [],
        size,
        bodyChars: body.length,
        updatedAt: Number(meta.updatedAt) || 0,
      };
      if (withBody) doc.body = body;
      docs.push(doc);
    }
    return docs;
  }

  /** 读一篇正文（不含 frontmatter），并返回它的元信息。 */
  async readDoc(rel) {
    const { safe, full } = this.resolveDocPath(rel);
    const text = await readText(full);
    if (text === null) return null;
    const { meta, body } = parseFrontmatter(text);
    return { rel: safe, path: full, meta, body, chars: body.length };
  }

  /**
   * 建一篇档案。同名已存在则不覆盖，报冲突。
   *
   * ── `source` 是出身地（2026-11-09 加）──
   *
   * 以前建档案必须先有一条 L3 钩子，那条钩子本身就是「从哪儿来的」的凭据。
   * 现在不许再为写档案先造一条假钩子，就得换个办法留凭据：
   * **说得出这段知识是从哪次对话 / 哪个文件里长出来的**。
   *
   * 写不出出处的那种「凭印象总结」，最容易过时又没人发现 —— 它看起来和
   * 真正验证过的结论长得一模一样。所以这一位空着会报警告（不拦，因为
   * 「用户当面交代一句」也可能是合法出处，写进正文即可）。
   */
  async createDoc({
    bucket = 'work',
    title,
    description = '',
    triggers = [],
    tags = [],
    body = '',
    supersedes = [],
    source = '',
  }) {
    /**
     * 桶名必须和**面板建分组**用同一套净化规则。
     *
     * 早先是 `[^a-zA-Z0-9_-]` 剥离：面板能建「对话」这种中文分组，
     * 模型往里写却会被静默落到 `work/` —— 人看着档案没了，代码也不报错。
     * 现在统一走 `sanitizeBucketName`（允许中文，挡路径分隔符与 Windows 保留字符）。
     */
    const safeBucket = sanitizeBucketName(bucket);
    const slug = slugify(title) || `doc-${Date.now().toString(36)}`;
    const rel = `${safeBucket}/${slug}.md`;
    const full = join(this.l4Dir, rel);
    // 「判重 → 写」也得在同一把锁里：两个同名建档同时进来，都读到「不存在」，
    // 后写的会把前一篇整篇盖掉，而且两边都回 created:true。
    return withDocPathLock(full, async () => {
      if ((await readText(full)) !== null) {
        return { created: false, rel, reason: 'exists' };
      }
      const supersedeList = (Array.isArray(supersedes) ? supersedes : supersedes ? [supersedes] : [])
        .map((s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, ''))
        .filter((s) => s !== '' && s !== rel);
      const fm = serializeDoc(
        {
          title: String(title ?? slug),
          description: String(description ?? ''),
          triggers: toList(triggers),
          tags: toList(tags),
          supersedes: supersedeList,
          source: String(source ?? '').trim(),
          status: 'active',
          updatedAt: Date.now(),
        },
        body,
      );
      await this._write(full, fm);
      return { created: true, rel, path: full, supersedes: supersedeList };
    });
  }

  /**
   * 更新一篇：合并 frontmatter，正文整体替换（要局部改请先读再写）。
   *
   * ── 为什么签名里有 `baseUpdatedAt`（2026-12-05）──
   * 面板打开的是快照；用户在面板里改错别字时，模型可能也在改同一篇。
   * 传了锚就做**原子版本校验**：读和写在同一把锁里，锚对不上直接回
   * `reason: 'stale'`，绝不拿旧快照把别人的新内容整段盖回去。
   *
   * `patch` 也可以传函数 `(doc) => fields`：调用方需要「先读当前内容再决定改什么」
   * （比如触发词增删）时，用它把读和写塞进同一把锁，别在外面读了再进来。
   */
  async updateDoc(rel, patch, { baseUpdatedAt = 0 } = {}) {
    // 与 `readDoc` 对称的路径校验。虽然下面第一句 readDoc 也会拦，
    // 但写路径不该依赖「读函数恰好也校验了」这种隐式保证。
    const { safe, full } = this.resolveDocPath(rel);
    return withDocPathLock(full, async () => {
      const doc = await this.readDoc(safe);
      if (doc === null) return { updated: false, reason: 'missing' };
      const anchored = Number(baseUpdatedAt) || 0;
      const live = Number(doc.meta?.updatedAt) || 0;
      if (anchored > 0 && anchored !== live) {
        return { updated: false, reason: 'stale', live };
      }
      const fields = typeof patch === 'function' ? await patch(doc) : patch;
      if (!fields || typeof fields !== 'object') return { updated: false, reason: 'invalid' };
      return this._updateDocFromDoc(safe, doc, fields);
    });
  }

  /** 已经在锁里拿到 `doc` 之后，真正合并字段并落盘。调用方必须持有同一路径的锁。 */
  async _updateDocFromDoc(safe, doc, { title, description, triggers, tags, status, body, supersedes } = {}) {
    const meta = { ...doc.meta };
    if (title !== undefined) meta.title = String(title);
    if (description !== undefined) meta.description = String(description);
    if (triggers !== undefined) meta.triggers = triggers;
    if (tags !== undefined) meta.tags = tags;
    if (status !== undefined) meta.status = String(status);
    if (supersedes !== undefined) meta.supersedes = supersedes;
    // 自指/空项在落盘前就清掉（和 createDoc 同一把尺子），否则指纹会误判「改过」。
    meta.supersedes = toList(meta.supersedes)
      .map((s) => String(s ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter((s) => s !== '' && s !== safe);
    const nextBody = body !== undefined ? body : doc.body;
    // 内容没变就一个字都不写：反复点保存不该把 updatedAt 和文件字节一起推着走。
    if (fmFingerprint(meta, nextBody) === fmFingerprint(doc.meta, doc.body)) {
      return { updated: true, rel: safe, changed: false, supersedes: toList(meta.supersedes) };
    }
    meta.updatedAt = Date.now();
    await this._write(join(this.l4Dir, safe), serializeDoc(meta, nextBody));
    return { updated: true, rel: safe, changed: true, supersedes: toList(meta.supersedes) };
  }

  /**
   * 梦境提案：改一条 L3 钩子。
   *
   * 施工和 L4 的 update 一样带版本锚 —— 提案记的是当时看到的第几版，
   * 中间要是被改过，整条作废，绝不拿旧图纸改新内容。
   * 落盘走 reinforceEpisode：追加新版本，旧行一个字不动。
   * 所以这里的「更正」**不是覆盖**，是把原话留在历史里、把新话写成下一版。
   */
  async applyEpisodeProposal(proposal) {
    const ev = proposal?.evidence ?? {};
    const id = String(ev.episodeId ?? '').trim();
    const next = String(proposal?.body ?? '').trim();
    if (id === '') return { ok: false, reason: 'invalid', detail: '证据里没有 episodeId' };
    if (next === '') return { ok: false, reason: 'invalid', detail: '提案没有 body（改后的成品）' };

    const { episodes } = await this.loadEpisodes();
    const prev = episodes.find((e) => String(e.id) === id);
    if (!prev) return { ok: false, reason: 'missing', detail: `钩子不在了：${id}` };

    // 版本锚放进 L3 锁里比对：loadEpisodes 之后、追加之前才有人改过，也能拦住。
    const anchored = Number(ev.version) || 0;
    const res = await this.updateEpisodeById(id, { hook: next }, { expectVersion: anchored });
    if (!res.ok) {
      if (res.reason === 'stale') {
        const live = Number(res.live?.version) || 1;
        return {
          ok: false,
          reason: 'stale',
          detail: `钩子在这中间变过（提案记第 ${anchored} 版，现在是第 ${live} 版），重新做梦再确认`,
        };
      }
      return { ok: false, reason: res.reason ?? 'failed', detail: `写不进去：${id}` };
    }
    return { ok: true, action: 'episode', id: res.row.id, version: res.row.version };
  }

  /**
   * 梦境提案：只换一篇档案的触发词，**正文一个字不动**。
   *
   * 为什么不复用 update：update 是「正文整体替换」，为了换三个词把整篇正文抄一遍，
   * 等于白给了一次改错正文的机会。这里读现有档案、只改 frontmatter 的 triggers，
   * 其余原样写回 —— 施工面越小，越不容易出事。
   */
  async applyRetriggerProposal(proposal) {
    const ev = proposal?.evidence ?? {};
    const rel = String(proposal?.rel ?? ev?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (rel === '') return { ok: false, reason: 'invalid', detail: '没有 rel（要改哪篇）' };
    const triggers = Array.isArray(proposal?.triggers)
      ? proposal.triggers.map((t) => String(t ?? '').trim()).filter((t) => t !== '')
      : [];
    if (triggers.length === 0) {
      return { ok: false, reason: 'invalid', detail: '没有 triggers（换成哪些词）' };
    }

    const { safe, full } = this.resolveDocPath(rel);
    const anchored = Number(ev?.beforeUpdatedAt) || 0;
    const wrote = await withDocPathLock(full, async () => {
      const doc = await this.readDoc(safe);
      if (doc === null) return { updated: false, reason: 'missing' };
      const live = Number(doc.meta?.updatedAt) || 0;
      if (anchored > 0 && anchored !== live) {
        return { updated: false, reason: 'stale', live };
      }
      return this._updateDocFromDoc(safe, doc, { triggers });
    });
    if (!wrote.updated) {
      if (wrote.reason === 'stale') {
        return {
          ok: false,
          reason: 'stale',
          detail: `档案在这中间变过（提案记的 ${anchored}，现在是 ${wrote.live}），重新做梦再确认`,
        };
      }
      return { ok: false, reason: wrote.reason ?? 'missing', detail: `写不进去：${safe}` };
    }

    // 路由必须重建：换了触发词不重建，等于换了也没生效。
    const built = await this.buildRoutes();
    await this.saveRoutes(built.routes);
    const routed = triggers.filter((t) => built.routes?.[t]);
    return { ok: true, action: 'retrigger', rel, routed };
  }

  /**
   * 把一篇档案搬进 archive。**效果上等于删掉，物理上是搬走。**
   *
   * 检索不到、白质里没它、路由不再聚合 —— 跟删干净一样。
   * 区别只在 archive/<日期>/<原路径> 下还留着一个文件：搬错了能拿回来。
   * 这是主人 2026-11-06 拍板的：他要的是「检索不到、看不到」，
   * 不是「连文件都不许存在」。
   */
  async archiveDoc(rel, { reason = '', baseUpdatedAt = 0 } = {}) {
    const { safe, full } = this.resolveDocPath(rel);
    // 读档 → 验锚 → 搬走 是一条链：不锁的话，中间有人改完，搬走的就是新内容了。
    return withDocPathLock(full, async () => {
      const doc = await this.readDoc(safe);
      if (doc === null) return { ok: false, reason: 'missing', detail: `档案不在了：${safe}` };

      // 版本锚：提案记的是它当时看到的那一版。中间被人改过就整条作废，
      // 绝不拿旧图纸去搬新内容（2026-11-26 #16，和 merge / patch 同一把尺子）。
      const anchored = Number(baseUpdatedAt) || 0;
      const live = Number(doc.meta?.updatedAt) || 0;
      if (anchored > 0 && anchored !== live) {
        return {
          ok: false,
          reason: 'stale',
          detail: `档案在这中间变过（提案记的 ${anchored}，现在是 ${live}），重新整理再确认`,
        };
      }

      const day = localDay();
      // 账本里记目录里的实际 rel：归档请求可能写的是 WORK/xxx（Windows 别名），
      // 但磁盘上的名字是 work/xxx。先趁文件还在扫一次，拿到规范路径。
      const canonicalRel = (await this.listCortex()).find((d) => normRel(d.rel) === normRel(safe))?.rel ?? safe;
      /**
       * 目标已存在怎么办：改名，不覆盖。
       *
       * ── 2026-11-26 #16 ──
       * 同一天第二次归档同名档案时，Windows 的 `rename` 直接抛 EPERM（不像 POSIX 那样
       * 静默替换）。那一下发生在 `applyMergeProposal` 的中途：主篇已经改写、副篇搬不走，
       * 两边停在半成品上。加个时间后缀就永远不会撞 —— 归档目录本来就是回收站，
       * 名字后不后缀没人读。
       */
      let to = join(this.dir, 'archive', day, canonicalRel);
      if (await fileExists(to)) {
        const cut = canonicalRel.toLowerCase().endsWith('.md') ? canonicalRel.slice(0, -3) : canonicalRel;
        let n = 0;
        do {
          const stamp = `${Date.now()}${n === 0 ? '' : `-${n}`}`;
          to = join(this.dir, 'archive', day, `${cut}-${stamp}.md`);
          n += 1;
        } while ((await fileExists(to)) && n < 50);
      }
      await mkdir(dirname(to), { recursive: true });
      await rename(full, to);
      this._bump();
      // 文件搬走了，frontmatter 就扫不到了：先把「它取代过谁」留进账本，
      // 否则重建索引后旧档会变回当前口径。必须在 buildRoutes 之前记。
      await this.rememberSupersedes({ rel: canonicalRel, meta: doc.meta });

      const built = await this.buildRoutes();
      await this.saveRoutes(built.routes);
      return { ok: true, movedTo: relative(this.dir, to).replace(/\\/g, '/'), reason };
    });
  }

  /**
   * 只改正文里的**一处**。整篇重写是 update 的事，这里治的是「一句话过时了」。
   *
   * 匹配规则是死的：`before` 必须在正文里**恰好出现一次**。
   * 0 次 → 找不到（可能已经改过了）；2 次以上 → 说不清改哪处，直接拒。
   * 模糊匹配在这里是禁忌 —— 改错一句比不改更糟，而且没人会发现。
   */
  async patchDocBody(rel, { before, after, baseUpdatedAt } = {}) {
    const { safe, full } = this.resolveDocPath(rel);
    // 「找到唯一一处 → 替换 → 写回」必须原子：中间被人改过，替换位置就作废了。
    return withDocPathLock(full, async () => {
      const doc = await this.readDoc(safe);
      if (doc === null) return { ok: false, reason: 'missing', detail: `档案不在了：${safe}` };

      const anchored = Number(baseUpdatedAt) || 0;
      const live = Number(doc.meta?.updatedAt) || 0;
      if (anchored > 0 && anchored !== live) {
        return { ok: false, reason: 'stale', detail: `档案在这中间变过（提案记的 ${anchored}，现在是 ${live}）` };
      }

      const needle = String(before ?? '');
      const next = String(after ?? '');
      if (needle === '') return { ok: false, reason: 'invalid', detail: '没有 before（要改哪一句）' };

      const body = String(doc.body ?? '');
      const at = body.indexOf(needle);
      if (at < 0) return { ok: false, reason: 'not-found', detail: '正文里找不到那句话（可能已经改过了）' };
      if (body.indexOf(needle, at + needle.length) >= 0) {
        return { ok: false, reason: 'ambiguous', detail: '那句话在正文里出现了不止一次，说不清改哪一处' };
      }

      const patched = body.slice(0, at) + next + body.slice(at + needle.length);
      const wrote = await this._updateDocFromDoc(safe, doc, { body: patched });
      if (!wrote.updated) return { ok: false, reason: wrote.reason ?? 'missing', detail: `写不进去：${safe}` };
      return { ok: true, rel: safe, chars: patched.length };
    });
  }

  /**
   * 合并：主篇整体重写 + 副篇搬进 archive，**一次性做完**。
   *
   * 先全部检查、再动手。中间失败绝不能留下「主篇写了、副篇还在」的半成品 ——
   * 那样等于同一件事又多了两个说法。
   */
  async applyMergeProposal(proposal) {
    const ev = proposal?.evidence ?? {};
    const into = String(proposal?.rel ?? ev?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (into === '') return { ok: false, reason: 'invalid', detail: '合并提案没有 rel（并进哪篇）' };
    if (String(proposal?.body ?? '').trim() === '') {
      return { ok: false, reason: 'invalid', detail: '合并提案没有 body（合并后的全文）' };
    }
    const targets = Array.isArray(proposal?.cleanup) ? proposal.cleanup : [];
    if (targets.length === 0) {
      return { ok: false, reason: 'invalid', detail: '合并提案没有 cleanup（要搬走哪几篇）' };
    }

    const main = await this.readDoc(into);
    if (main === null) return { ok: false, reason: 'missing', detail: `主篇不在了：${into}` };
    const anchored = Number(ev?.beforeUpdatedAt) || 0;
    const live = Number(main.meta?.updatedAt) || 0;
    if (anchored > 0 && anchored !== live) {
      return { ok: false, reason: 'stale', detail: `主篇在这中间变过（提案记的 ${anchored}，现在是 ${live}）` };
    }

    for (const t of targets) {
      const rel = String(t?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
      if (rel === '') return { ok: false, reason: 'invalid', detail: 'cleanup 里有空 rel' };
      if (rel === into) return { ok: false, reason: 'invalid', detail: '不能把一篇合并进它自己' };
      const d = await this.readDoc(rel);
      if (d === null) return { ok: false, reason: 'missing', detail: `要合并的档案不在了：${rel}` };
      const a = Number(t?.updatedAt) || 0;
      const l = Number(d.meta?.updatedAt) || 0;
      if (a > 0 && a !== l) {
        return { ok: false, reason: 'stale', detail: `${rel} 在这中间变过（提案记的 ${a}，现在是 ${l}）` };
      }
    }

    const wrote = await this.updateDoc(
      into,
      {
        title: proposal.title,
        description: proposal.description,
        triggers: proposal.triggers,
        tags: proposal.tags,
        body: proposal.body,
        supersedes: proposal.supersedes,
      },
      { baseUpdatedAt: anchored },
    );
    if (wrote.updated !== true) {
      return {
        ok: false,
        reason: wrote.reason ?? 'failed',
        detail: wrote.reason === 'stale'
          ? `主篇在这中间变过（提案记的 ${anchored}，现在是 ${wrote.live}）`
          : `主篇写不进去：${into}`,
      };
    }

    const moved = [];
    for (const t of targets) {
      // 校验刚才过了一遍，再带上锚：搬到一半时别人又改了这篇，就不搬。
      const r = await this.archiveDoc(String(t.rel), { baseUpdatedAt: Number(t?.updatedAt) || 0 });
      if (!r.ok) {
        return {
          ok: false,
          reason: r.reason ?? 'archive-failed',
          detail: `主篇已经写了，但搬走 ${t.rel} 失败（${r.detail ?? ''}）—— 请手工检查`,
        };
      }
      moved.push(r.movedTo);
    }

    const built = await this.buildRoutes();
    await this.saveRoutes(built.routes);
    return { ok: true, action: 'merge', rel: into, moved };
  }

  /**
   * 照着**提案**写一篇档案。宿主执行，不经过模型。
   *
   * 这是提案制的落点：正文、标题、触发词全部来自提案原样，这里不再加工一个字符。
   * 一旦校验不过就整条放弃（`stale` / `exists` / `missing`），绝不「尽力写一点」——
   * 部分写入比没写更糟，主人会以为他确认过的东西已经在里面了。
   *
   * update 的版本锚：提案里记着目标当时 updatedAt，现在对不上说明档案在这中间
   * 被人动过，旧提案的正文已经不该盖上去。
   */
  async applyDocProposal(proposal) {
    if (!proposal || typeof proposal !== 'object') return { ok: false, reason: 'invalid', detail: '提案是空的' };
    const action = proposal.action === 'update' ? 'update' : 'create';
    const warnings = [];
    let rel = String(proposal.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');

    if (action === 'update') {
      if (rel === '') return { ok: false, reason: 'invalid', detail: 'update 提案没有 rel' };
      const doc = await this.readDoc(rel);
      if (doc === null) return { ok: false, reason: 'missing', detail: `目标档案不在了：${rel}` };
      const anchored = Number(proposal.base?.updatedAt) || 0;
      const live = Number(doc.meta?.updatedAt) || 0;
      if (anchored !== live) {
        return {
          ok: false,
          reason: 'stale',
          detail: `档案在这中间变过（提案记的 ${anchored}，现在是 ${live}），重新整理一遍再确认`,
        };
      }
      const wrote = await this.updateDoc(
        rel,
        {
          title: proposal.title,
          description: proposal.description,
          triggers: proposal.triggers,
          tags: proposal.tags,
          body: proposal.body,
          supersedes: proposal.supersedes,
        },
        { baseUpdatedAt: anchored },
      );
      if (wrote.updated !== true) {
        return {
          ok: false,
          reason: wrote.reason ?? 'failed',
          detail: wrote.reason === 'stale'
            ? `档案在这中间变过（提案记的 ${anchored}，现在是 ${wrote.live}），重新整理一遍再确认`
            : `目标档案写不进去：${rel}`,
        };
      }
    } else {
      const created = await this.createDoc({
        bucket: proposal.bucket ?? 'work',
        title: proposal.title,
        description: proposal.description ?? '',
        triggers: proposal.triggers ?? [],
        tags: proposal.tags ?? [],
        body: proposal.body ?? '',
        supersedes: proposal.supersedes ?? [],
      });
      if (!created.created) {
        return { ok: false, reason: 'exists', detail: `同名档案已存在：${created.rel}（要改它请走 update）` };
      }
      rel = created.rel;
    }

    // 路由必须跟着重建：新档案不重建 L2 就等于没写进去（搜不到、不注入）。
    const built = await this.buildRoutes();
    await this.saveRoutes(built.routes);
    const conflicts = built.conflicts.filter((c) => c.a === rel || c.b === rel);
    if (conflicts.length > 0) {
      warnings.push(
        `触发词冲突：${conflicts
          .map((c) => `「${c.key}」已被 ${c.a === rel ? c.b : c.a} 占用`)
          .join('、')} —— 这篇的这几条路由没生效（先写的那篇赢）`,
      );
    }
    if (built.noRoute.includes(rel)) {
      warnings.push('这篇的触发词全是泛词，白质里没有它的入口（全文检索仍然找得到）');
    }
    const hit = built.routes;
    const routed = Object.values(hit).filter((r) => r.rel === rel).length;
    return { ok: true, rel, action, routed, warnings };
  }

  // ── L3 海马体 ──────────────────────────────────────────────────────

  /** 某一天的钩子文件路径。 */
  episodePath(day = localDay()) {
    return join(this.l3Dir, `${day}.jsonl`);
  }

  /** 列出所有日子文件（升序）。 */
  async listEpisodeDays() {
    let names;
    try {
      names = await readdir(this.l3Dir);
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    return names
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
      .map((n) => n.replace(/\.jsonl$/, ''))
      .sort();
  }

  /**
   * 读全部钩子，按 id 折叠取最新版本。
   *
   * **fold 是读时行为，不是写时行为**：磁盘上留着每一次再巩固的痕迹，
   * 折叠把它变成一个当前状态。这样 append-only 和「强度会变」就不冲突。
   */
  async loadEpisodes({ days } = {}) {
    const wanted = days ?? (await this.listEpisodeDays());
    /** @type {Map<string, any>} */
    const byId = new Map();
    let lines = 0;
    for (const day of wanted) {
      const text = await readText(this.episodePath(day));
      if (text === null) continue;
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === '') continue;
        lines += 1;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (!obj || typeof obj.id !== 'string') continue;
        const prev = byId.get(obj.id);
        const v = Number(obj.version) || 1;
        if (prev === undefined || v >= (Number(prev.version) || 1)) {
          byId.set(obj.id, { ...obj, day });
        }
      }
    }
    return { episodes: [...byId.values()], lines };
  }

  /** 编码：追加一条新钩子。返回写进去的那条。 */
  async appendEpisode(ep) {
    return this.withL3Lock(() => this._appendEpisodeUnlocked(ep));
  }

  /** 已经持有 L3 锁时的追加实现；appendEpisode / updateEpisodeById 共用。 */
  async _appendEpisodeUnlocked(ep) {
    const day = ep.day ?? localDay();
    const row = {
      id: ep.id,
      version: Number(ep.version) || 1,
      at: Number(ep.at) || Date.now(),
      hook: String(ep.hook ?? ''),
      refs: Array.isArray(ep.refs) ? ep.refs.map(String) : [],
      tags: Array.isArray(ep.tags) ? ep.tags.map(String) : [],
      strength: Number(ep.strength) || 0,
      hits: Number(ep.hits) || 0,
      lastTouchedAt: Number(ep.lastTouchedAt) || Number(ep.at) || Date.now(),
      consolidatedAt: Number(ep.consolidatedAt) || 0,
      supersedes: ep.supersedes ?? null,
      // 老的「三条轴」：event / person / milestone。**只为读 2026-11-09 之前的旧数据保留**；
      // 新写入一律走 zone（这个字段会被默认填成 event，不代表任何分类意义）。
      track: ep.track === 'person' ? 'person' : ep.track === 'milestone' ? 'milestone' : 'event',
      /**
       * 两区（2026-11-15 起的唯一分区依据）：`present` 当下 / `moment` 余温。见 lib/zones.js。
       *
       * 调用方没给 zone 时按老字段推断：`track=milestone` → 余温。
       * 其余一律留空串 —— 日记/近况/待办那些抽屉已经删了，读的时候由 zoneOf 判成 null。
       */
      zone: ZONES.includes(ep.zone)
        ? ep.zone
        : ep.track === 'milestone'
          ? 'moment'
          : '',
      /** 当下：到期时刻。 */
      expiresAt: Number(ep.expiresAt) || 0,
      /**
       * 老字段：近况的起点。近况区 2026-11-15 已删，不再有生产者；
       * 留着只为让旧文件原样读得回来（不参与任何判断）。
       */
      sinceAt: Number(ep.sinceAt) || 0,
      /** 老字段：近况的最后确认时刻。同上，已无读者。 */
      confirmedAt: Number(ep.confirmedAt) || 0,
      /** 老的纪念字段：待办区取消后不再有生产者，只留着读旧数据。 */
      dueAt: Number(ep.dueAt) || 0,
      /**
       * 事实有效期（双时态的第二根轴，见 zones.js）。
       *
       * 和 `expiresAt` 不是一回事：expiresAt 是「这条记录还占不占上下文」，
       * 过了就淡出；validUntil 是「这条**内容**还成不成立」，过了不删，
       * 留在原地标〔已过时〕。0 = 没设。
       */
      validUntil: Number(ep.validUntil) || 0,
      /**
       * 余温的三阶模糊（2026-11-28 第 6 批）：写入时由模型顺手预写，
       * 之后按时间切换，**不再用正则剪分句**。见 lib/fuzz.js。
       *
       * `gist` 是它们的上一版（一句不带细节的态度），只为读老数据保留 ——
       * 新写入统一存 `echo`，读的时候 `echo || gist` 同权。
       */
      mid: String(ep.mid ?? ''),
      echo: String(ep.echo ?? ''),
      /** 余温的态度句：老字段，模糊到后几档时用。见 model.js 的 EPISODE_FIELDS。 */
      gist: String(ep.gist ?? ''),
      // 誓言、关系本身：不参与遗忘。见 decay.js。
      sticky: ep.sticky === true,
      // 开合：`false` = 已经收工（转存进档案了），不再进注入（但不删、不淡）。
      // 待办区取消后这一位只剩一个用处：转存完的钩子别装作还没办完。
      open: ep.open !== false,
      closedAt: Number(ep.closedAt) || 0,
      // 老字段：只为读 2026-11-09 之前的旧数据（那时靠 track+type 分区）。
      // 新写入一律靠 zone，这个字段填什么都不影响分类。
      type: ep.type === 'state' ? 'state' : 'todo',
      // 来源通道。默认 ds（DSH 窗口）；QQ 进来的标 qq —— 语义同权，只是记个来路。
      source: ep.source === 'qq' || ep.source === 'self' ? ep.source : 'ds',
      peerId: ep.peerId === undefined || ep.peerId === null ? '' : String(ep.peerId),
    };
    await this._append(this.episodePath(day), row);
    return { ...row, day };
  }

  /**
   * 按 id 重新折叠一次，再把 patch 落到**最新版**上（2026-12-05 补）。
   *
   * ── 为什么不能拿调用方手里的快照直接 +1 ──
   * 旧实现 `{...prev, ...patch, version: prev.version+1}` 里，`prev` 是调用方
   * 早先读到的快照。只要中间有人更正过（同号 v+1），这次加固就会写出一个
   * **同版本号的旧内容**；折叠按 `v >=` 取后来者，于是旧话把刚纠正的话盖回去。
   * 真路径：forever_search 命中钩子后的加固、forever_consolidate 建完档案后的收工、
   * 都可能在快照和落盘之间隔一次更正。
   *
   * 现在锁里重新折叠，patch 只覆盖它要改的字段，hook / mid / echo 这些
   * 没被 patch 的字段自然继承最新版 —— 加固只加固，不会把旧正文带回来。
   *
   * `expectVersion` 给需要版本锚的调用方（梦境提案）：版本对不上就 `stale`，
   * 不写盘。0 = 不校验。
   */
  async updateEpisodeById(id, patch, { expectVersion = 0 } = {}) {
    const key = String(id ?? '').trim();
    if (key === '') return { ok: false, reason: 'invalid' };
    return this.withL3Lock(async () => {
      const { episodes } = await this.loadEpisodes();
      const live = episodes.find((e) => String(e.id) === key);
      if (!live) return { ok: false, reason: 'missing' };
      const anchored = Number(expectVersion) || 0;
      const liveVersion = Number(live.version) || 1;
      if (anchored > 0 && anchored !== liveVersion) {
        return { ok: false, reason: 'stale', live };
      }
      const fields = typeof patch === 'function' ? await patch(live) : patch;
      if (!fields || typeof fields !== 'object') return { ok: false, reason: 'invalid', live };
      const row = await this._appendEpisodeUnlocked({
        ...live,
        ...fields,
        id: live.id,
        version: liveVersion + 1,
        supersedes: live.id,
        lastTouchedAt: Date.now(),
      });
      return { ok: true, row, live };
    });
  }

  /**
   * 再巩固：同一 id 追加一个更高版本。旧行不动。
   *
   * 2026-12-05 起，`prev` 只用来取 id / day —— 真正的底稿在 L3 锁里重新折叠，
   * 旧快照不再参与内容合并。要版本锚就用第三个参数 `expectVersion`。
   */
  async reinforceEpisode(prev, patch, opts = {}) {
    const res = await this.updateEpisodeById(prev?.id, patch, opts);
    if (!res.ok) {
      const err = new Error(`episode ${prev?.id}: ${res.reason}`);
      err.reason = res.reason;
      throw err;
    }
    return res.row;
  }

  // ── L2 白质 ────────────────────────────────────────────────────────

  /**
   * 从皮层 frontmatter 聚合出路由表。**这是唯一生成 L2 的地方。**
   *
   * 为什么要归并别名：中文没有词边界，`拍照` 和 `自拍` 会指向同一篇，
   * 而用户会说「帮我画一张」——所以每个触发词都存归一化形式，查的时候也归一化。
   */
  async buildRoutes() {
    const docs = await this.listCortex();
    /** @type {Record<string, {rel:string,title:string,bucket:string}>} */
    const routes = {};
    const conflicts = [];
    const skippedGeneric = [];
    /** 触发词全是泛词、因而一条路由都没有的档案。 */
    const noRoute = [];
    /**
     * 每个触发词**全库有几篇档案声明了它**。
     *
     * 为什么要单独记（2026-11-26）：`routes` 是 1 对 1 的（冲突只留先扫到的那篇），
     * 于是预取那边从 `routes` 里数「这个词挂在几篇上」永远得到 1 ——
     * 每个 2 字词都因此拿到「稀有专名」的 +2，两个 2 字词就能凑够门槛，
     * 普通对话里随便撞两个常用词就把档案贴出来。
     *
     * 现在在聚合时如实记下持有篇数，预取按它决定要不要给稀有度加成。
     */
    /** @type {Map<string, Set<string>>} */
    const holders = new Map();
    for (const doc of docs) {
      if (doc.status === 'archived') continue;
      for (const trigger of doc.triggers) {
        const key = normKey(trigger);
        if (key === '' || isGenericTrigger(key)) continue;
        const set = holders.get(key) ?? new Set();
        set.add(doc.rel);
        holders.set(key, set);
      }
    }
    for (const doc of docs) {
      if (doc.status === 'archived') continue;
      let kept = 0;
      for (const trigger of doc.triggers) {
        const key = normKey(trigger);
        if (key === '') continue;
        // 泛词不进路由：它指向的东西太多，占着一个一对一的位置等于没有路由。
        // 全文检索仍然找得到（IDF 会把它压下去），只是它不再当「入口」。
        if (isGenericTrigger(key)) {
          skippedGeneric.push({ key, rel: doc.rel });
          continue;
        }
        if (routes[key] !== undefined && routes[key].rel !== doc.rel) {
          conflicts.push({ key, a: routes[key].rel, b: doc.rel });
          continue;
        }
        kept += 1;
        routes[key] = {
          rel: doc.rel,
          title: doc.title,
          bucket: doc.bucket,
          // updatedAt 是排序依据：L2 预算有限时，近期更新的档案先拿到常驻名额。
          // 不给它的话所有路由的 updatedAt 都是 0，排序退化成「词多者优先」，
          // 于是刚写的新档案永远排在老档案后面。
          updatedAt: doc.updatedAt || 0,
          // 全库持有篇数（≥1）：预取拿它算稀有度权重，别再拿 routes 自身的条数充数。
          holders: Math.max(1, holders.get(key)?.size ?? 1),
        };
      }
      if (kept === 0 && doc.triggers.length > 0) noRoute.push(doc.rel);
    }

    /**
     * 版本链重定向（2026-12-05 补）。
     *
     * 旧档被 supersedes 指向之后仍然「活着」，它的触发词原来会一直把
     * 白质入口钉在旧版上 —— 直达命中的是最新触发词，拿到的却是旧口径。
     * 白质是门牌：门牌应该开向版本链末端那间屋子。
     *
     * 只改目标，不删旧档：旧档仍在皮层里，全文检索还能搜到（带 ⚠、排后面）。
     * 末端被归档 / 找不到就保留原目标，让检索层去标注，不在这里猜。
     */
    const superseded = await this.supersedeIndexFor(docs);
    if (superseded.size > 0) {
      const byRel = new Map(docs.map((d) => [normRel(d.rel), d]));
      const terminalOf = (rel) => {
        let cur = normRel(rel);
        const seen = new Set();
        while (!seen.has(cur)) {
          seen.add(cur);
          const by = superseded.get(cur);
          if (!by?.rel) return cur;
          cur = normRel(by.rel);
        }
        return cur;
      };
      for (const [key, entry] of Object.entries(routes)) {
        const target = terminalOf(entry.rel);
        if (target === normRel(entry.rel)) continue;
        const doc = byRel.get(target);
        if (!doc || doc.status === 'archived') continue;
        routes[key] = {
          ...entry,
          rel: doc.rel,
          title: doc.title,
          bucket: doc.bucket,
          updatedAt: doc.updatedAt || 0,
        };
      }
    }

    return {
      routes,
      conflicts,
      docCount: docs.length,
      skippedGeneric,
      noRoute,
    };
  }

  /** 把聚合结果落盘，并报这次变化。 */
  async saveRoutes(routes) {
    const payload = {
      generatedAt: Date.now(),
      routes,
    };
    await this._write(this.l2Path, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
  }

  /** 读现有的路由表（不重新扫皮层）。 */
  async readRoutes() {
    const text = await readText(this.l2Path);
    if (text === null) return { generatedAt: 0, routes: {} };
    try {
      const parsed = JSON.parse(text);
      return { generatedAt: Number(parsed.generatedAt) || 0, routes: parsed.routes ?? {} };
    } catch {
      return { generatedAt: 0, routes: {} };
    }
  }

  /**
   * 读版本链账本（`index/supersedes.json`）。
   *
   * 形状：`{ updatedAt, edges: { [旧档 rel]: { rel: 取代者 rel, title, at } } }`。
   * 为什么要它：`supersedes` 写在新版 frontmatter 里，新版一被归档、文件搬出
   * cortex，重建索引就扫不到这条边了 —— 旧档会悄悄变回「当前口径」。
   * 归档时把这条边留在这里，重启 / 重建索引以后仍然认得。
   */
  async readSupersedeLedger() {
    const text = await readText(this.supersedesPath);
    if (text === null) return { updatedAt: 0, edges: new Map() };
    try {
      const parsed = JSON.parse(text);
      const edges = new Map();
      for (const [target, edge] of Object.entries(parsed?.edges ?? {})) {
        const t = normRel(target);
        const source = String(edge?.rel ?? '').replace(/\\/g, '/').trim();
        if (t === '' || source === '') continue;
        edges.set(t, {
          rel: source,
          title: String(edge?.title ?? source),
          at: Number(edge?.at) || 0,
        });
      }
      return { updatedAt: Number(parsed?.updatedAt) || 0, edges };
    } catch {
      return { updatedAt: 0, edges: new Map() };
    }
  }

  /**
   * 归档时把「这篇取代过谁」记进账本。
   *
   * 只增不删：源档案以后若被恢复回 cortex，`mergeArchivedSupersedes` 会以
   * frontmatter 为准自动让它让位；这里不做删除判断，免得误伤历史。
   * 同一个旧档被多篇取代时保留 `at` 最近的那次（那才是真的“最后一版”）。
   */
  async rememberSupersedes(doc) {
    const targets = toList(doc?.meta?.supersedes)
      .map((s) => normRel(s))
      .filter((s) => s !== '' && s !== normRel(doc?.rel));
    if (targets.length === 0) return;
    await this.withLock('supersedes', async () => {
      const ledger = await this.readSupersedeLedger();
      const at = Date.now();
      // value 里保留实际路径大小写；key 用 normRel（Windows 折大小写）。
      const source = String(doc.rel ?? '').replace(/\\/g, '/');
      const title = String(doc.meta?.title ?? source);
      let changed = false;
      for (const target of targets) {
        const prev = ledger.edges.get(target);
        if (prev && Number(prev.at) > at) continue;
        if (prev && normRel(prev.rel) === normRel(source) && prev.title === title) continue;
        ledger.edges.set(target, { rel: source, title, at });
        changed = true;
      }
      if (!changed) return;
      const payload = {
        updatedAt: at,
        edges: Object.fromEntries([...ledger.edges.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
      };
      await this._write(this.supersedesPath, `${JSON.stringify(payload, null, 2)}\n`);
    });
  }

  /**
   * 当前全量的取代索引：cortex 里的 frontmatter + 归档账本。
   * 源还在 cortex → frontmatter 说了算；源搬走了 → 账本补上那条边（标 archived）。
   */
  async supersedeIndexFor(docs = null) {
    const list = Array.isArray(docs) ? docs : await this.listCortex();
    const index = buildSupersedeIndex(list);
    const ledger = await this.readSupersedeLedger();
    return mergeArchivedSupersedes(index, ledger.edges, list);
  }

  // ── 心跳 ───────────────────────────────────────────────────────────

  /** 心跳状态的默认形状。读旧文件时缺的字段全用这个补齐，不靠调用方猜。 */
  static beatDefaults() {
    return {
      energy: 0,
      lastBeatAt: 0,
      silentRounds: 0,
      updatedAt: 0,
      // ── 心率 v2：四个源 ────────────────────────────────────────────
      // 不存「曲线的历史」，只存「每个源最后一次结算的值 + 那一刻」。
      // 总心率 = tonic + tension + spike − rebound（见 heart.js）。
      hr: 0,
      hrAt: 0,
      /** 长期惯性：被接住会暖一点，1 小时半衰期往 0 回。 */
      baselineBoost: 0,
      /** 张力 0~1：他还在不在、这段对话还算不算在进行。折合 BPM = t × 22。 */
      tension: 0,
      tensionAt: 0,
      /** 张力的临时地板（吃醋余怒 / 等回信），过期照常泄漏。 */
      tensionFloor: 0,
      tensionFloorUntil: 0,
      /** 他最后一次说话的时刻。张力泄漏看它，不看「上一条消息」。 */
      lastPartnerAt: 0,
      /** 冲击：值 + 半衰期（分钟）+ 那一刻。 */
      spike: 0,
      spikeAt: 0,
      spikeHalf: 2,
      /** 冲击的峰值与峰值时刻：rebound 靠它判断「大情绪过去了没有」。 */
      spikePeak: 0,
      spikePeakAt: 0,
      /** 反弹：正数表示往下压。 */
      rebound: 0,
      reboundAt: 0,
      /** 期望：她主动开口之后、等到回话之前。 */
      awaiting: 0,
      // ── 睡觉询问（2026-11-08）────────────────────────────────────
      /** 上次问她「睡不睡」是什么时候。冷却用。2026-11-13 起只作历史，不再写入。 */
      lastSleepAskAt: 0,
      /** 上次醒来是什么时候。被打断之后半小时别急着再问。 */
      lastWakeAt: 0,
      /** 短睡（<30 分钟）被打断的时刻与当天次数。 */
      shortWakeAt: 0,
      shortWakeCount: 0,
      shortWakeDay: '',
      // ── 入睡（2026-11-13：全本地，不再问模型）────────────────────
      /**
       * 困倦时连掷几次没掷中。到 6 次兜底直接睡（见 rollDrowsySleep）。
       * 醒来或精神回到困倦线以上就清零。
       */
      drowsyRolls: 0,
      /**
       * 她说了晚安之后排的入睡时刻（毫秒）。0 = 没排。
       * 必须有这个字段而不是只靠 setTimeout：半夜重开 DSH 定时器就没了。
       */
      pendingSleepAt: 0,
      /** 排期时算好的睡多久（按缺口），到点直接用，免得那会儿再算一遍。 */
      pendingSleepHours: 0,
      /** 排期时她说的是哪句话（截断）。只给面板/日志排查用，不进注入。 */
      pendingSleepFrom: '',
      /** 习惯化：同类事件十分钟内第 n 次递减。{ [event]: { n, lastAt } } */
      habit: {},
      lastPulse: '',
      lastPulseAt: 0,
      // ── 心情 v2：两条轴 ────────────────────────────────────────────
      /** 快轴：今天的心情，2 小时半衰期。事件只写它。 */
      moodFast: 0,
      moodFastAt: 0,
      /** 慢轴：这段关系的底色，2.5 天渗透。只被快轴的长期积分推动。 */
      moodSlow: 0,
      moodSlowAt: 0,
      /** 旧字段：0.35×fast + 0.65×slow 的缓存值，兼容老读法。 */
      mood: 0,
      moodAt: 0,
      lastMoodEvent: '',
      lastMoodEventAt: 0,
      lastOpenAt: 0,
      lastReplyAt: 0,
      awaitingReplySince: 0,
      // 主人最近一次在哪个通道出现。持久化，插件重载后也不会失忆。
      lastDshAt: 0,
      lastQqAt: 0,
      // 主人最近一句话（截断）。给独处室一点「他刚才在忙什么」的情景。
      lastUserText: '',
      lastUserTextAt: 0,
      lastUserTextFrom: '',
      openDay: '',
      openCount: 0,
      // 睡眠 / 清醒：开关就是它们。asleep 时能量不按醒着的方式掉。
      phase: 'awake',
      sleepAt: 0,
      // 入睡那一刻的精神。睡着后的回复从这格往上加，
      // 不是「重算成睡了多久 × 10」—— 后者睡短了等于白睡（见 heartbeat.asleepEnergy）。
      sleepAtEnergy: 0,
      // 自己决定睡之后：计划几点醒（自然醒有浮动）。0 = 没计划。
      wakeAt: 0,
      sleepPlanHours: 0,
      // `recent` 2026-11-10 停用（见 readBeat 里的说明）。默认值里也不给了 ——
      // 空数组虽然只有两个字节，但它会让新写出来的文件里永远挂着一个没人读的键。
      // 最近 24 小时当过开口由头的 L3 条目（只记 id + 时间）。
      recentTopics: [],
      awakeAt: 0,
      sleepHours: 0,
      lastAttemptAt: 0,
      // 调度器最后一次看表的时间。面板可以据此说「还活着」。
      lastTickAt: 0,
    };
  }

  async readBeat() {
    const defaults = ForeverStore.beatDefaults();
    const text = await readText(this.beatPath);
    if (text === null) {
      this._beatCorrupt = false;
      return defaults;
    }
    // 空文件 = 上次写到一半就死了，里面一个字都没有，没什么可丢的。
    if (text.trim() === '') return defaults;
    try {
      const parsed = JSON.parse(text);
      const num = (v, fallback = 0) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
      };
      const clamp01 = (v) => Math.min(1, Math.max(0, num(v)));
      const out = {
        ...defaults,
        energy: num(parsed.energy),
        lastBeatAt: num(parsed.lastBeatAt),
        silentRounds: num(parsed.silentRounds),
        updatedAt: num(parsed.updatedAt),
        hr: num(parsed.hr),
        hrAt: num(parsed.hrAt),
        baselineBoost: num(parsed.baselineBoost),
        // 心率 v2 四源。旧 state 里没有这些字段，读出来是 0 ——
        // 迁移由 migrateBeatV2 一次性补齐（见下）。
        tension: clamp01(parsed.tension),
        tensionAt: num(parsed.tensionAt),
        tensionFloor: clamp01(parsed.tensionFloor),
        tensionFloorUntil: num(parsed.tensionFloorUntil),
        lastPartnerAt: num(parsed.lastPartnerAt),
        spike: num(parsed.spike),
        spikeAt: num(parsed.spikeAt),
        spikeHalf: num(parsed.spikeHalf, defaults.spikeHalf),
        spikePeak: num(parsed.spikePeak),
        spikePeakAt: num(parsed.spikePeakAt),
        rebound: num(parsed.rebound),
        reboundAt: num(parsed.reboundAt),
        awaiting: num(parsed.awaiting),
        lastSleepAskAt: num(parsed.lastSleepAskAt),
        lastWakeAt: num(parsed.lastWakeAt),
        shortWakeAt: num(parsed.shortWakeAt),
        shortWakeCount: num(parsed.shortWakeCount),
        shortWakeDay: String(parsed.shortWakeDay ?? ''),
        drowsyRolls: num(parsed.drowsyRolls),
        pendingSleepAt: num(parsed.pendingSleepAt),
        pendingSleepHours: num(parsed.pendingSleepHours),
        pendingSleepFrom: String(parsed.pendingSleepFrom ?? ''),
        habit: parsed.habit && typeof parsed.habit === 'object' && !Array.isArray(parsed.habit)
          ? parsed.habit
          : {},
        lastPulse: String(parsed.lastPulse ?? ''),
        lastPulseAt: num(parsed.lastPulseAt),
        // 心情 v2 双轴。旧 state 只有 mood，迁移时拆成 fast/slow。
        moodFast: num(parsed.moodFast),
        moodFastAt: num(parsed.moodFastAt),
        moodSlow: num(parsed.moodSlow),
        moodSlowAt: num(parsed.moodSlowAt),
        mood: num(parsed.mood),
        moodAt: num(parsed.moodAt),
        lastMoodEvent: String(parsed.lastMoodEvent ?? ''),
        lastMoodEventAt: num(parsed.lastMoodEventAt),
        lastOpenAt: num(parsed.lastOpenAt),
        lastReplyAt: num(parsed.lastReplyAt),
        awaitingReplySince: num(parsed.awaitingReplySince),
        lastDshAt: num(parsed.lastDshAt),
        lastQqAt: num(parsed.lastQqAt),
        lastUserText: String(parsed.lastUserText ?? ''),
        lastUserTextAt: num(parsed.lastUserTextAt),
        lastUserTextFrom: String(parsed.lastUserTextFrom ?? ''),
        openDay: String(parsed.openDay ?? ''),
        openCount: num(parsed.openCount),
        /**
         * 最近 24 小时当过「开口由头」的 L3 条目：`[{ id, at }]`。
         *
         * ── 为什么要有（2026-11-10 主人定）──
         *
         * `pickTopic` 是纯排序，每次挑「最该被想起的那条」。于是那条老近况
         * 只要还没退场就会一直赢 —— 同一天连着三次开口，三次都在问同一件事。
         *
         * 这里只记 id 和时间，不记内容：几十字节，涨不上去。
         * 超过 24 小时的在读的时候顺手丢掉，不需要单独的清理函数。
         */
        recentTopics: (Array.isArray(parsed.recentTopics) ? parsed.recentTopics : [])
          .filter((r) => r && typeof r.id === 'string' && r.id !== '')
          .map((r) => ({ id: String(r.id), at: num(r.at) }))
          .filter((r) => r.at > 0 && Date.now() - r.at < 24 * 3600 * 1000)
          .slice(-12),
        phase: String(parsed.phase ?? defaults.phase),
        sleepAt: num(parsed.sleepAt),
        sleepAtEnergy: num(parsed.sleepAtEnergy),
        wakeAt: num(parsed.wakeAt),
        sleepPlanHours: num(parsed.sleepPlanHours),
        /**
         * `recent` 2026-11-10 停用：**不再读进来**。
         *
         * 它原来是「跨会话最近 6 条」的缓冲，喂给独处室那段 prompt。
         * 那段砍掉之后这个字段一个读者都没有了 —— 真库上它占 775 字节，
         * 是 `state.json` 里最大的一块，每次心跳都跟着重写一遍。
         *
         * 「自动清理」在这里发生：读的时候不带进来，下次 `writeBeat` 全量覆盖
         * 就把它从文件里抹掉了。不需要额外写一个清理函数。
         */
        awakeAt: num(parsed.awakeAt),
        sleepHours: num(parsed.sleepHours),
        lastAttemptAt: num(parsed.lastAttemptAt),
        lastTickAt: num(parsed.lastTickAt),
      };
      const result = ForeverStore.migrateBeatV2(out, parsed);
      // 读到好的就记下来：下一次真碰上坏文件，至少有「刚才还好的那一份」可用。
      this._beatCache = result;
      this._beatCorrupt = false;
      return result;
    } catch (err) {
      /**
       * ── 解析失败（2026-11-26 #16）──
       *
       * 以前这里静默 `return defaults`：精神/心情/张力全部归零，
       * 而且下一轮 tick 会把这堆零原样写回磁盘 —— 一次半截写就让几天的
       * 情绪底色清零，还查不出来是哪一步干的。
       *
       * 现在：有内存缓存就用缓存（顶多少结算几分钟），没有就标记为坏、
       * 让 **写回** 那一步抛错 —— 宁可这一轮不记账，也不拿零值覆盖。
       * 坏文件原样留在磁盘上，人可以自己去看、自己决定删不删。
       */
      this._beatCorrupt = true;
      this.log(`心跳状态解析失败（state.json 可能是半截文件）：${err?.message ?? err}`);
      if (this._beatCache) {
        /**
         * 有内存里的「最近一份好的」就用它，并且**允许继续写**：
         * 下一次写回会把坏文件换成这份缓存 + 这次的变化，等于自动修复。
         * 丢的最多是「上次读到现在」那几秒的结算 —— 比清零三天的心情好得多。
         */
        this._beatCorrupt = false;
        this.log('用内存里的最近一份心跳状态继续（下次写回会修好文件）');
        return { ...this._beatCache };
      }
      const boom = new Error(`心跳状态文件损坏，拒绝用零值覆盖：${this.beatPath}`);
      boom.code = 'BEAT_CORRUPT';
      throw boom;
    }
  }

  /**
   * 一次性迁移到心率/心情 v2。
   *
   * 判据是「旧 state 里有 hr/mood，但没有 v2 的源字段」。迁移只跑一次：
   * 补好之后 tension 之类的字段就都存在了（哪怕是 0），下次不会再进。
   *
   * 迁些什么：
   *   · `tension.t = 0.3` 而不是 0 —— 她此刻可能正处在对话里，从零起步会
   *     突然掉一截心率，看起来像「改了代码人就凉了」。
   *   · 旧 `mood` 同时写进 fast 和 slow，**不折半**。
   *     折半听着像「那个数是两者混合，各取一半最公正」，但实际效果是
   *     迁移当天 valence 直接掉一半 —— 主人看到的是「改了代码，她的心情腰斩了」。
   *     写同一个值更稳：之后快轴按 2 小时掉、慢轴按 2.5 天掉，两者自己会分开。
   *   · `lastPartnerAt` 从 `lastDshAt/lastQqAt` 里取大的，让第一次张力泄漏有依据。
   *   · `awaiting` 从 `awaitingReplySince` 接过来，别让「正在等」这件事丢失。
   */
  static migrateBeatV2(state, raw) {
    const hasV2 =
      raw &&
      (raw.tension !== undefined ||
        raw.moodFast !== undefined ||
        raw.spike !== undefined ||
        raw.habit !== undefined);
    if (hasV2) return state;
    const now = Date.now();
    const mood = Number(state.mood) || 0;
    const partner = Math.max(Number(state.lastDshAt) || 0, Number(state.lastQqAt) || 0);
    return {
      ...state,
      tension: 0.3,
      tensionAt: now,
      tensionFloor: 0,
      tensionFloorUntil: 0,
      lastPartnerAt: partner,
      spike: 0,
      spikeAt: now,
      spikeHalf: 2,
      spikePeak: 0,
      spikePeakAt: 0,
      rebound: 0,
      reboundAt: 0,
      awaiting: Number(state.awaitingReplySince) || 0,
      habit: {},
      moodFast: Math.round(mood * 10) / 10,
      moodFastAt: Number(state.moodAt) || now,
      moodSlow: Math.round(mood * 10) / 10,
      moodSlowAt: Number(state.moodAt) || now,
    };
  }

  async writeBeat(state) {
    if (this._beatCorrupt) {
      // 磁盘上那份解析不了，又没缓存：这时候写什么都是「用新值盖掉未知的旧值」。
      // 抛出去让这一轮跳过写盘；下一次读到好文件后这个标记会自己清掉。
      const boom = new Error('心跳状态文件损坏，本轮不写回（避免把旧状态覆盖成默认值）');
      boom.code = 'BEAT_CORRUPT';
      throw boom;
    }
    const payload = { ...ForeverStore.beatDefaults(), ...state, updatedAt: Date.now() };
    await this._write(this.beatPath, `${JSON.stringify(payload, null, 2)}\n`);
    this._beatCache = payload;
    return payload;
  }

  /** 追加一条心跳日志。只追加，不改旧行 —— 那是她自己的时间线。 */
  async appendBeatLog(entry) {
    await this._append(this.beatLogPath, entry);
  }

  /** 读最近 N 条心跳日志（旧 → 新）。文件不存在返回 []。 */
  async readBeatLog(limit = 50) {
    const text = await readText(this.beatLogPath);
    if (!text) return [];
    const lines = text.split(/\r?\n/).filter(Boolean);
    const n = Math.max(1, Math.min(2000, Number(limit) || 50));
    const out = [];
    for (const line of lines.slice(-n)) {
      try {
        out.push(JSON.parse(line));
      } catch {
        /* 坏一行不影响其它行 */
      }
    }
    return out;
  }

  /** 主动开口的发件箱：面板与桌面通知都读它。 */
  async readBeatOutbox(limit = 20) {
    const text = await readText(this.beatOutboxPath);
    if (!text) return [];
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
      const n = Math.max(1, Math.min(100, Number(limit) || 20));
      return list.slice(-n);
    } catch {
      return [];
    }
  }

  /** 推一条进发件箱，只留最近 30 条。 */
  async pushBeatOutbox(entry, limit = 30) {
    const list = await this.readBeatOutbox(100);
    list.push(entry);
    const keep = list.slice(-Math.max(1, Math.min(100, Number(limit) || 30)));
    await this._write(this.beatOutboxPath, `${JSON.stringify(keep, null, 2)}\n`);
    return keep;
  }
}

/**
 * Windows 的设备名。它们**不是普通文件名** —— 不管在哪个目录，
 * `nul`、`con`、`com1` 打开的都是设备，创建同名文件会失败、读会读到空。
 *
 * 老写法在这里会造出「打不开也删不掉」的死档案：模型存了一篇《NUL 是啥》，
 * 文件建不出来（或者建出来立刻消失），但路由和记忆里的人名还在。
 * 命中就加个前缀，让它变成一个普通名字。
 */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 把标题转成文件名。中文保留（Windows/NTFS 支持），只清掉危险字符。
 *
 * ── 2026-11-26 #26：三处加固 ──
 * 1. **连续点号折成一个 `-`**。`v1..v2` 这种标题原来会原样落成
 *    `v1..v2.md` —— 字面上就带一个上级目录符，之后无论读、改还是删，
 *    都被路径校验判成越界，等于一篇打不开也删不掉的死档案。
 *    首尾的点号也一起去掉（Windows 不允许文件名以点结尾）。
 * 2. **按码点截断**。原来 `.slice(0, 60)` 切的是 UTF-16 单元，第 60 位
 *    正好落在一个 Emoji 中间时，会劈出半个代理对 —— 文件名变成乱码，
 *    而且和 frontmatter 里的标题再也对不上。
 * 3. **Windows 保留设备名加前缀**，理由见上面那个正则。
 */
export function slugify(title) {
  let s = String(title ?? '')
    .trim()
    // 文件系统保留字符 + 控制字符
    .replace(/[\\/:*?"<>|]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    // 连续点号：`v1..v2` → `v1-v2`
    .replace(/\.{2,}/g, '-')
    // 空白折成横线
    .replace(/\s+/g, '-')
    // 首尾的点、空白、横线（Windows 不允许以点/空格结尾；前后横线只会让名字变丑）
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
  if (WINDOWS_RESERVED_RE.test(s)) s = `_${s}`;
  return [...s].slice(0, 60).join('');
}

/**
 * 皮层分组名净化。
 *
 * 允许中文 —— 主人要建「对话」这种名字，按纯 ASCII 过滤会把它整条滤没。
 * 只挡真正危险的：路径分隔符（会逃出 cortex）、父目录符号、Windows 保留字符、
 * 控制字符、首尾的点和空格（Windows 目录名不允许以它们结尾）、设备名（#26）。
 */
export function sanitizeBucketName(name) {
  let s = String(name ?? '').trim();
  if (s === '') throw new Error('分组名不能为空');
  s = s
    // 路径分隔与父目录符号：这两个是唯一能逃出 cortex 的东西，直接删
    .replace(/[\\/]/g, '')
    // Windows 文件名保留字符
    .replace(/[:*?"<>|]/g, '')
    // 控制字符
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    // 首尾的点、空格（Windows 不允许）
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (s === '' || s === '.' || s === '..') throw new Error('分组名不合法');
  if ([...s].length > 32) throw new Error('分组名最多 32 个字符');
  // 设备名（#26）：`con` 这种目录在 Windows 上建不出来，建不出来还会被当成
  // 「已经存在」或者直接失败 —— 加前缀变普通名字，比报错让人莫名其妙好。
  if (WINDOWS_RESERVED_RE.test(s)) s = `_${s}`;
  return s;
}
