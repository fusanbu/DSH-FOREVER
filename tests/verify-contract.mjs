/**
 * 写入守则的回归：**逐条**确认每个判据还在 —— 只是要问对地方。
 *
 * 为什么需要这个文件：压缩文字最容易出的事不是报错，是**悄悄丢掉一条判据**。
 * 丢完之后模型照常工作、面板照常显示，只是某些该记的东西不再被记 ——
 * 这种损失要等一两个月后「怎么感觉她忘性变大了」才会被发现。
 *
 * ── 2026-11-09：断言换了对象，判据一条没少 ──
 *
 * 这一天做了一次腾挪：四区的寿命/条数、L4 的写入判据，原来都写在 `contract.js`
 * 的常驻注入里，而那几样东西**属于各自的功能**——`forever_encode` 和
 * `forever_consolidate` 的说明本来就每轮随工具表发出去。
 *
 * 用分词器量过：注入里「近况」那行 92% 的词在常驻工具说明里已经出现过，
 * 「余温」91%、「当下」78%。一半的字在说模型刚看过的话。
 *
 * 所以判据搬回了各自工具的说明里，注入从 955 字符降到 358。
 * 这个文件也跟着改：**它测的是「判据还在不在」，不是「在哪个字符串里」。**
 * 判据在工具说明里、且那个工具是常驻的，就等于每轮都看得见。
 *
 *   node verify-contract.mjs
 */
import { renderWriteContract } from '../lib/contract.js';
import { buildTools } from '../lib/tools.js';
import { ALWAYS_ON } from '../lib/tool-gate.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) { pass += 1; console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`); }
};

const BASE = { qqEnabled: false, selfName: '本鱼', userName: '主人' };
const text = renderWriteContract(BASE);

/**
 * 工具说明的全文：description + 每个参数的 description。
 *
 * 两处都算，因为模型这两处都读得到 —— 一个工具的「说明」不只是开头那段，
 * 参数说明同样是它在用的字。只测 description 会漏掉写在 `hook` 参数上的那半句。
 */
const tools = buildTools({ store: () => null, getSettings: () => ({}), saveSettings: async () => {} });
const toolText = (name) => {
  const t = tools.find((x) => x.name === name);
  if (!t) return '';
  let out = String(t.description ?? '');
  for (const p of Object.values(t.parameters?.properties ?? {})) out += `\n${p?.description ?? ''}`;
  return out;
};
const encodeText = toolText('forever_encode');
const consolidateText = toolText('forever_consolidate');

console.log('\n[0] 判据所在的那两个工具是常驻的（不是按需挂的）');

ok('forever_encode 常驻', ALWAYS_ON.includes('forever_encode'));
ok('forever_consolidate 常驻', ALWAYS_ON.includes('forever_consolidate'));
ok(
  '两个工具的说明都拿得到（空说明等于判据丢了）',
  encodeText.length > 400 && consolidateText.length > 200,
  `${encodeText.length} / ${consolidateText.length}`,
);

console.log('\n[1] L4 皮层的四条写入判据（在 forever_consolidate 的说明里）');

ok('排障有结论', /排障.*结论/.test(consolidateText));
ok('多步骤的活干完', /多步骤/.test(consolidateText));
ok('定了口径 / 规格 / 命名', /口径/.test(consolidateText) && /命名/.test(consolidateText));
ok('可复用的流程（命令、参数、顺序）', /可复用/.test(consolidateText) && /参数/.test(consolidateText));
// 这四条写在这里而不是注入里，理由要说清：它们属于 L4，L4 的家就是这个工具。
ok('四条判据没被写进常驻注入（有家可归的不许占注入）', !/排障有结论/.test(text));

console.log('\n[2] L3 两区（在 forever_encode 的说明里）');

