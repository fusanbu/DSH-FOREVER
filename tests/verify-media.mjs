/**
 * QQ 多模态的回归：入站提图、存档幂等、开关边界。
 *
 * 只测纯逻辑 + 本地假服务，不碰真 QQ、不碰真模型。三条线：
 *   1. `flattenMessage` 的占位符编号、引用提取 —— 正文语义
 *   2. `extractImages` 的字段提取 —— 附件清单
 *   3. `downloadImages` / `buildUserContent` —— 存档与投递
 *
 * 其中**最重要的一条**是：开关关着时，content 里不能出现 image part。
 * 那不是一个 UI 偏好，是「关了就是真的关了」的兑现方式。
 *
 *   node verify-media.mjs
 */
import { createServer } from 'node:http';
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flattenMessage, extractImages } from '../lib/channel-onebot.js';
import { downloadImages, buildUserContent, mediaUsage, mediaRootOf, dayDir } from '../lib/media.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

// ── 1. 正文拍平 ─────────────────────────────────────────────────────────
console.log('\n[1] flattenMessage：占位符与引用');

const segs = [
  { type: 'text', data: { text: '看这个' } },
  { type: 'image', data: { url: 'https://x/1.png', file: 'a.png' } },
  { type: 'text', data: { text: '还有这个' } },
  { type: 'image', data: { url: 'https://x/2.png' } },
];
const flat = flattenMessage(segs);
ok('图片编号从 1 开始', flat.includes('[图1]') && flat.includes('[图2]'), flat);
ok('文字顺序保留', flat.indexOf('看这个') < flat.indexOf('[图1]'));

const withReply = flattenMessage([
  { type: 'reply', data: { text: '昨天说的那句话' } },
  { type: 'text', data: { text: '就是这个' } },
]);
ok('引用正文被提取', withReply.includes('「引用：昨天说的那句话」'), withReply);

const longReply = flattenMessage([
  { type: 'reply', data: { text: 'x'.repeat(200) } },
]);
ok('引用截断到 100 字', longReply.length < 120, `长度 ${longReply.length}`);

const noReplyText = flattenMessage([{ type: 'reply', data: { id: '123' } }]);
ok('引用只有 id 时不编造正文', noReplyText === '', `得到「${noReplyText}」`);

ok('字符串输入原样返回', flattenMessage('你好') === '你好');
ok('非数组不炸', flattenMessage(null) === '' && flattenMessage({}) === '');

// ── 2. 附件提取 ─────────────────────────────────────────────────────────
console.log('\n[2] extractImages：字段提取');

const imgs = extractImages([
  { type: 'text', data: { text: 'x' } },
  { type: 'image', data: { url: 'https://x/1.png', file: 'a.png', file_id: 'F1', summary: '[图片]' } },
  { type: 'image', data: {} },
]);
ok('只提图片段', imgs.length === 2);
ok('index 与正文 [图N] 对齐', imgs[0].index === 1 && imgs[1].index === 2);
ok('url / file / fileId 都取到', imgs[0].url === 'https://x/1.png' && imgs[0].file === 'a.png' && imgs[0].fileId === 'F1');
ok('缺字段给 null 不是 undefined', imgs[1].url === null && imgs[1].file === null);

// ── 3. 下载 + 存档 ──────────────────────────────────────────────────────
console.log('\n[3] downloadImages：落盘与幂等');

