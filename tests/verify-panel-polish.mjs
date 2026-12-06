/**
 * 面板细节对齐：#25 表单防误清空、#27 技能工坊入口与失真文案。
 *   node verify-panel-polish.mjs
 *
 * 钉五件事：
 *   1. 工坊的 HTTP 路由：列表 / 读全文 / 采纳 / 丢弃都通，写操作只认 POST；
 *   2. 丢弃不删文件、只改状态；采纳之后再采纳会被拒绝；
 *   3. `presenceLine` 按通道分开说：QQ 那一支绝不写「就在电脑前」；
 *   4. `/api/forever/overview` 的注入预览只渲染不记账（`{ track: false }`），丢行数是真的；
 *   5. 前端接线：QQ 页配置未到时不写设置、工坊卡片在梦境页、旧密码文案已清掉。
 */
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'forever-polish-'));
process.env.DSH_HOME = join(root, 'home');

const { ForeverStore } = await import('../lib/store.js');
const { registerRoutes } = await import('../lib/routes.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');
const { proposeSkill, listProposals, readProposal, adoptProposal, rejectProposal } = await import('../lib/workshop.js');
const { presenceLine } = await import('../index.js');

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

const dataDir = join(root, 'forever');
const store = await new ForeverStore({ dir: dataDir, log: () => {} }).init();
const settings = { ...DEFAULT_SETTINGS, dataDir };

const handlers = new Map();
const ctx = {
  get: () => undefined,
  webServer: {
    register: (r) => {
      handlers.set(r.path, r.handler);
      return () => {};
    },
  },
};
registerRoutes({
  ctx,
  store: () => store,
  getSettings: () => settings,
  saveSettings: async (p) => ({ ...settings, ...p }),
  ledger: null,
  qq: () => null,
  beat: () => ({}),
  vectorService: null,
});

const request = (path, { method = 'GET', body } = {}) =>
  new Promise((resolve, reject) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1:6399', origin: '', 'content-type': 'application/json' },
      on(event, cb) {
        if (event === 'data' && raw) setImmediate(() => cb(Buffer.from(raw)));
        if (event === 'end') setImmediate(cb);
        return req;
      },
      destroy() {},
    };
    let payload = '';
    const res = {
      statusCode: 0,
      headersSent: false,
      writeHead(code) {
        this.statusCode = Number(code) || this.statusCode || 200;
        this.headersSent = true;
      },
      end(text) {
        payload = text;
        try {
          resolve({ status: this.statusCode || 200, body: JSON.parse(text || '{}') });
        } catch (err) {
          reject(err);
        }
      },
    };
    const handler = handlers.get(path.split('?')[0]);
    if (!handler) reject(new Error(`没有注册路由：${path}`));
    else handler(req, res).catch(reject);
  });

console.log('\n【1】技能工坊：提案 → 列表 → 读全文 → 丢弃');
{
  const body = '## 怎么读一个陌生的日志文件\n\n先看最后 200 行，再回头找你怀疑的那个词。\n';
  const made = await proposeSkill(settings, {
    name: 'log-first-read',
    body,
    evidence: ['work/白质测试.md'],
    note: '来自三次排障的同一个结论',
  });
  ok('提案写成功', made.ok === true, made.id);

  const listed = await listProposals(settings, 20, { status: 'proposed' });
  const hit = listed.find((p) => p.id === made.id);
  ok('列表里有它', Boolean(hit), hit ? hit.name : '');
  ok('列表带上了长度（面板要能说「这条多长」）', hit && hit.chars > 20, String(hit?.chars));
  ok('列表带上了 note', hit && hit.note.includes('排障'), hit?.note);

  const full = await readProposal(settings, { id: made.id });
  ok('读全文拿到正文', full.ok === true && full.body.includes('最后 200 行'), String(full.chars));
  ok('读全文带回证据引用', Array.isArray(full.evidence) && full.evidence.includes('work/白质测试.md'));

  const rejected = await rejectProposal(settings, { id: made.id, reason: '想先自己写' });
  ok('丢弃成功', rejected.ok === true, String(rejected.status));
  const afterList = await listProposals(settings, 20, { status: 'proposed' });
  ok('丢弃之后不再出现在待确认里', !afterList.some((p) => p.id === made.id));
  const all = await listProposals(settings, 20);
  const kept = all.find((p) => p.id === made.id);
  ok('文件还在，只是状态变了', kept?.status === 'rejected', kept?.status);
  const rejFull = await readProposal(settings, { id: made.id });
  ok('丢弃原因写回了 note', rejFull.note.includes('想先自己写'), rejFull.note);

  let again = await rejectProposal(settings, { id: made.id });
  ok('已经结过案的不能再丢一次', again.ok === false, again.error);
}

