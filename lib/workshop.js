/**
 * 工坊：技能自进化的落脚点。**不是 L5。**
 *
 * ── 为什么不做第六层 ──
 *
 * L0–L4 量的是「进不进注入 / 会不会淡」，技能三样都不沾：不进注入、不衰减、
 * 不参与检索。硬塞进去，最先崩的是 L2 白质（词 → 档案的路由）——技能文档
 * 长得像档案但不是档案，混进去召回质量直接掉。
 *
 * 再说写权：记忆是单一写者，技能必须是「提案 → 回测 → 采纳」的审稿门。
 * 两套写权塞进一个梯子，等于在记忆里长出一个异质器官。
 *
 * 所以它是**并列的子系统**：读 L3/L4 当证据，产出提案，人点了才写进
 * `$DSH_HOME/skills`。真要有编号，那是 S1，不是 L5。
 *
 * ── 这一版有什么、没什么 ──
 *
 * 有：列技能、读技能、提案（带证据引用与落盘）、列提案、采纳（带旧版备份）。
 * 没有：自动回测台。**现在「证据」只是引用，不是跑过的证明** —— 别把它当回测。
 */
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { dataDirOf } from './model.js';

export function dshHomeOf() {
  return String(process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh');
}

export function skillsDirOf() {
  return join(dshHomeOf(), 'skills');
}

export function workshopDirOf(settings) {
  return join(dataDirOf(settings), 'workshop');
}

/**
 * 技能名的唯一判据。
 *
 * ── 为什么必须严格（2026-11-26，#05）──
 * 旧版 `readSkill(name)` 直接 `join(dir, `${name}.md`)`，传 `../../README`
 * 就能读技能目录外的任意 `.md`；`proposeSkill` 只过滤斜杠和空格，
 * `name: '..'` 会得到 `slug = '..'`。技能目录是我会去读的代码区，
 * 不是记忆正文 —— 越界读等于把别的文件伪装成技能教给我。
 *
 * 规则：中文/字母/数字开头，只允许中文/字母/数字/`.`/`_`/`-`，最长 64；
 * 额外禁止 `..`（允许 `.` 是为了 `v1.2` 这类名字）。
 */
const SKILL_NAME_RE = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5._-]{0,63}$/;

export function assertSkillName(name) {
  const clean = String(name ?? '').trim();
  if (!SKILL_NAME_RE.test(clean) || clean.includes('..')) return null;
  return clean;
}

/** 目标必须真的落在技能目录里面（纵深防御：即使名字校验被绕过也走不出去）。 */
function isInsideSkills(target) {
  const base = resolve(skillsDirOf());
  const full = resolve(target);
  return full === base || full.startsWith(base + sep);
}

/** 极简 frontmatter 解析：只认 `key: value`，顺便处理 `>` / `|` 折叠块。 */
function frontmatter(text) {
  const raw = String(text ?? '');
  if (!raw.startsWith('---')) return { meta: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end < 0) return { meta: {}, body: raw };
  const head = raw.slice(3, end).split('\n');
  const meta = {};
  for (let i = 0; i < head.length; i += 1) {
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(head[i]);
    if (!m) continue;
    let value = m[2].trim();
    // `description: >-` 这类折叠块：真值在缩进行里。不接住的话描述会变成 ">-"。
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('|');
      const lines = [];
      while (i + 1 < head.length && /^\s+\S/.test(head[i + 1])) {
        lines.push(head[i + 1].trim());
        i += 1;
      }
      value = lines.join(folded ? '\n' : ' ');
    }
    meta[m[1]] = value.replace(/^["']|["']$/g, '');
  }
  return { meta, body: raw.slice(end + 4).replace(/^\n/, '') };
}

export async function listSkills() {
  const dir = skillsDirOf();
  let names = [];
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of names) {
    const name = entry.isDirectory() ? entry.name : entry.name.replace(/\.md$/i, '');
    const file = entry.isDirectory() ? join(dir, entry.name, 'SKILL.md') : join(dir, entry.name);
    let raw = '';
    let chars = 0;
    let updatedAt = 0;
    try {
      raw = await readFile(file, 'utf8');
      chars = raw.length;
      updatedAt = (await stat(file)).mtimeMs;
    } catch {
      continue;
    }
    const { meta } = frontmatter(raw);
    out.push({ name, title: meta.name ?? name, description: meta.description ?? '', chars, updatedAt });
  }
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return out;
}

