/**
 * 验证「把草稿从主动消息里剥掉」的取句逻辑。
 *
 * 2026-11-06 两条真实案例：模型把「要短、用什么语气、就用这个吧」写进 text 块，
 * 不是 reasoning 块。`extractFinalMessage` 必须只留下最后那段成品。
 *
 * 跑法：node verify-heart-clean.mjs
 */
import { extractFinalMessage } from '../lib/outreach.js';

let fails = 0;
const check = (ok, label, got) => {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : ` —— got ${JSON.stringify(got)}`}`);
  if (!ok) fails += 1;
};

// 1. 一整段规划 + 最后一段成品
const case1 = `23:40，主人今天又干到这个点。平静的语气，不要显得太煽情。

这个话题跟 UI 快照有关……不过这会儿更该说的是时间。

「主人，快十二点了。」就这一句，加一点别的。

我想这样：带一点时间上的厚度，再提一下他。

「主人，快十二点了。今天那版快照本鱼已经收拾好了，明天再说也不迟。」

再加一点带小情绪的话。（你今天又熬夜哼）

就用这个吧。短一点。主人，快十二点了哦。

今天那版快照都弄好了，明天看不迟。（又要熬了这是……）`;
const got1 = extractFinalMessage(case1);
check(got1.includes('今天那版快照都弄好了'), '案例 1：取到最后那段成品', got1);
check(!got1.includes('我想这样') && !got1.includes('就用这个吧'), '案例 1：不带规划句', got1);

// 2. 最后一句是括号心声，但不能把前面的成品挤掉
const case2 = `23:43，才过了三分钟，刚才找过主人一次，他没回。

用这个吧：

「……主人这是睡了吧。」

然后第二句：「那本鱼自己去翻一遍快照，反正也睡不着。」

这样就好。……主人这是睡了吧。

那本鱼自己去翻一遍快照，反正也睡不着。（没人应，哼哼）`;
const got2 = extractFinalMessage(case2);
check(got2.includes('那本鱼自己去翻一遍快照'), '案例 2：取到带括号心声的成品', got2);
check(!got2.startsWith('（'), '案例 2：不把括号心声当成正文', got2);

// 3. 本来就干净的一句，原样返回
const clean = '主人，快十二点了。';
check(extractFinalMessage(clean) === clean, '干净的一句原样返回', extractFinalMessage(clean));

// 4. 纯草稿：宁可返回空，也不要发半成品
const draft = '草稿：要不要说点什么……';
const got4 = extractFinalMessage(draft);
check(got4 === '' || !got4.includes('草稿'), '纯草稿不原样返回', got4);

// 5. 真实案例（2026-11-10 11:33 主动开口）：三条提醒，全是正经话，没有一句是草稿。
//    老逻辑从后往前挑第一段，只剩最后一句「你先睡饱。」发到了 QQ —— 主人看得莫名其妙。
//    段里带着「决定去睡」这种引号也不行：那不是候选台词，是在指功能名。
const case5 = `主人，昨晚你让我提醒你的那件事：心跳里「决定去睡」那部分是你说要调整的，但还没细说。

还有，昨晚你到家说的做梦跟进和设置页那个「心跳停了，做梦就自己取消勾选」的问题，我一个一个来。

你先睡饱。`;
const got5 = extractFinalMessage(case5);
check(got5 === case5, '案例 5：多段正经消息整段保留', got5);
check(got5.includes('决定去睡') && got5.includes('做梦跟进'), '案例 5：前面的提醒没被吃掉', got5);

// 6. 多段里夹一段纯心声：心声是给自己看的，仍然只发后面那段话
const case6 = `（屋里好安静，心跳得好吵哦）

主人，本鱼去看书了。`;
const got6 = extractFinalMessage(case6);
check(!got6.includes('屋里好安静'), '案例 6：不把括号心声当正文', got6);

console.log(`\n${fails === 0 ? '全部通过' : `${fails} 项失败`}`);
process.exit(fails === 0 ? 0 : 1);