console.log('\n【2】技能工坊：采纳 → 写进 skills → 旧版备份');
{
  const made = await proposeSkill(settings, {
    name: '采纳测试技能',
    body: '## 第一步\n\n先读文件，再动手；改之前先看一眼原文，别凭记忆改。\n',
    note: '验收用',
  });
  ok('提案写成功', made.ok === true);

  const first = await adoptProposal(settings, { id: made.id, confirm: true });
  ok('第一次采纳成功（没有旧版，不需要备份）', first.ok === true && first.backup === null, String(first.backup));
  const skillFile = join(process.env.DSH_HOME, 'skills', '采纳测试技能', 'SKILL.md');
  const text = await readFile(skillFile, 'utf8');
  ok('技能文件真的写出来了', text.includes('先读文件'), skillFile);

  const twice = await adoptProposal(settings, { id: made.id, confirm: true });
  ok('同一份提案不能再采纳一次', twice.ok === false, twice.error);

  const second = await proposeSkill(settings, {
    name: '采纳测试技能',
    body: '## 第一步\n\n先读文件，再动手；改之前先看一眼原文，改完回一句「好了」。\n',
    note: '改详细一点',
  });
  const adopted2 = await adoptProposal(settings, { id: second.id, confirm: true });
  ok('覆盖已存在的技能时留了旧版备份', adopted2.ok === true && Boolean(adopted2.backup), String(adopted2.backup));
  const versions = await readdir(join(dataDir, 'workshop', 'versions'));
  ok('备份落在 workshop/versions', versions.some((n) => n.startsWith('采纳测试技能-')), versions.join(','));
}

console.log('\n【3】工坊的 HTTP 路由：写操作只认 POST');
{
  const list = await request('/api/forever/workshop?status=proposed');
  ok('GET 列表 200', list.status === 200 && Array.isArray(list.body.value?.proposals), `status=${list.status}`);
  ok('列表里还带着已装上的技能（面板要能对照）', Array.isArray(list.body.value?.skills));

  const made = await proposeSkill(settings, { name: '路由测试技能', body: '## 内容\n\n随便写点什么放在这里，长度要够二十个字符，否则提案会被拒。\n' });
  const one = await request(`/api/forever/workshop?id=${encodeURIComponent(made.id)}`);
  ok('GET 带 id 读全文 200', one.status === 200 && one.body.value?.body.includes('随便写'), `status=${one.status}`);

  const getAdopt = await request('/api/forever/workshop/adopt', { method: 'GET' });
  ok('GET 采纳 405（防跨站图片标签误触）', getAdopt.status === 405, `status=${getAdopt.status}`);

  const adopt = await request('/api/forever/workshop/adopt', { method: 'POST', body: { id: made.id } });
  ok('POST 采纳 200', adopt.status === 200 && adopt.body.value?.ok === true, `status=${adopt.status}`);
  ok('采纳路由自己补了 confirm（人点过按钮就算确认）', Boolean(adopt.body.value?.file));

  const rejected = await proposeSkill(settings, { name: '路由丢弃技能', body: '## 内容\n\n这条待会要丢掉，先写够二十个字符，不然它根本不会被写成提案。\n' });
  const getReject = await request('/api/forever/workshop/reject', { method: 'GET' });
  ok('GET 丢弃 405', getReject.status === 405, `status=${getReject.status}`);
  const reject = await request('/api/forever/workshop/reject', { method: 'POST', body: { id: rejected.id } });
  ok('POST 丢弃 200', reject.status === 200 && reject.body.value?.ok === true, `status=${reject.status}`);
}