ok('两个区名都在', ['present', 'moment'].every((z) => encodeText.includes(`zone=${z}`)), encodeText.match(/zone=\w+/g)?.join(' '));
ok('当下标了 4 小时过期', /4 小时/.test(encodeText) && /过期/.test(encodeText));
ok('日记和近况已经删了', !/zone=diary/.test(encodeText) && !/zone=state/.test(encodeText));
ok('没有待办区了（待办有家可归）', !/zone=todo/.test(encodeText));
ok('余温标了不注入', /zone=moment/.test(encodeText) && /不注入/.test(encodeText));
ok('余温一天最多一条（2026-11-28 择优覆盖）', /一天最多一条/.test(encodeText), encodeText.match(/一天[^，。]*/)?.[0]);
ok('余温是稀缺的、宁缺毋滥', /稀缺/.test(encodeText) && /宁缺毋滥/.test(encodeText));
// gist 是老参数（自动落到 echo）：它存在，老调用方与老测试才不用改。
// 新模型该填的是 `mid` / `echo` 这两个三阶模糊字段。
const encodeTool = tools.find((x) => x.name === 'forever_encode');
ok('余温要顺手给 gist（是参数，不是说说）', Boolean(encodeTool?.parameters?.properties?.gist));
ok('余温三阶：mid 是参数', Boolean(encodeTool?.parameters?.properties?.mid));
ok('余温三阶：echo 是参数', Boolean(encodeTool?.parameters?.properties?.echo));
ok('择优覆盖：overwrite 是参数', Boolean(encodeTool?.parameters?.properties?.overwrite));

console.log('\n[3] 各区的关键细节');

ok('当下续上要带 replaces', /replaces/.test(encodeText));
ok('当下 4 小时', /4 小时/.test(encodeText));
ok('两区一句话分界（当下 / 我们）', /分界/.test(text) && /「当下」/.test(text) && /「我们」/.test(text));

console.log('\n[4] 硬边界（留在常驻注入里 —— 这几个没有家）');

// 2026-11-15：日记区删掉之后，「用回忆的口吻写日记」这条也失去了载体。
// 它的教训还在（做过的事该记、但写成回忆），只是现在归 L4 —— 档案正文该那么写。
ok('不再教「用回忆的口吻写日记」', !/zone=diary/.test(text) && !/回忆的口吻/.test(text));
ok('不再写「工作流水一层都不收」', !/一层都不收/.test(text));

console.log('\n[5] sticky 与红线');

// 2026-11-28 改：sticky = 誓言/关系节点，永不彻底遗忘，但**仍会慢速变糊**
// （3 倍慢速沉淀成核心感觉）。它不再是「连糊都不糊」。
ok('sticky 是誓言 / 关系节点', encodeText.includes('sticky=true') && /誓言/.test(encodeText));
ok('sticky 承诺「永不彻底遗忘」', /永不彻底遗忘/.test(encodeText));
ok('sticky 说明会慢速变糊', /慢速变糊/.test(encodeText));
ok('不再承诺「不可淡」', !/不可淡/.test(encodeText));
ok('红线：只收明说的', /红线/.test(text) && /明说/.test(text));
ok('红线的正例（加班）', /加班/.test(text));
ok('红线的反例（有点烦）', /有点烦/.test(text));
ok('「我认为 X」比不记更糟', /我认为主人/.test(text) && /比不记更糟/.test(text));
ok('L3 只放「当下」和「我们」', /L3 只写两样/.test(text) && /「当下」/.test(text) && /「我们」/.test(text));

console.log('\n[6] L1 契约与 L0 的写权边界');