let hits = 0;
const server = createServer((req, res) => {
  hits += 1;
  if (req.url === '/ok.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  } else if (req.url === '/slow') {
    // 永远不回 —— 测超时。超时值是 8 秒，这里靠 abort 触发，不等它。
    return;
  } else {
    res.writeHead(404);
    res.end('nope');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const dataDir = await mkdtemp(join(tmpdir(), 'forever-media-'));
const logs = [];
const log = (m) => logs.push(m);

const got = await downloadImages({
  dataDir,
  messageId: 'MSG123',
  images: [
    { index: 1, url: `${base}/ok.png`, file: 'a.png' },
    { index: 2, url: `${base}/missing.png`, file: null },
  ],
  log,
});
ok('成功的图落盘', got.length === 1 && got[0].index === 1);
ok('失败的图不在结果里', !got.some((g) => g.index === 2));
ok('mediaType 按扩展名判', got[0].mediaType === 'image/png', got[0].mediaType);
ok('落盘路径按日期分目录', got[0].path.includes(dayDir()), got[0].path);

const onDisk = await readdir(join(mediaRootOf(dataDir), dayDir()));
ok('目录里真的有一个文件', onDisk.length === 1, onDisk.join(','));

// 幂等：同一个 message_id 再来一次，不重复下载（也不重复写）
const hitsBefore = hits;
const again = await downloadImages({
  dataDir,
  messageId: 'MSG123',
  images: [{ index: 1, url: `${base}/ok.png`, file: 'a.png' }],
  log,
});
ok('重复调用仍返回结果', again.length === 1 && again[0].bytes === got[0].bytes);
ok('重复调用没有再打网络', hits === hitsBefore, `hits ${hitsBefore} → ${hits}`);

// 全失败：不抛，返回空
const none = await downloadImages({
  dataDir,
  messageId: 'MSG999',
  images: [{ index: 1, url: `${base}/missing.png` }],
  log,
});
ok('全失败返回空数组而不是抛', Array.isArray(none) && none.length === 0);
ok('失败有日志（不是静默）', logs.some((l) => l.includes('图1')));

// 没有 url 的段直接跳过
const noUrl = await downloadImages({ dataDir, messageId: 'MSG888', images: [{ index: 1, url: null }], log });
ok('没有 url 的图跳过', noUrl.length === 0);

// ── 4. 占用统计 ─────────────────────────────────────────────────────────
console.log('\n[4] mediaUsage：面板上的那行数字');

const usage = await mediaUsage(dataDir);
ok('数到 1 个文件', usage.files === 1, `${usage.files}`);
ok('数到 1 天', usage.days === 1, `${usage.days}`);
ok('字节数大于 0', usage.bytes > 0, `${usage.bytes}`);

const emptyUsage = await mediaUsage(join(dataDir, 'nope'));
ok('目录不存在时返回零而不是抛', emptyUsage.files === 0 && emptyUsage.bytes === 0);

// ── 5. 投递内容：开关边界（最关键的一条） ────────────────────────────────
console.log('\n[5] buildUserContent：开关关着时一个 image part 都不能有');

const fakeRef = { attachmentId: 'att-1', mediaType: 'image/png', bytes: 7, width: 1, height: 1 };
const withImage = buildUserContent('看这个 [图1]', [{ index: 1, ref: fakeRef }]);
ok('有图时是 text + image', withImage.length === 2 && withImage[1].type === 'image');
ok('文字排在图前面', withImage[0].type === 'text');

const textOnly = buildUserContent('看这个 [图1]', []);
ok('没有可用图时只有 text', textOnly.length === 1 && textOnly[0].type === 'text');

const emptyBoth = buildUserContent('', []);
ok('文字和图都空时给占位，不投空消息', emptyBoth.length === 1 && emptyBoth[0].text === '[图片]');

// ── 6. 桥层的开关：关着时连 prepareMedia 都不该被调用 ────────────────────
//
// 这一条比 buildUserContent 更靠上：如果开关只拦在拼 content 那一步，
// 图其实已经被下载、已经被送进宿主附件库了 —— 用户以为关了，字节早出去了。
// 必须保证**调用链根本没走到那儿**。
console.log('\n[6] ConversationBridge：开关关着时完全不碰图');

const { ConversationBridge } = await import('../lib/conversation.js');

let prepareCalls = 0;
const makeBridge = (vision) =>
  new ConversationBridge({
    getAgents: () => null,
    getSessionId: () => '',
    sendOut: async () => ({ ok: true }),
    log: () => {},
    visionEnabled: () => vision,
    prepareMedia: async () => {
      prepareCalls += 1;
      return [{ index: 1, ref: fakeRef }];
    },
  });

const msgWithImage = { peerId: '1', text: '看图 [图1]', images: [{ index: 1, url: 'http://x/1.png' }] };

prepareCalls = 0;
const offContent = await makeBridge(false)._buildContent([msgWithImage], '看图 [图1]');
ok('关着：只有 text', offContent.length === 1 && offContent[0].type === 'text');
ok('关着：prepareMedia 一次都没被调用', prepareCalls === 0, `调用了 ${prepareCalls} 次`);

prepareCalls = 0;
const onContent = await makeBridge(true)._buildContent([msgWithImage], '看图 [图1]');
ok('开着：text + image', onContent.length === 2 && onContent[1].type === 'image');
ok('开着：prepareMedia 被调用了一次', prepareCalls === 1, `调用了 ${prepareCalls} 次`);

// prepareMedia 抛错时不能连累文字
const broken = new ConversationBridge({
  getAgents: () => null,
  getSessionId: () => '',
  sendOut: async () => ({ ok: true }),
  log: () => {},
  visionEnabled: () => true,
  prepareMedia: async () => {
    throw new Error('下载炸了');
  },
});
const survived = await broken._buildContent([msgWithImage], '看图 [图1]');
ok('图挂了文字还在', survived.length === 1 && survived[0].type === 'text');

// 没提供 prepareMedia（老宿主）也不能崩
const noPrep = new ConversationBridge({
  getAgents: () => null,
  getSessionId: () => '',
  sendOut: async () => ({ ok: true }),
  visionEnabled: () => true,
});
const noPrepContent = await noPrep._buildContent([msgWithImage], '看图 [图1]');
ok('没有 prepareMedia 时降级成纯文字', noPrepContent.length === 1 && noPrepContent[0].type === 'text');

await rm(dataDir, { recursive: true, force: true });
await new Promise((r) => server.close(r));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
