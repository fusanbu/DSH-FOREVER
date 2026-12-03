/**
 * 侧栏那颗 QQ 小灯：两处状态判断必须同源。
 *
 * 用户的诉求是「一眼看出在不在线」。如果面板说在线、侧栏说离线，
 * 这个功能就废了 —— 而这种漂移最容易在改动里悄悄发生
 * （比如有人顺手在 QqPane 里又写一份判断）。
 *
 * 所以这里只钉两条：
 *   1. `qqLoginState()` 存在，并且 QqPane 用的是它，不是自己重算；
 *   2. 侧栏注册挂的是带灯的图标组件。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? '.';
const src = readFileSync(join(root, 'client.js'), 'utf8');

let pass = 0;
let fail = 0;
const check = (ok, label, extra) => {
  if (ok) {
    pass += 1;
    console.log('✓', label);
  } else {
    fail += 1;
    console.log('✗', label, extra ?? '');
  }
};

check(/function qqLoginState\(status\)/.test(src), '存在共用的 qqLoginState()');
check(/function useQqLamp\(/.test(src), '存在 useQqLamp() 轮询钩子');
check(/function ForeverSidebarIcon\(/.test(src), '存在带灯的侧栏图标组件');

// QqPane 里必须是解构自 qqLoginState，而不是自己再算一遍
check(
  /const \{ label: loginLabel, tone: loginTone \} = qqLoginState\(status\)/.test(src),
  'QqPane 的状态条用的是共用判断',
);

// 旧的「自己算一份」痕迹不应回来
const ownTone = /const loginTone =\s*\n\s*loginState === 'online'/.test(src);
check(!ownTone, 'QqPane 没有另写一份 tone 判断', ownTone ? '又出现了一份独立判断' : '');

// 侧栏注册挂的是带灯图标
check(
  /slots\.inject\('sidebar\.panellist'[\s\S]{0,400}?ForeverSidebarIcon,/.test(src),
  '侧栏注册挂的是 ForeverSidebarIcon',
);

// 灯的样式必须在（蓝/灰/未知三态）
check(/\.MM_sideLamp\[data-on="1"\]/.test(src), '灯有「亮」态样式');
check(/\.MM_sideLamp\[data-known="0"\]/.test(src), '灯有「还不知道」态样式');

// **「亮」态必须自己设 background。**
// 底色写在公用规则里（离线灰），只提 opacity/光晕的话，
// 在线时底色仍是灰的 —— 表现是「明明在线，灯却是离线色」。2026-11-03 真踩过。
const onBlock = (() => {
  const start = src.indexOf('.MM_sideLamp[data-on="1"]');
  const end = src.indexOf('}', start);
  return start >= 0 && end > start ? src.slice(start, end) : '';
})();
check(/background\s*:/.test(onBlock), '「亮」态自己设了 background（不是只提亮）');

// **关键回归**：灯在侧栏里，而侧栏不在 `.MM_root` 主题作用域内。
// 一旦有人把颜色改回 `--neon2` / `--text-mute`，灯会变成透明的点
// —— 页面看着完全没变化，但代码"没错"。2026-11-03 真踩过。
const lampStart = src.indexOf('.MM_sideLampWrap');
const lampEnd = src.indexOf('.MM_frameEmpty', lampStart);
const lampBlock = lampStart >= 0 && lampEnd > lampStart ? src.slice(lampStart, lampEnd) : '';
check(lampBlock !== '', '能切出灯的样式段');
check(!/var\(--neon/.test(lampBlock), '灯的样式没用面板主题变量（--neon*）');
check(!/var\(--text-mute/.test(lampBlock), '灯的样式没用面板主题变量（--text-mute）');
check(/var\(--dsw-/.test(lampBlock), '灯用的是宿主 token（--dsw-*）');

// 颜色可配置：宿主把颜色塞进 status.lamp，前端通过 --MM_lamp 覆盖
const hostSrc = readFileSync(join(root, 'index.js'), 'utf8');
const modelSrc = readFileSync(join(root, 'lib', 'model.js'), 'utf8');
check(/lamp:\s*\{[\s\S]{0,160}?on:\s*String\(settings\.qqLampOnColor/.test(hostSrc), 'status 里带回了灯的颜色');
check(/qqLampOnColor/.test(modelSrc) && /qqLampOffColor/.test(modelSrc), '设置里有灯的颜色字段');
check(/--MM_lamp/.test(lampBlock), '灯支持用 --MM_lamp 覆盖颜色');
check(/useQqLamp\(\)/.test(src), '侧栏图标用的是带颜色的 useQqLamp');
// 尺寸：8px 缩 30% → 6px
const sizeHit = /\.MM_sideLamp\{[\s\S]{0,260}?width:(\d+)px/.exec(src);
check(sizeHit?.[1] === '6', '灯是 6px（原 8px 缩 30%）', sizeHit?.[1]);

// **整段 CSS 模板里不能出现反引号。**
//
// CSS 被包在 `const CSS = \`…\`` 里，注释或规则里一旦出现反引号，
// 模板会提前结束、剩下的 CSS 被当成 JS 解析 —— 整个 client 模块加载失败，
// 表现是「改了但页面完全没变化」。2026-11-03 真踩过（注释里写了 `--neon2`）。
const cssStart = src.indexOf('const CSS = `');
const cssEnd = src.indexOf('`;', cssStart);
check(cssStart >= 0 && cssEnd > cssStart, '能定位 CSS 模板段');
if (cssStart >= 0 && cssEnd > cssStart) {
  const cssBody = src.slice(cssStart + 'const CSS = `'.length, cssEnd);
  const stray = [...cssBody.matchAll(/`/g)];
  check(stray.length === 0, 'CSS 模板里没有反引号', stray.length ? `出现 ${stray.length} 处` : '');
}

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项失败`}：${pass} 通过`);
process.exit(fail === 0 ? 0 : 1);
