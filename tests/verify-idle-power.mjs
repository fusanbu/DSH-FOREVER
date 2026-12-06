/**
 * 后台省电与按需读盘：#24 的回归钉子。
 *   node verify-idle-power.mjs
 *
 * 钉四件事：
 *   1. `ForeverStore.rev` 每次写盘都 +1（注入缓存靠它判断「要不要重读」）；
 *   2. `changeStamp()` 只看 mtime/size：外部直接改文件也能被察觉，读完内容不变时稳定；
 *   3. `USER.md.bak-*` 最多留 20 份，且同一毫秒连写也不会互相覆盖；
 *   4. 面板预览渲染**不覆盖**真正注入那一次留下的 `lastDrop` / `lastIds`。
 *   另外用几条源码断言盯住「藏起来就停」的那几处接线（这类行为在 Node 里跑不出来）。
 */
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'forever-idle-home-'));

const { ForeverStore } = await import('../lib/store.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');
const { lastDrop, lastIds, renderContractLayer, renderPersonTrack, renderRoutes } = await import('../lib/prompt.js');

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

const root = await mkdtemp(join(tmpdir(), 'forever-idle-db-'));
const store = await new ForeverStore({ dir: root, log: () => {} }).init();

console.log('\n【1】rev：每次写盘都 +1');
{
  const start = store.rev;
  await store.writeBeat({ energy: 3 });
  ok('写心跳 +1', store.rev === start + 1, `${start} → ${store.rev}`);
  const afterBeat = store.rev;
  await store.appendEpisode({
    id: 'e_rev1',
    version: 1,
    at: Date.now(),
    hook: '测一下',
    zone: 'present',
    expiresAt: Date.now() + 3600e3,
  });
  ok('追加一条钩子 +1', store.rev === afterBeat + 1, `${afterBeat} → ${store.rev}`);
  const afterEp = store.rev;
  await store.createDoc({ bucket: 'work', title: 'rev 测试', body: '正文' });
  ok('建一篇档案 +1', store.rev === afterEp + 1, `${afterEp} → ${store.rev}`);
  const afterDoc = store.rev;
  await store.createBucket('临时桶');
  ok('建一个空分组也 +1（目录变了，面板要看得见）', store.rev === afterDoc + 1, `${afterDoc} → ${store.rev}`);
  const afterBucket = store.rev;
  await store.deleteBucket('临时桶');
  ok('删分组也 +1', store.rev === afterBucket + 1, `${afterBucket} → ${store.rev}`);
}

console.log('\n【2】changeStamp：外部改动察觉得到，没改动就稳定');
{
  const before = await store.changeStamp();
  const again = await store.changeStamp();
  ok('什么都没做时两次指纹相同', before === again);
  ok('指纹里没有档案正文（只是路径:大小:mtime）', !before.includes('正文'), before.slice(0, 60));

  // 外部（人直接改文件）写一篇档案
  const file = join(root, 'cortex', 'work', '外部改的.md');
  await writeFile(file, '---\ntitle: "外部改的"\n---\n\n正文\n', 'utf8');
  const afterExternal = await store.changeStamp();
  ok('外部新增文件 → 指纹变了', afterExternal !== before);

  // 内容改一个字（mtime 变）
  await writeFile(file, '---\ntitle: "外部改的"\n---\n\n正文改了\n', 'utf8');
  const afterEdit = await store.changeStamp();
  ok('外部改内容 → 指纹再变', afterEdit !== afterExternal);

  // 走 store 自己写：rev 也变了，两条路都能察觉
  const revBefore = store.rev;
  await store.updateDoc('work/外部改的.md', { body: '又改了' });
  ok('走 store 写同时 rev +1', store.rev === revBefore + 1, `${revBefore} → ${store.rev}`);
}

console.log('\n【3】USER.md 备份：最多 20 份，同毫秒也不互相覆盖');
{
  // 25 次整篇重写 = 24 次备份机会（第一次没有旧内容）
  for (let i = 0; i < 25; i += 1) {
    await store.writeContract(`# 契约\n\n- 第 ${i} 版\n`);
  }
  const backups = (await readdir(join(root, 'semantic'))).filter((n) => n.includes('.bak-'));
  ok('备份数量被压在 20 份以内', backups.length <= 20, `${backups.length} 份`);

  // 同一毫秒连写两次：毫秒时间戳让两份都在
  await store.appendContract('- 第一条');
  const b1 = await store.writeContract('# 契约\n\n- 甲\n');
  const b2 = await store.writeContract('# 契约\n\n- 乙\n');
  ok('连续两次重写各留一份备份', b1.backup !== b2.backup, `${b1.backup ? 'b1' : 'null'} / ${b2.backup ? 'b2' : 'null'}`);
  ok('备份文件名带毫秒（长度比秒级长）', String(b2.backup).length > String(join(root, 'semantic', 'USER.md.bak-20261126-120000')).length);
  const newestBackup = await readFile(b2.backup, 'utf8');
  ok('最新一份备份是紧邻的上一版', newestBackup.includes('甲'), newestBackup.slice(0, 40));
  const finalBackups = (await readdir(join(root, 'semantic'))).filter((n) => n.includes('.bak-'));
  ok('连写之后仍在 20 份以内', finalBackups.length <= 20, `${finalBackups.length} 份`);
}

