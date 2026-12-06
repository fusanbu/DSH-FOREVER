/**
 * 技能工坊的边界：#05 的回归钉子。
 *   node verify-workshop.mjs
 *
 * 主人 2026-11-26 的原话：技能可以自主写，但**不许碰到别的软件/插件/记忆系统**。
 * 所以这里钉的不是「模型不许 adopt」（他授权了），而是：
 *   · 技能名不许带 `..`、斜杠、以点开头；
 *   · 读/写落点必须真的在 `$DSH_HOME/skills` 里面；
 *   · adopt 必须拿到精确的提案 id，空 id 不再命中目录里第一个提案；
 *   · 模型侧 `forever_skill` 仍保留 adopt（授权生效），但同样走上面的校验。
 *
 * 全部用临时 DSH_HOME 与临时 dataDir，不碰真实 ~/.dsh。
 */
import { mkdtemp, rm, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_SETTINGS } from '../lib/model.js';
import { SearchLedger } from '../lib/budget.js';
import { buildTools } from '../lib/tools.js';
import {
  skillsDirOf,
  workshopDirOf,
  readSkill,
  proposeSkill,
  listProposals,
  adoptProposal,
} from '../lib/workshop.js';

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

const home = await mkdtemp(join(tmpdir(), 'forever-skill-home-'));
const dataDir = await mkdtemp(join(tmpdir(), 'forever-skill-data-'));
process.env.DSH_HOME = home;
const settings = { ...DEFAULT_SETTINGS, dataDir };

try {
  const skillsDir = skillsDirOf();
  await mkdir(join(skillsDir, 'good'), { recursive: true });
  await writeFile(
    join(skillsDir, 'good', 'SKILL.md'),
    ['---', 'name: good', 'description: 一个正常技能', '---', '', '# good', '', '原始正文', ''].join('\n'),
    'utf8',
  );

  console.log('\n【1】正常技能能读');
  const good = await readSkill('good');
  ok('读到了', good.ok === true && good.body.includes('原始正文'), good.file ?? good.error);

  console.log('\n【2】路径穿越全部拒绝');
  for (const bad of ['../../README', '..', '../outside', 'a/b', 'good/../../x', 'good\\..\\x', '.hidden']) {
    const r = await readSkill(bad);
    ok(`拒绝 readSkill(${JSON.stringify(bad)})`, r.ok === false, r.error ?? '');
  }

  console.log('\n【3】提案名不合法直接拒');
  for (const bad of ['..', '../x', 'a/b', 'a b', '-bad', '.bad']) {
    const r = await proposeSkill(settings, { name: bad, body: '这是一段足够长的提案正文，用来测试名字校验。' });
    ok(`拒绝 propose(${JSON.stringify(bad)})`, r.ok === false, r.error ?? '');
  }

  console.log('\n【4】合法提案与精确 id 采纳');
  const p1 = await proposeSkill(settings, {
    name: 'good',
    body: '# good\n\n# 新版正文\n\n这是提案带来的新内容。',
    evidence: ['chat-1'],
    note: '测试提案',
  });
  ok('提案落盘', p1.ok === true, p1.id ?? p1.error);
  const listed = await listProposals(settings, 10);
  ok('提案列表里有它', listed.some((p) => p.id === p1.id), JSON.stringify(listed));

  const noConfirm = await adoptProposal(settings, { id: p1.id });
  ok('没 confirm 被拒', noConfirm.ok === false, noConfirm.error ?? '');
  const emptyId = await adoptProposal(settings, { id: '', confirm: true });
  ok('空 id 被拒（不再命中第一个提案）', emptyId.ok === false, emptyId.error ?? '');
  const missing = await adoptProposal(settings, { id: 'p_nope', confirm: true });
  ok('不存在的 id 被拒', missing.ok === false, missing.error ?? '');

  const adopted = await adoptProposal(settings, { id: p1.id, confirm: true });
  ok('采纳成功', adopted.ok === true, adopted.file ?? adopted.error);
  ok('写进了 skills/good/SKILL.md', String(adopted.file ?? '').replace(/\\/g, '/').endsWith('skills/good/SKILL.md'), String(adopted.file));
  const after = await readSkill('good');
  ok('技能正文已更新', after.ok === true && after.body.includes('新版正文'));

  console.log('\n【5】再次采纳：旧版有备份，且备份在 workshop/versions');
  await new Promise((r) => setTimeout(r, 5));
  const p2 = await proposeSkill(settings, {
    name: 'good',
    body: '# good\n\n# 第三版正文\n\n又一次更新。',
    note: '第二次提案',
  });
  const adopted2 = await adoptProposal(settings, { id: p2.id, confirm: true });
  ok('第二次采纳成功', adopted2.ok === true);
  ok('有旧版备份', Boolean(adopted2.backup), String(adopted2.backup));
  if (adopted2.backup) {
    const b = await stat(adopted2.backup);
    ok('备份文件存在', b.isFile());
    ok(
      '备份在 workshop/versions 下',
      String(adopted2.backup).replace(/\\/g, '/').includes('/workshop/versions/'),
      String(adopted2.backup),
    );
  }

  console.log('\n【6】模型侧工具：adopt 仍开放，但一样守边界');
  const store = {
    ready: true,
    async loadEpisodes() {
      return { episodes: [], lines: 0 };
    },
  };
  const tools = buildTools({
    store: () => store,
    getSettings: () => settings,
    saveSettings: async () => settings,
    ledger: new SearchLedger(),
  });
  const skillTool = tools.find((t) => t.name === 'forever_skill');
  ok('forever_skill 还在', Boolean(skillTool));
  ok(
    'action 枚举里保留 adopt（主人授权）',
    Array.isArray(skillTool?.parameters?.properties?.action?.enum) &&
      skillTool.parameters.properties.action.enum.includes('adopt'),
    JSON.stringify(skillTool?.parameters?.properties?.action?.enum),
  );
  const viaTool = await skillTool.execute({ action: 'read', name: '../../README' });
  ok('工具层同一条路也被拦', viaTool.ok === false, viaTool.error ?? '');
} finally {
  delete process.env.DSH_HOME;
  await rm(home, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);