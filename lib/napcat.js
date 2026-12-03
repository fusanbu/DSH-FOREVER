/**
 * NapCat 部署与进程管理（P5）。
 *
 * 目标：**用户感知是「插件多了个 QQ 功能」，不是「电脑上多了个软件」。**
 * 所以这里做四件事，每一件都有实测依据（2026-11-02 在本机跑通）：
 *
 *   1. **自选安装位置**：`installDir` 是唯一真源，之后每次启停/更新/读写配置都从它算。
 *      没有第二处硬编码 —— 那种「换了目录还能跑一半」的半死状态最难查。
 *   2. **无窗口启动**：直接 `node.exe index.js`，`windowsHide: true`。
 *      **不用 launcher.bat** —— 那个脚本会查注册表找已安装的 QQ、还要提权，
 *      在「自带内核」的包里完全没必要，而且会在桌面上闪一下窗口。
 *   3. **一键更新**：新版本解压到并列的版本目录，只把 `config/` 迁移过去，旧的留着当回滚点。
 *   4. **二维码**：不走 WebUI。NapCat 会把它写到 `napcat/cache/qrcode.png`，
 *      同时打印一个 `https://txz.qq.com/p?k=...` 解码 URL。两个都拿得到。
 *
 * ── 实测记下的两条坑 ──
 *
 * · **登录态不在程序目录里。** 本机登录成功后，账号数据落在 `D:\QQ数据\NapCat\`。
 *   这意味着升级整个版本目录理论上不掉登录，但仍需实测确认 —— 代码里按「可能掉」保守处理。
 * · **WebUI 默认 `host: "::"`，即监听所有网卡。** 家用局域网里谁都能打开这个后台。
 *   安装时强制改成 `127.0.0.1`，这不是可选项。
 */
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const RELEASE_API = 'https://api.github.com/repos/NapNeko/NapCatQQ/releases/latest';
/** 自包含包：自带 NTQQ 内核 + Node 运行时，机器上不用装 QQ。 */
const ASSET_NAME = 'NapCat.Shell.Windows.Node.zip';