export async function readSkill(name) {
  const clean = assertSkillName(name);
  if (clean === null) return { ok: false, error: `技能名不合法：${name}` };
  const dir = resolve(skillsDirOf());
  const candidates = [join(dir, clean, 'SKILL.md'), join(dir, `${clean}.md`)];
  for (const file of candidates) {
    if (!isInsideSkills(file)) continue;
    try {
      const raw = await readFile(file, 'utf8');
      const { meta, body } = frontmatter(raw);
      return { ok: true, name: clean, file, meta, body, chars: raw.length };
    } catch {
      /* 试下一个 */
    }
  }
  return { ok: false, error: `没有这个技能：${name}` };
}

/** 提案：写进 workshop/proposals，**不动 skills 目录**。 */
export async function proposeSkill(settings, { name, body, evidence = [], note = '' } = {}) {
  const slug = assertSkillName(name);
  if (slug === null) {
    return { ok: false, error: '技能名不合法：只用中文/字母/数字开头，允许 . _ -，且不许出现 ..' };
  }
  const text = String(body ?? '').trim();
  if (text.length < 20) return { ok: false, error: '提案正文太短（至少 20 字符）' };
  const at = Date.now();
  const id = `p_${at.toString(36)}`;
  const file = join(workshopDirOf(settings), 'proposals', `${slug}-${id}.md`);
  await mkdir(join(workshopDirOf(settings), 'proposals'), { recursive: true });
  const refs = (Array.isArray(evidence) ? evidence : [evidence]).filter(Boolean).map(String);
  const doc = [
    '---',
    `id: ${id}`,
    `name: ${slug}`,
    `status: proposed`,
    `at: ${at}`,
    `evidence: ${JSON.stringify(refs)}`,
    `note: ${JSON.stringify(String(note ?? ''))}`,
    '---',
    '',
    text,
    '',
  ].join('\n');
  await writeFile(file, doc, 'utf8');
  return { ok: true, id, name: slug, file, evidence: refs.length, chars: text.length };
}

export async function listProposals(settings, limit = 20, { status } = {}) {
  const dir = join(workshopDirOf(settings), 'proposals');
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const f of files.slice(-limit * 2)) {
    try {
      const raw = await readFile(join(dir, f), 'utf8');
      const { meta, body } = frontmatter(raw);
      const row = {
        file: f,
        id: meta.id ?? '',
        name: meta.name ?? f,
        status: meta.status ?? 'proposed',
        note: String(meta.note ?? ''),
        at: Number(meta.at) || 0,
        // 面板要能说「这条有多长」，不然一份几千字的提案和一句话的天生长得一样。
        chars: body.trim().length,
        evidence: meta.evidence ?? '[]',
      };
      // 面板只要待确认的：结过案的（已采纳 / 已丢弃）再列出来只会让人以为还没处理。
      if (status && row.status !== status) continue;
      out.push(row);
    } catch {
      /* 跳过坏文件 */
    }
  }
  return out.slice(-limit).reverse();
}

/**
 * 按 id 找到提案文件（面板与采纳共用）。
 *
 * `id` 必须**精确**命中 `<slug>-<id>.md`：旧版 `files.find(f => f.includes(id))`
 * 在 id 为空时 `includes('')` 恒真，会直接拿到目录里第一个提案（#05）。
 */
async function findProposalFile(settings, id) {
  const pickId = String(id ?? '').trim();
  if (pickId === '') return { ok: false, error: '缺少提案 id（用 proposals 列出来再选）' };
  if (!/^[A-Za-z0-9._-]+$/.test(pickId)) return { ok: false, error: `提案 id 不合法：${pickId}` };
  const dir = resolve(workshopDirOf(settings), 'proposals');
  let files = [];
  try {
    files = await readdir(dir);
  } catch {
    return { ok: false, error: '工坊里还没有提案' };
  }
  const picked = files.find((f) => f.endsWith(`-${pickId}.md`));
  if (!picked) return { ok: false, error: `找不到提案：${pickId}` };
  const file = resolve(dir, picked);
  if (!file.startsWith(dir + sep)) return { ok: false, error: '提案路径越界，已拒绝' };
  const raw = await readFile(file, 'utf8');
  const { meta, body } = frontmatter(raw);
  if (String(meta.id ?? '').trim() !== pickId) {
    return { ok: false, error: `提案 id 与文件内容对不上：${pickId}` };
  }
  return { ok: true, id: pickId, file, raw, meta, body };
}