console.log('\n【4】预览渲染不记账：lastDrop / lastIds 是真注入的现场');
{
  const settings = { ...DEFAULT_SETTINGS };
  const routeTable = {
    generatedAt: Date.now(),
    routes: {
      白质测试: { rel: 'work/白质测试.md', bucket: 'work', title: '白质测试', holders: 1 },
      路径安全: { rel: 'work/路径安全.md', bucket: 'work', title: '路径安全', holders: 1 },
    },
  };

  const trueText = renderRoutes(routeTable, settings); // 真注入：记账
  const snapIds = [...lastIds.l2];
  const snapDrop = lastDrop.l2;
  const previewText = renderRoutes(routeTable, settings, { track: false }); // 面板预览：不记账
  ok('预览不覆盖 lastIds', JSON.stringify(lastIds.l2) === JSON.stringify(snapIds), JSON.stringify(lastIds.l2));
  ok('预览不覆盖 lastDrop', lastDrop.l2 === snapDrop, `${lastDrop.l2} vs ${snapDrop}`);
  ok('预览正文与真注入一致', previewText === trueText);

  // 换一张只有 1 个分类的路由表来预览：如果它记账了，lastDrop 会变
  renderRoutes({ routes: { 单类: { rel: 'work/单类.md', bucket: 'work' } } }, settings, { track: false });
  ok('换内容预览也不会把 lastIds 改掉', JSON.stringify(lastIds.l2) === JSON.stringify(snapIds));

  const contractTrue = renderContractLayer('# 契约\n\n- 甲\n- 乙\n', settings);
  const cIds = [...lastIds.l1];
  const contractPreview = renderContractLayer('# 契约\n\n- 甲\n- 乙\n', settings, { track: false });
  ok('契约预览不覆盖 lastIds.l1', JSON.stringify(lastIds.l1) === JSON.stringify(cIds));
  ok('契约预览正文与真注入一致', contractPreview === contractTrue);

  const now = Date.now();
  const episodes = [
    {
      id: 'e_present_1',
      version: 1,
      at: now,
      hook: '刚在写测试',
      zone: 'present',
      expiresAt: now + 3600e3,
      open: true,
      sticky: false,
      consolidatedAt: 0,
      track: 'event',
      type: 'todo',
      source: 'ds',
    },
  ];
  const personTrue = renderPersonTrack(episodes, settings, now);
  const pIds = [...lastIds.person];
  renderPersonTrack(episodes, settings, now, { track: false });
  ok('人物线预览不覆盖 lastIds.person', JSON.stringify(lastIds.person) === JSON.stringify(pIds));
  ok('人物线真的渲染出了东西（否则上一条是空转）', personTrue.includes('刚在写测试'), personTrue.slice(0, 40));
}

console.log('\n【5】源码接线：藏起来就停、雾不再无限动');
{
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  ok('有 pageHidden / usePageVisible 两个工具', client.includes('function pageHidden()') && client.includes('function usePageVisible()'));
  // 注释里提到那个旧写法是允许的（解释「为什么不这么写」），代码里不许再出现。
  const codeLines = client.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  ok(
    '不再用 document.querySelector 去找根节点',
    !codeLines.some((l) => l.includes("document.querySelector('.MM_root')")),
  );
  ok('海马体的漂移 keyframes 已删除', !client.includes('MM_fogDrift'));
  ok('雾的静态档位还在', client.includes('data-fog="deep"') && client.includes('filter:blur(7.4px)'));
  ok('核心波动循环会检查页面可见性', /pageHidden\(\)[^]{0,80}stop\(\)/.test(client));
  ok('顶栏心电图循环也检查', (client.match(/pageHidden\(\)/g) || []).length >= 4, `出现 ${(client.match(/pageHidden\(\)/g) || []).length} 次`);
  ok('overview 轮询受 visible 控制', /const timer = setInterval\(load, 15000\)/.test(client) && /\[load, visible\]/.test(client));
  ok('QQ 状态轮询受 visible 控制', /setInterval\(tick, 2000\)/.test(client) && /\[visible\]/.test(client));
  ok('心电图配色只在 readColors 里读一次（不逐帧 getComputedStyle）', (client.match(/getComputedStyle\(root\)/g) || []).length <= 2);
  // 2026-12-01 皮层换成交付包 06 的定稿壳层：过滤框还在；「展开其余」是旧列表
  // 为了几百个按钮做的截断，新引擎按分组渲染（现在 90 多篇，量级还够），不再有那颗按钮。
  ok('皮层有过滤框', client.includes('过滤：标题 / 路径 / 触发词'));
  ok('白质两套皮肤都有搜索框', client.includes('id="s3Search"') && client.includes('id="s1SearchInput"'));

  const index = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('刷新注入先看 rev', /diskCache\.rev !== store\.rev/.test(index));
  ok('外部改动靠 stamp 兜（每 3 秒最多扫一次）', /STAMP_MIN_INTERVAL_MS/.test(index) && /store\.changeStamp\(\)/.test(index));
  ok('读盘派生块被单独拎出来复用', /const loadDiskLayers = async/.test(index));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);