console.log('\n【4】在场感知：通道要分开说');
{
  const now = Date.now();
  const dsh = presenceLine({ dshAt: now - 60e3, qqAt: 0, now, user: '主人' });
  ok('DSH 近 → 在电脑前', dsh.includes('就在电脑前') && dsh.includes('主人'), dsh);
  const qq = presenceLine({ dshAt: 0, qqAt: now - 60e3, now, user: '主人' });
  ok('QQ 近 → 不写「就在电脑前」', !qq.includes('就在电脑前'), qq);
  ok('QQ 近 → 说明是手机/QQ 上说过话', qq.includes('手机/QQ'), qq);
  const qqStale = presenceLine({ dshAt: 0, qqAt: now - 20 * 60e3, now, user: '主人' });
  ok('QQ 20 分钟前 → 也只说手机/QQ 上', qqStale.includes('手机/QQ') && !qqStale.includes('电脑前'), qqStale);
  const both = presenceLine({ dshAt: now - 30 * 60e3, qqAt: now - 60e3, now, user: '主人' });
  ok('两边都有 → 取更近的那个（QQ）', both.includes('手机/QQ'), both);
  const none = presenceLine({ now, user: '主人' });
  ok('都没有 → 老实说不知道', none.includes('不知道') && none.includes('睡没睡'), none);
}

console.log('\n【5】前端接线与文案');
{
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const routes = await readFile(new URL('../lib/routes.js', import.meta.url), 'utf8');
  const contract = await readFile(new URL('../lib/contract.js', import.meta.url), 'utf8');

  ok('API 里挂了工坊地址', client.includes("workshop: 'api/forever/workshop'"));
  ok('梦境页有技能工坊卡', client.includes('技能工坊') && client.includes('function WorkshopCard'));
  ok('有采纳 / 丢弃两个动作', client.includes('采纳写入技能') && client.includes('settleSkill'));
  ok('有预览全文', client.includes('预览全文'));

  ok('配置没到时 onBlur 不写设置（allow 那格有守卫）', /白名单这一格最危险[^]*?if \(!canSaveRef\.current\) return;/.test(client));
  ok('saveSettingsNow 自己也有最后一道闸', /if \(!canSaveRef\.current\) \{[\s\S]{0,80}设置还在加载/.test(client));
  ok('配置到了会把输入框同步回来', /settings === null\) return;[\s\S]{0,400}MM_qq_allow/.test(client));
  ok('面板只打一次 config GET（主题与抽屉共用同一个回包）', /if \(value\?\.theme\) setTheme\(value\.theme\)/.test(client));
  const configGets = (client.match(/call\(API\.config, \{ __method: 'GET' \}\)/g) || []).length;
  ok('config GET 的出现次数没有回涨（面板 1 次 + 设置页 2 次）', configGets === 3, `${configGets} 次`);

  // 注释里解释「为什么删掉」是允许的；代码里（去掉注释后）不许再出现。
  const clientCode = client
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  ok('QQ 抽屉不再说「账号密码先记在本机」', !clientCode.includes('账号密码先记在本机'));
  ok('自称的提示说清了它用在哪', client.includes('心跳独白、处境描述和桌面通知标题'));
  ok('contract.js 不再留没用的 self', !/const \{ self, user \} = namesOf/.test(contract));

  ok('overview 返回真实丢行数', /drop: \{ \.\.\.lastDrop \}/.test(routes));
  const trackCount = (routes.match(/\{ track: false \}/g) || []).length;
  ok('overview 的两处预览渲染都不记账', trackCount >= 2, `${trackCount} 处`);
  ok(
    '工坊路由的采纳 / 丢弃都标了 write',
    /workshop\/adopt'[\s\S]{0,600}\}\s*,\s*\{ write: true \}\)/.test(routes) &&
      /workshop\/reject'[\s\S]{0,600}\}\s*,\s*\{ write: true \}\)/.test(routes),
  );
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);