/** Win 路径里有中文/空格时不报错，但会在某些子进程调用上出怪事，装机时提示一句。 */
export function isRiskyPath(dir) {
  return /[^\x00-\x7F]/.test(dir) || /\s/.test(dir);
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function writeJson(path, value) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 4)}\n`, 'utf8');
}

async function sha256Of(file) {
  const { createReadStream } = await import('node:fs');
  const hash = createHash('sha256');
  await new Promise((res, rej) => {
    const s = createReadStream(file);
    s.on('data', (c) => hash.update(c));
    s.on('end', res);
    s.on('error', rej);
  });
  return hash.digest('hex');
}

/**
 * 一个部署实例。构造时不碰磁盘，`init()` 之后才读状态。
 */
export class NapCatManager {
  /**
   * @param {object} opts
   * @param {string} opts.installDir  安装根目录（用户自选）
   * @param {number} [opts.port]      OneBot WS 端口（默认 3001；必须和 settings.qqPort 一致）
   * @param {(m:string)=>void} [opts.log]
   * @param {(patch:object)=>Promise<any>} [opts.saveState] 持久化部署状态
   */
  constructor({ installDir, port, log, saveState }) {
    this.root = resolve(installDir);
    this.log = typeof log === 'function' ? log : () => {};
    this.saveState = typeof saveState === 'function' ? saveState : async () => {};

    /** 当前生效的版本目录名（如 v4.18.42）。 */
    this.version = '';
    /** @type {import('node:child_process').ChildProcess | null} */
    this.proc = null;
    /** 最近一次启动的 stdout 尾巴，出问题时给面板看。 */
    this.logTail = [];
    this.startedAt = 0;
    this.lastExit = null;
    this.qrcode = null;
    this.loggedIn = null;
    /**
     * 登录态。面板直接显示这个。
     *
     *   unknown       还没启动/还没输出
     *   starting      进程在起
     *   waiting-qrcode 等扫码（有二维码可扫）
     *   online        已登录
     *   expired       登录态失效（**最常见**：隔夜就要重新扫）
     *   kicked        被挤下线
     *   failed        登录失败（别的原因）
     *
     * 为什么值得单独一个字段：`expired` 和「NapCat 没启动」在 WS 上都表现为
     * 「连不上」，但处理方式完全不同 —— 前者要人扫码，后者只要重启进程。
     * 不区分的话，面板只能显示「掉线重连中」，人不知道要不要动手。
     */
    this.loginState = 'unknown';
    /** 上一次登录失败的原因（给面板看，别只写日志）。 */
    this.loginError = null;
    /**
     * 登不上去时回调一次：`(state, 原始行) => void`。
     *
     * 为什么要有：NapCat 掉登录之后**不会自己退**，它会在原地反复重试
     * （2026-11-07 20:44 掉线，一直刷 prelogin 到第二天早上，每小时 10MB 日志）。
     * 那个重试对腾讯那边就是「异常登录」，会把验证等级越抬越高。
     * 所以这里只负责上报，**停不停由上层决定** —— manager 不该自己把自己杀掉。
     */
    this.onLoginLost = null;
    /**
     * 登录成功回调 `(uin) => void`（2026-11-26 #18）。
     *
     * 纯扫码登录时，登录那一刻才第一次知道真实 QQ 号。上层靠这个回调
     * 补写 `onebot11_<uin>.json` 并回存设置 —— 不回调的话，下一次启动
     * 还是不知道号，永远只有全局配置。
     */
    this.onLogin = null;
    /**
     * OneBot WS 端口。写配置时记下来，`stop()` 在没有句柄时靠它反查 PID。
     * 默认 3001 与 OneBot 的惯例一致；**构造时就传 settings.qqPort**，
     * 否则没调过 `writeOneBotConfig` 之前会一直用 3001 去反查别人的端口。
     */
    this._port = Number(port) || 3001;
  }

  // ── 路径 ────────────────────────────────────────────────────────────

  get statePath() {
    return join(this.root, 'deploy.json');
  }

  get currentDir() {
    return this.version ? join(this.root, this.version) : this.root;
  }

  /** NapCat 自己的配置目录（`napcat/config`）。OneBot 与 webui 都在这里。 */
  get configDir() {
    return join(this.currentDir, 'napcat', 'config');
  }

  get qrcodePath() {
    return join(this.currentDir, 'napcat', 'cache', 'qrcode.png');
  }

  get nodeExe() {
    return join(this.currentDir, 'node.exe');
  }

  get entry() {
    return join(this.currentDir, 'index.js');
  }

  // ── 生命周期 ────────────────────────────────────────────────────────

  async init() {
    const state = await readJson(this.statePath);
    if (state && typeof state.version === 'string' && (await exists(join(this.root, state.version, 'index.js')))) {
      this.version = state.version;
    } else {
      // 状态丢了也别慌：扫一遍目录找带 index.js 的版本目录。
      try {
        const entries = await readdir(this.root, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          if (await exists(join(this.root, e.name, 'index.js'))) this.version = e.name;
        }
      } catch {
        /* 目录都还不存在，就是没装 */
      }
    }
    return this;
  }

  /**
   * 把 `{ pid, startedAt }` 合并进 deploy.json。
   *
   * 为什么要落盘：DSH 重启后 `this.proc` 就没了，但 NapCat 是独立子进程、还活着。
   * 没有这份记录，停止时只能拿端口猜 PID —— 猜错了就是误杀别人的 3001。
   */
  async _mergeDeploy(patch) {
    const state = (await readJson(this.statePath)) ?? {};
    const next = { ...state };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined || value === 0 || value === '') delete next[key];
      else next[key] = value;
    }
    try {
      await writeJson(this.statePath, next);
    } catch (err) {
      this.log(`写 deploy.json 失败：${err?.message ?? err}`);
    }
  }

  /** 只清「还是这条 PID」的记录：旧子进程晚退出时别把新一轮的 pid 抹掉。 */
  async _clearDeployPid(pid) {
    const n = Number(pid) || 0;
    const state = (await readJson(this.statePath)) ?? {};
    if (n <= 0 || Number(state?.pid) !== n) return;
    const next = { ...state };
    delete next.pid;
    delete next.startedAt;
    try {
      await writeJson(this.statePath, next);
    } catch (err) {
      this.log(`清 deploy.json 失败：${err?.message ?? err}`);
    }
  }

  /** 某 PID 还活着没有（不抛错）。 */
  _pidAlive(pid) {
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch {
      return false;
    }
  }

  /** 读进程的可执行路径与命令行（Windows 走 PowerShell CIM；其它平台返回 null）。 */
  async _processInfo(pid) {
    if (process.platform !== 'win32') return null;
    try {
      const script =
        `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}' -ErrorAction SilentlyContinue; ` +
        'if ($p) { $p | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress }';
      const out = await new Promise((res, rej) => {
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          windowsHide: true,
        });
        let buf = '';
        p.stdout.on('data', (c) => (buf += String(c)));
        p.on('error', rej);
        p.on('close', () => res(buf));
      });
      const text = String(out ?? '').trim();
      if (text === '') return null;
      const data = JSON.parse(text);
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) return null;
      return { exe: String(row.ExecutablePath ?? ''), cmd: String(row.CommandLine ?? '') };
    } catch {
      return null;
    }
  }

  /**
   * 这个 PID 是不是**本插件目录下的** NapCat？
   *
   * 判定顺序（越往下越宽松，但都要求有证据）：
   *   1. 命令行 / 可执行路径里出现 `this.root` → 是；
   *   2. deploy.json 记的 PID 对得上，且命令行里有 `napcat` → 是；
   *   3. 查不到进程信息（无权限/平台不支持）时，才退回「deploy.json PID 对得上」。
   *
   * 拿不到任何一条证据就当作「不是」，宁可停不掉也不误杀。
   */
  async _isOwnProcess(pid) {
    const n = Number(pid) || 0;
    if (n <= 0) return false;
    const info = await this._processInfo(n);
    if (info) {
      const hay = `${info.exe}\n${info.cmd}`.replace(/\//g, '\\').toLowerCase();
      const root = this.root.replace(/\//g, '\\').toLowerCase();
      if (root && hay.includes(root)) return true;
      const state = (await readJson(this.statePath)) ?? {};
      if (Number(state?.pid) === n && hay.includes('napcat')) return true;
      return false;
    }
    const state = (await readJson(this.statePath)) ?? {};
    return Number(state?.pid) === n;
  }

  async snapshot() {
    return {
      installed: Boolean(this.version),
      version: this.version,
      dir: this.root,
      running: this.isRunning(),
      pid: this.proc?.pid ?? null,
      startedAt: this.startedAt,
      lastExit: this.lastExit,
      qrcode: this.qrcode,
      loggedIn: this.loggedIn,
      /** 登录态（面板据此决定显示「在线 / 需要扫码 / 掉线」）。 */
      loginState: this.loginState,
      loginError: this.loginError,
      riskyPath: isRiskyPath(this.root),
      logTail: this.logTail.slice(-40),
    };
  }

  isRunning() {
    return this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
  }

  /**
   * WS 端口上有没有人在听。
   *
   * **为什么要单独探这个**：`isRunning()` 只看 `this.proc`，而它是本进程内的句柄。
   * DSH 一重启，句柄就没了 —— 但 NapCat 进程还活得好好的（它是独立子进程，
   * 本来就该比宿主活得久）。这时候 `isRunning()` 说「没在跑」，
   * 于是插件再拉一个，两个进程抢同一个 3001 端口：后起的那个起不来，
   * 而前一个的 WS 其实一直好好的。
   *
   * 所以「跑没跑」要问端口，不是问自己的句柄。
   *
   * @returns {Promise<boolean>}
   */
  async portInUse(port = 3001) {
    const net = await import('node:net');
    return new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const done = (result) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(800);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });
  }

  /**
   * 查最新版本号，不下载。给面板判断「要不要显示更新按钮」。
   */
  async checkLatest() {
    const res = await fetch(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-forever' },
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const release = await res.json();
    const asset = (release.assets ?? []).find((a) => a.name === ASSET_NAME);
    if (!asset) throw new Error(`这个 release 没有 ${ASSET_NAME}`);
    return {
      tag: String(release.tag_name ?? '').replace(/^v/, ''),
      assetName: asset.name,
      url: asset.browser_download_url,
      size: asset.size,
      digest: String(asset.digest ?? '').replace(/^sha256:/, ''),
      publishedAt: release.published_at,
    };
  }

  /**
   * 安装或更新。
   *
   * 顺序刻意是这样：**先下完、校验完，再动旧的**。
   * 下载失败时磁盘上什么都不会变 —— 更新失败把可用的旧版弄坏，是最不能接受的结果。
   *
   * @param {{onProgress?:(p:object)=>void, force?:boolean}} [opts]
   */
  async install({ onProgress, force } = {}) {
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    await mkdir(this.root, { recursive: true });

    report({ phase: 'check', message: '查询最新版本' });
    const latest = await this.checkLatest();
    const targetName = `v${latest.tag}`;
    const targetDir = join(this.root, targetName);

    if (!force && this.version === targetName) {
      report({ phase: 'done', message: `已经是最新（${latest.tag}）`, version: latest.tag });
      return { ok: true, version: latest.tag, unchanged: true };
    }

    // ── 下载 ──
    const zipPath = join(this.root, `${ASSET_NAME}.${latest.tag}.zip`);
    if (!force || !(await exists(zipPath))) {
      report({ phase: 'download', message: `下载 ${latest.tag}（${Math.round(latest.size / 1048576)}MB）` });
      const res = await fetch(latest.url, { headers: { 'User-Agent': 'dsh-forever' } });
      if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
      await mkdir(this.root, { recursive: true });
      await pipeline(Readable.fromWeb(res.body), createWriteStream(zipPath));
    }

    // ── 校验 ──
    if (latest.digest) {
      report({ phase: 'verify', message: '校验 sha256' });
      const actual = await sha256Of(zipPath);
      if (actual !== latest.digest) {
        await rm(zipPath, { force: true });
        throw new Error(`校验不通过：期望 ${latest.digest.slice(0, 12)}… 实际 ${actual.slice(0, 12)}…`);
      }
    }

    // ── 解压到并列版本目录，绝不覆盖运行中的那个 ──
    report({ phase: 'extract', message: '解压' });
    if (await exists(targetDir)) await rm(targetDir, { recursive: true, force: true });
    await mkdir(targetDir, { recursive: true });
    await this._unzip(zipPath, targetDir);

    // ── 迁移配置：只搬 config，程序本体全新 ──
    const prevDir = this.version ? join(this.root, this.version) : null;
    if (prevDir && (await exists(join(prevDir, 'napcat', 'config')))) {
      report({ phase: 'migrate', message: '迁移配置' });
      await this._copyConfig(join(prevDir, 'napcat', 'config'), join(targetDir, 'napcat', 'config'));
    }

    this.version = targetName;
    await writeJson(this.statePath, { version: targetName, installedAt: Date.now(), tag: latest.tag });

    report({ phase: 'done', message: `装好了 ${latest.tag}`, version: latest.tag });
    return { ok: true, version: latest.tag, dir: targetDir };
  }

  /** 用完即删的临时解压目录名，方便失败后清理。 */
  async _unzip(zipPath, dest) {
    // 不引解压库：Windows 自带 tar（bsdtar，认得 zip），比引一个包干净。
    await new Promise((res, rej) => {
      const p = spawn('tar', ['-xf', zipPath, '-C', dest], { windowsHide: true });
      let err = '';
      p.stderr.on('data', (c) => (err += String(c)));
      p.on('error', rej);
      p.on('close', (code) => (code === 0 ? res() : rej(new Error(`解压失败：${err.slice(0, 300) || `exit ${code}`}`))));
    });
  }

  async _copyConfig(from, to) {
    await mkdir(to, { recursive: true });
    const entries = await readdir(from, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      // webui.json 也搬：那里有 token，换了 token 面板就得重新配对
      await copyFile(join(from, e.name), join(to, e.name));
    }
  }

  // ── 配置代写 ────────────────────────────────────────────────────────

  /**
   * 写 WebUI 配置。
   *
   * **默认绑 127.0.0.1，不是 `::`。** NapCat 出厂是 `::`（所有网卡），
   * 意味着同一个 WiFi 下任何人都能打开这个后台改你的号。
   * 这是安装时的强制项，不是可选项。
   */
  async writeWebUiConfig({ host = '127.0.0.1', port = 6099, token } = {}) {
    const path = join(this.configDir, 'webui.json');
    const current = (await readJson(path)) ?? {};
    const next = {
      ...current,
      host,
      port,
      token: token || current.token || '',
      disableWebUI: false,
    };
    await writeJson(path, next);
    return { path, host, port, token: next.token };
  }

  /**
   * 写 OneBot 正向 WS 配置。**这是我们真正依赖的那条链路。**
   *
   * 绑 127.0.0.1 + token 两件事都做：只绑本地挡掉了局域网，
   * token 挡掉了「本机其它程序随手连」——那些程序可能读得到 token，
   * 但至少不会有程序碰巧连上就开始冒充我们发消息。
   */
  async writeOneBotConfig({ uin, port = 3001, token, host = '127.0.0.1' } = {}) {
    /**
     * ── uin 为空也照写（2026-11-26 #18）──
     *
     * 面板允许「QQ 号留空，直接扫码登录」。那时还没有号，但 NapCat 仍然需要
     * 一份 OneBot 配置才会在登录后开 WS 端口 —— 以前这里直接 throw，
     * 于是扫完码、人登上了，插件这边永远连不上（3001 一直没人听）。
     *
     * 空号时写**全局** `onebot11.json`（NapCat 对所有账号的默认配置）；
     * 扫码识别出真实号之后，调用方再补写 `onebot11_<uin>.json`。
     */
    const account = String(uin ?? '').trim();
    this._port = Number(port) || 3001;
    const path = join(this.configDir, account ? `onebot11_${account}.json` : 'onebot11.json');
    const current = (await readJson(path)) ?? {};
    const created = (await readJson(path)) === null;
    const network = current.network ?? {};
    const server = {
      name: 'forever-ws',
      enable: true,
      host,
      port,
      messagePostFormat: 'array',
      // 自己的消息不上报：自环过滤我们自己也做了一层，但源头就少给一份更省事
      reportSelfMessage: false,
      token: token || '',
      enableForcePushEvent: true,
      debug: false,
      heartInterval: 30000,
    };
    const others = (network.websocketServers ?? []).filter((s) => s?.name !== 'forever-ws');
    const next = {
      ...current,
      network: { ...network, websocketServers: [...others, server] },
    };
    await writeJson(path, next);
    return { path, port, host, account: account || null, created };
  }

  /**
   * 读回 QQ 登录信息：从 `onebot11_<uin>.json` 之外，还有 `napcat_<uin>.json`。
   * 面板用它显示「当前挂的是哪个号」。
   */
  async listAccounts() {
    try {
      const files = await readdir(this.configDir);
      return files
        .map((f) => /^onebot11_(\d+)\.json$/.exec(f)?.[1])
        .filter(Boolean)
        .map((uin) => ({ uin }));
    } catch {
      return [];
    }
  }

  // ── 进程 ────────────────────────────────────────────────────────────

  /**
   * 启动。**无窗口**：`windowsHide: true` + 直接跑 node.exe，不经过任何 .bat。
   *
   * @param {{uin?:string, onLog?:(line:string)=>void}} [opts]
   */
  async start({ uin, onLog } = {}) {
    if (!this.version) throw new Error('还没安装 NapCat');
    if (this.isRunning()) return { ok: true, already: true, pid: this.proc.pid };

    const args = ['index.js'];
    // -q 是快速登录：有登录态时省掉扫码。没有登录态时它会自己退化到二维码。
    if (uin) args.push('-q', String(uin));

    const child = spawn(this.nodeExe, args, {
      cwd: this.currentDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NAPCAT_DISABLE_PIPE: '1' },
    });
    this.proc = child;
    this.startedAt = Date.now();
    this.lastExit = null;
    this.logTail = [];
    // 记下 pid：DSH 重启后没有句柄，stop() 靠这条记录确认「是我的孩子」才敢停。
    await this._mergeDeploy({ pid: child.pid ?? null, startedAt: this.startedAt });

    const push = (line) => {
      const text = String(line).replace(/\r$/, '');
      if (!text.trim()) return;
      this.logTail.push(text);
      if (this.logTail.length > 400) this.logTail.splice(0, this.logTail.length - 400);
      this._scanLine(text);
      try {
        onLog?.(text);
      } catch {
        /* 回调失败不该拖垮进程 */
      }
    };

    let buf = '';
    const feed = (chunk) => {
      buf += String(chunk);
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) push(line);
    };
    child.stdout?.on('data', feed);
    child.stderr?.on('data', feed);

    child.on('exit', (code, signal) => {
      this.lastExit = { code, signal, at: Date.now() };
      this.proc = null;
      void this._clearDeployPid(child.pid);
      this.log(`NapCat 退出：code=${code} signal=${signal ?? ''}`);
    });

    // 等它把二维码吐出来（或者连上），最多 40 秒。
    const ready = await this._waitReady(40000);
    return { ok: true, pid: child.pid, ready };
  }

  /** 扫启动日志，顺手把二维码与登录状态捞出来。 */
  _scanLine(line) {
    const qrFile = /二维码已保存到\s+(.+\.png)/.exec(line);
    if (qrFile) this.qrcode = { file: qrFile[1].trim(), at: Date.now() };
    const qrUrl = /二维码解码URL[:：]\s*(\S+)/.exec(line);
    if (qrUrl) this.qrcode = { ...(this.qrcode ?? {}), url: qrUrl[1].trim(), at: Date.now() };

    if (/登录成功|已登录|已通知主进程登录成功/.test(line)) {
      // 日志里没有 QQ 号（实测：`[Fork] Worker进程已登录成功` 那行纯中文），
      // 号从 `正在快速登录 <uin>` 那行拿，拿不到就由调用方按配置回填。
      this.loggedIn = { at: Date.now(), uin: this._pendingUin ?? null };
      this.qrcode = null;
      this.loginState = 'online';
      this.loginError = null;
      // 扫码登录：到这里才第一次知道真实号 → 通知上层补写按账号的配置。
      const uin = String(this._pendingUin ?? '').trim();
      if (/^\d{5,12}$/.test(uin)) {
        try {
          this.onLogin?.(uin);
        } catch (err) {
          this.log(`登录成功回调失败（不影响登录）：${err?.message ?? err}`);
        }
      }
      return;
    }

    const quick = /正在快速登录\s+(\d{5,12})/.exec(line);
    if (quick) this._pendingUin = quick[1];

    // ── 登录态的各种失败（2026-11-03 加）──
    //
    // 这些行以前没人看，于是「隔夜失效」只能靠人发现消息没回才查日志。
    // 现在扫到就记下来，面板直接显示「需要扫码」。
    if (/快速登录错误|身份已失效|请你重新登录/.test(line)) {
      this.loginState = 'expired';
      this.loginError = '登录态已失效，需要扫码';
      this.loggedIn = null;
      this.log(`登录态失效：${line.trim().slice(0, 60)}`);
      try {
        this.onLoginLost?.('expired', line.trim());
      } catch {
        /* 上报失败不该影响进程 */
      }
      return;
    }
    if (/使用二维码登录方式|请扫描下面的二维码/.test(line)) {
      if (this.loginState !== 'expired') this.loginState = 'waiting-qrcode';
      return;
    }
    if (/onKickedOffLine|KickedOffLine|账号状态变更为离线/.test(line)) {
      this.loginState = 'kicked';
      this.loginError = '被挤下线或主动离线';
      this.loggedIn = null;
      this.log(`账号离线：${line.trim().slice(0, 60)}`);
      try {
        this.onLoginLost?.('kicked', line.trim());
      } catch {
        /* 上报失败不该影响进程 */
      }
      return;
    }
    if (/登录失败|LoginFailed|onLoginFailed/.test(line)) {
      this.loginState = 'failed';
      this.loginError = line.trim().slice(0, 80);
      try {
        this.onLoginLost?.('failed', line.trim());
      } catch {
        /* 上报失败不该影响进程 */
      }
      return;
    }

    if (/Server Started|WebSocket服务.*已启动/.test(line)) {
      this.wsReadyAt = Date.now();
    }
  }

  async _waitReady(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.isRunning()) return { ok: false, reason: '进程已退出', lastExit: this.lastExit };
      if (this.wsReadyAt && this.wsReadyAt >= this.startedAt) return { ok: true, ws: true };
      if (this.qrcode) return { ok: true, qrcode: true };
      await new Promise((r) => setTimeout(r, 500));
    }
    return { ok: false, reason: '超时没等到就绪信号' };
  }

  /**
   * 停。先礼后兵：正常退出等 3 秒，不走就杀。
   *
   * **没有句柄也要能停。** DSH 重启后 `this.proc` 是空的，但 NapCat 还活着；
   * 这时候直接 `already` 返回，等于「点了停止却停不掉」，而且没有任何报错。
   * 所以句柄为空时按端口反查 PID —— 但**必须先核实身份**：
   * 3001 是常用端口，主人很可能在上面跑着别的开发服务器。没核实就 taskkill
   * 整棵进程树，就是 2026-11-26 审查报的误杀。
   */
  async stop() {
    const port = Number(this._port) || 3001;
    const child = this.proc;
    let pid = child?.pid ?? null;
    let owned = child !== null;

    if (pid === null) {
      // 没有句柄：问端口，反查 PID。查不到就是真没在跑。
      const inUse = await this.portInUse(port);
      if (!inUse) {
        await this._mergeDeploy({ pid: null, startedAt: null });
        return { ok: true, already: true };
      }
      pid = await this._pidOnPort(port);
      if (pid === null) {
        this.log('端口被占用但查不到 PID，无法停止');
        return { ok: false, error: '端口被占用但查不到 PID' };
      }
      owned = await this._isOwnProcess(pid);
      if (!owned) {
        // 关键：只记一行日志，绝不动手。端口不是我们的，进程也可能不是。
        this.log(`端口 ${port} 被 PID ${pid} 占用，但核实不是本插件的 NapCat —— 跳过，不动它`);
        return { ok: false, skipped: true, error: '端口被其他程序占用（身份未核实），已跳过' };
      }
      this.log(`按端口反查到本插件的 NapCat PID ${pid}（不是本进程拉起的）`);
    }

    try {
      if (process.platform === 'win32') {
        // Windows 没有 SIGTERM 语义，taskkill 不带 /F 会发 WM_CLOSE
        await new Promise((res) => {
          const p = spawn('taskkill', ['/PID', String(pid), '/T'], { windowsHide: true });
          p.on('close', res);
          p.on('error', res);
        });
      } else if (child) {
        child.kill('SIGTERM');
      } else {
        // 非 Windows 的无句柄分支：只对核实过的 PID 发 SIGTERM，绝不调 taskkill。
        try {
          process.kill(Number(pid), 'SIGTERM');
        } catch {
          /* 已经没了 */
        }
      }
      if (child) {
        await Promise.race([
          new Promise((res) => child.once('exit', res)),
          new Promise((res) => setTimeout(res, 3000)),
        ]);
      } else {
        await new Promise((r) => setTimeout(r, 3000));
      }
      // 还活着就硬杀 —— 判据是「这个 PID 还在」，不是「端口还被占」：
      // 3 秒后端口可能已经被别人接手，拿端口判断会杀错新进程。
      if (owned && process.platform === 'win32' && this._pidAlive(pid)) {
        await new Promise((res) => {
          const p = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
          p.on('close', res);
          p.on('error', res);
        });
      }
    } catch (err) {
      this.log(`停止 NapCat 失败：${err?.message ?? err}`);
    }
    this.proc = null;
    await this._clearDeployPid(pid);
    return { ok: true };
  }

  /**
   * 端口反查 PID（Windows：netstat -ano）。
   * 不引任何包 —— 这条只在「没句柄还要停进程」时走一次，不值得为它加依赖。
   */
  async _pidOnPort(port) {
    try {
      const out = await new Promise((res, rej) => {
        const p = spawn('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true });
        let buf = '';
        p.stdout.on('data', (c) => (buf += String(c)));
        p.on('error', rej);
        p.on('close', () => res(buf));
      });
      const re = new RegExp(`TCP\\s+127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'i');
      const m = re.exec(out);
      return m ? Number(m[1]) : null;
    } catch {
      return null;
    }
  }

  /** 重启（改了配置之后必须调，NapCat 只在启动时读配置）。 */
  async restart({ uin } = {}) {
    await this.stop();
    await new Promise((r) => setTimeout(r, 1500));
    return this.start({ uin });
  }

  /**
   * 读二维码图片（base64）。面板直接 <img src="data:image/png;base64,...">。
   *
   * **只在本次进程真的吐过一张码时才返回。** 否则会读到上一次启动留下的过期码 ——
   * 面板上显示一张永远扫不动的二维码，比什么都不显示糟得多（实测踩过：
   * `cache/qrcode.png` 在进程退出后不会自动清）。
   */
  async readQrcode() {
    // 这一轮没打印过二维码 → 磁盘上那张是旧的，不认。
    if (!this.qrcode?.at || this.qrcode.at < this.startedAt) return null;
    const raw = this.qrcode.file || this.qrcodePath;
    /**
     * ── 路径必须落在安装根目录里（2026-11-26 #20）──
     *
     * `this.qrcode.file` 来自 NapCat 的**日志文本**，那是外部输入。日志被换掉、
     * 或者输出里混进一行伪造的「二维码已保存到 C:\…\随便一张图.png」，
     * 以前这里会照读不误，把任意本机图片 base64 回给面板。
     * 二维码只可能出现在安装目录下，出了这个圈就不认。
     */
    let abs;
    try {
      abs = resolve(String(raw));
    } catch {
      return null;
    }
    const root = resolve(this.root);
    if (!(abs === root || abs.startsWith(root + sep))) {
      this.log(`二维码路径不在安装目录内，拒绝读取：${String(raw).slice(0, 120)}`);
      return null;
    }
    const file = abs;
    try {
      const info = await stat(file);
      // 文件比本次启动还旧 = 上一轮的残留
      if (info.mtimeMs < this.startedAt) return null;
      const buf = await readFile(file);
      if (buf.length < 100) return null;
      return {
        dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
        at: info.mtimeMs,
        url: this.qrcode.url,
      };
    } catch {
      return null;
    }
  }
}
