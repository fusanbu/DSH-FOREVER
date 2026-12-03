/**
 * NapCat 停止的安全边界：#04 的回归钉子。
 *   node verify-napcat-stop.mjs
 *
 * 审查报告里的场景：插件卸载/重载时 `this.proc === null`，旧代码直接拿
 * 3001 端口反查 PID，然后 `taskkill /T /F` 整棵进程树 —— 主人要是在 3001
 * 上跑着别的开发服务器，就被一起杀了。
 *
 * 这条测试在临时随机端口起一个普通 node HTTP 服务，构造无句柄的
 * NapCatManager 指向它，调用 stop()，断言：
 *   · stop() 返回「已跳过 / 未核实」，没有执行杀进程；
 *   · 那个 HTTP 服务仍然能正常响应。
 */
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NapCatManager } from '../lib/napcat.js';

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

const request = (port) =>
  new Promise((res) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, (r) => {
      let body = '';
      r.on('data', (c) => (body += String(c)));
      r.on('end', () => res(body));
    });
    req.on('error', () => res(null));
    req.on('timeout', () => {
      req.destroy();
      res(null);
    });
  });

const dir = await mkdtemp(join(tmpdir(), 'napcat-stop-'));
const server = http.createServer((_req, res) => res.end('still-alive'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

try {
  console.log('\n【1】无句柄 stop：不杀端口上的陌生服务');
  ok('测试服务已起', (await request(port)) === 'still-alive', `127.0.0.1:${port}`);

  const logs = [];
  const manager = new NapCatManager({ installDir: dir, port, log: (m) => logs.push(m) });
  await manager.init();
  const r = await manager.stop();

  ok('stop 明确报告没有动手', r.ok === false, JSON.stringify(r));
  ok('判定为跳过', r.skipped === true, JSON.stringify(r));
  ok('日志里写了跳过', logs.some((m) => m.includes('跳过')) || logs.some((m) => m.includes('不是本插件')), logs.join(' | '));

  console.log('\n【2】那个 HTTP 服务还活着');
  ok('仍能正常响应', (await request(port)) === 'still-alive');

  console.log('\n【3】端口上没人时：直接 already，不折腾');
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const freePort = probe.address().port;
  await new Promise((r) => probe.close(r));
  const fresh = new NapCatManager({ installDir: dir, port: freePort, log: () => {} });
  await fresh.init();
  const idle = await fresh.stop();
  ok('返回 already', idle.ok === true && idle.already === true, JSON.stringify(idle));
} finally {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);