/**
 * 读一份提案的全文 —— 给面板的「预览全文」用（2026-11-26 #27）。
 *
 * 为什么单独一条：主人确认的就是这段字，只能给摘要等于让他签空白支票。
 */
export async function readProposal(settings, { id } = {}) {
  const found = await findProposalFile(settings, id);
  if (!found.ok) return found;
  let evidence = [];
  try {
    evidence = JSON.parse(String(found.meta.evidence ?? '[]'));
  } catch {
    evidence = [];
  }
  return {
    ok: true,
    id: found.id,
    name: String(found.meta.name ?? ''),
    status: String(found.meta.status ?? 'proposed'),
    note: String(found.meta.note ?? ''),
    evidence: Array.isArray(evidence) ? evidence : [],
    body: found.body.trim(),
    chars: found.body.trim().length,
  };
}

/** 丢弃一份提案：只改状态，不删文件（留着能回答「这条当初为什么没要」）。 */
export async function rejectProposal(settings, { id, reason = '' } = {}) {
  const found = await findProposalFile(settings, id);
  if (!found.ok) return found;
  const status = String(found.meta.status ?? 'proposed');
  if (status !== 'proposed') return { ok: false, error: `这条提案已经结过案了（${status}）` };
  const note = String(found.meta.note ?? '');
  const nextNote = String(reason ?? '').trim() || note;
  let raw = found.raw.replace(/^status: proposed$/m, 'status: rejected');
  // 丢弃原因跟着写回 frontmatter：下次再做同样的梦，能看到上次为什么没要。
  if (String(reason ?? '').trim() !== '') {
    raw = raw.replace(/^note: .*$/m, `note: ${JSON.stringify(nextNote)}`);
  }
  await writeFile(found.file, raw, 'utf8');
  return { ok: true, id: found.id, status: 'rejected' };
}

/**
 * 采纳：把提案写进 `$DSH_HOME/skills/<name>/SKILL.md`。
 *
 * ── 2026-11-26（#05）──
 * · `id` 必填，且必须精确命中 `<slug>-<id>.md`。旧版 `files.find(f => f.includes(id))`
 *   在 `id` 为空时 `includes('')` 恒真，会直接采纳目录里第一个提案。
 * · 落点再做一次 `resolve` 前缀校验，确认真的在 skills 目录里。
 * · 旧版**先备份**到 workshop/versions/，所以「回滚」永远是复制回来一行的事。
 *
 * 主人 2026-11-26 授权：模型可以自主采纳，不用每次等他点确认。
 * 但 `confirm: true` 这个护栏保留 —— 它是「我确定要写」，不是「他同意了」。
 */
export async function adoptProposal(settings, { id, confirm } = {}) {
  if (confirm !== true) return { ok: false, error: '采纳要显式确认：confirm: true' };
  const found = await findProposalFile(settings, id);
  if (!found.ok) return { ok: false, error: found.error };
  const { meta, body, raw, file: proposalFile } = found;
  const status = String(meta.status ?? 'proposed');
  if (status !== 'proposed') return { ok: false, error: `这条提案已经结过案了（${status}）` };
  const slug = assertSkillName(meta.name);
  if (slug === null) return { ok: false, error: `提案里的技能名不合法：${meta.name ?? '(空)'}` };
  const targetDir = resolve(skillsDirOf(), slug);
  const target = join(targetDir, 'SKILL.md');
  if (!isInsideSkills(target)) return { ok: false, error: '目标路径越界，已拒绝' };
  const versions = join(workshopDirOf(settings), 'versions');
  await mkdir(targetDir, { recursive: true });
  await mkdir(versions, { recursive: true });
  let backup = null;
  try {
    const previous = await readFile(target, 'utf8');
    backup = join(versions, `${slug}-${Date.now()}.md`);
    await writeFile(backup, previous, 'utf8');
  } catch {
    /* 第一次装：没有旧版，不用备份 */
  }
  const head = ['---', `name: ${slug}`, 'description: ' + JSON.stringify(String(meta.note ?? slug).slice(0, 120)), '---', ''].join('\n');
  await writeFile(target, `${head}${body.trim()}\n`, 'utf8');
  // 提案归档：标记已采纳（改状态，不删文件）
  await writeFile(proposalFile, raw.replace(/^status: proposed$/m, 'status: adopted'), 'utf8');
  return { ok: true, name: slug, file: target, backup, chars: body.length };
}