// 2026-11-09：L1 由「习惯」改成「契约展示层」，并加了准入判据。
// 当天晚些又放宽了一次：第三条从「违反就是错」换成「说得清不这么做的代价」，
// 于是**该做的也能写**了（L1 本来就没有执行者，它更像开工前先看一眼的说明）。
// 但两条底线没动：无家可归（归属）、说得清代价（否则就只是偏好）。
ok('L1 该做的和不该做的都能写', text.includes('forever_contract') && /该做的和不该做的都能写/.test(text));
ok('第三条换成「说得清代价」', /说得清/.test(text) && /代价/.test(text));
// 2026-12-06：写入契约只留「什么时候值得记」的触发，细则收口到 forever_contract 的工具说明。
// 断言跟着换地方 —— 测的是「判据还在不在」，不是「在哪个字符串里」。
ok('正向条目要给例外条件（细则在 forever_contract 说明里）', /默认 X，除非 Y/.test(toolText('forever_contract')));
ok('L1 还要求「无家可归」', /无家可归/.test(text));
ok('L0 不许写', /L0 基因不许写/.test(text));
ok('L0 的理由：那是用户的、模型侧没有工具', /模型侧没有这个工具/.test(text));

console.log('\n[7] 「不值得写」—— 它搬到 forever_consolidate 的说明里了');

// 这条判据属于 L4（它说的是「什么样的内容不配进皮层」），所以跟着四条判据回家。
ok('「不值得写」还在', /不值得写/.test(consolidateText));
ok('不值得写：寒暄', /寒暄/.test(consolidateText));
ok('不值得写：一次性结论', /一次性结论/.test(consolidateText));
ok('不值得写：能翻文件读到的', /翻文件/.test(consolidateText));
ok('不值得写：已被覆盖的', /已被覆盖/.test(consolidateText));
ok('空转的「一回合最多一条」已经删掉', !/一回合 L3 最多一条/.test(text));

console.log('\n[8] triggers 的写法（在 forever_consolidate 的参数说明里）');

ok('要三到六个具体词', /三到六个/.test(consolidateText));
ok('泛词不当路由', /泛词/.test(consolidateText) && /路由/.test(consolidateText));

console.log('\n[9] 条件注入：看图提示');

const visionOff = renderWriteContract({ ...BASE, qqEnabled: true, qqImageVision: false });
const visionOn = renderWriteContract({ ...BASE, qqEnabled: true, qqImageVision: true });
ok('QQ 开 + 看图关 → 有提示', /\[图N\]/.test(visionOff) && /别猜/.test(visionOff));
ok('QQ 开 + 看图开 → 没有提示', !/\[图N\]/.test(visionOn));
ok('QQ 关 → 没有提示', !/\[图N\]/.test(text));

console.log('\n[10] 称呼占位符');

ok('称呼填进红线句', text.includes('我认为主人'));
ok('留空时退回「我 / 你」', renderWriteContract({ qqEnabled: false }).includes('我认为你'));

// 自称（selfName）在这一段里已经不出场了：原来那句「他说明天让本鱼看方案」
// 跟着四区一起搬去了 forever_encode 的说明。所以这里直接测 namesOf ——
// 剥花括号和截断是**防护逻辑**，跟文案里有没有这句话无关，不该跟着文案一起消失。
const { namesOf } = await import('../lib/contract.js');
ok('namesOf 剥掉花括号', !namesOf({ selfName: '{{本鱼}}', userName: '{{model}}' }).self.includes('{{'));
ok('namesOf 里留空退回「我 / 你」', namesOf({}).self === '我' && namesOf({}).user === '你');
ok('namesOf 截到 24 字', namesOf({ selfName: 'x'.repeat(100) }).self.length === 24);
ok('namesOf 剥花括号后还留着字（不是剥成空）', namesOf({ selfName: '{{本鱼}}' }).self === '本鱼');

console.log('\n[11] 开关与长度');

ok('writeContract:false → 空字符串', renderWriteContract({ writeContract: false }) === '');
const sizes = [text.length, visionOff.length, visionOn.length];
// 2026-11-09：判据腾回工具的说明之后，这段从 955 掉到 358 上下。
// 上限**继续往下走**，不跟着放宽 —— 放宽上限这个动作本身就是失控的开始。
ok('三种形态都不超过 500 字符', Math.max(...sizes) <= 500, sizes.join(' / '));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
