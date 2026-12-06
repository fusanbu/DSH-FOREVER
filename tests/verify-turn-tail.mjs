/**
 * 慢回合的记忆小尾巴：#23 的回归钉子。
 *   node verify-turn-tail.mjs
 *
 * 钉三件事：
 *   1. `/api/forever/activity` 返回 `turnClosed`：窗口封口（end>0）才是 true；
 *   2. 前端只在 `turnClosed === true` 时才允许停刷（慢回合不再 7.5 秒就断）；
 *   3. 没变化时降频到 4 秒，并有一个 5 分钟总时长兜底。
 */
import { readFile } from 'node:fs/promises';

const { SearchLedger } = await import('../lib/budget.js');
const { registerRoutes } = await import('../lib/routes.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}  ${extra}`);
  }
};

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
const ledger = new SearchLedger();
registerRoutes({
  ctx,
  store: () => null,
  getSettings: () => ({ ...DEFAULT_SETTINGS }),
  saveSettings: async () => ({}),
  ledger,
  qq: () => null,
  beat: () => null,
  vectorService: null,
});

const getActivity = (query) =>
  new Promise((resolve, reject) => {
    let payload = '';
    const req = { method: 'GET', url: `/api/forever/activity?${query}`, headers: { host: '127.0.0.1:6399', origin: '' } };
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
    handlers.get('/api/forever/activity')(req, res).catch(reject);
  });

console.log('\n【1】路由：turnClosed 跟着窗口走');
{
  const t0 = Date.now() - 60000;
  ledger.noteTurn('sid-9', 7, { start: t0 });

  const open = await getActivity('sessionId=sid-9&turn=7&since=0&limit=8');
  ok('回合还在跑：turnClosed=false', open.value?.turnClosed === false, JSON.stringify(open.value?.turnClosed));

  ledger.noteTurn('sid-9', 7, { end: Date.now() });
  const closed = await getActivity('sessionId=sid-9&turn=7&since=0&limit=8');
  ok('回合已封口：turnClosed=true', closed.value?.turnClosed === true, JSON.stringify(closed.value?.turnClosed));

  const unknown = await getActivity('sessionId=sid-9&turn=999&since=0&limit=8');
  ok('没有窗口时 turnClosed=false（不谎报已结束）', unknown.value?.turnClosed === false);
}

console.log('\n【2】前端：只在封口后才允许停刷');
{
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const at = client.indexOf('function ForeverTurnTail(');
  const seg = client.slice(at, at + 5200);
  ok('读得到 turnClosed', seg.includes('value?.turnClosed === true'));
  ok('封口后才停刷', /closed && idle >= 1/.test(seg));
  ok('没封口时没变化只降频（4 秒）', seg.includes('setInterval(load, 4000)'));
  ok('有 5 分钟总时长兜底', seg.includes('5 * 60 * 1000'));
  ok('旧的「idle >= 3 就永久停」已经不在', !/if \(idle >= 3 && timer\)/.test(seg));

  const routes = await readFile(new URL('../lib/routes.js', import.meta.url), 'utf8');
  ok('路由端确实返回了 turnClosed', /turnClosed:\s*win \? Boolean\(Number\(win\.end\) > 0\)/.test(routes));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);