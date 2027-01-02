/**
 * The long continuation cases (issue 2826). A person wrote the Chapters with a fact or with the scene. Each other Chapter is a day of
 * the same pedlar, from the sentences below, so a long manuscript needs no file and is the same each time. These Chapters have no
 * fact about the scenes, and they are no real prose.
 */
import closedScene from "../../../../fixtures/continuation-cases/long-closed-scene.json" with { type: "json" };
import oldPromise from "../../../../fixtures/continuation-cases/long-old-promise.json" with { type: "json" };
import type { ContinuationCase, WriterInput } from "./continuation-cases.ts";

type Chapter = WriterInput["volumes"][number]["chapters"][number];

const TOWNS = ["青石渡", "杏花湾", "双河口", "黄泥铺", "柳林集", "沙头镇", "竹桥", "马家滩", "南津关", "牛角湾", "大王庙", "谷雨寨"];
const GOODS = ["针线", "木梳", "火柴", "粗瓷碟", "麻绳", "灯芯", "蒲扇", "皂角", "铁锅铲", "竹筛", "年画", "草纸", "纽扣", "胭脂", "烟叶", "油纸"];
const PEOPLE = ["卖鱼的老丁", "磨坊的周嫂", "打更的阿四", "私塾的梁先生", "摆渡的老秦", "做豆酱的孙婶", "看祠堂的老吴", "箍桶的小满", "卖炭的冯二",
  "养蜂的曹伯", "裱画的许师傅", "开茶馆的胖婶"];
const SENTENCES = [
  "天刚亮，阿陶就挑着货箱进了{镇}。", "{镇}的早市不大，从东头走到西头只要一袋烟的工夫。", "阿陶把担子放在{镇}的石阶上，先把{货}摆出来。",
  "{人}站在担子前面，把{货}翻来覆去地看。", "“这{货}怎么卖？”{人}问。", "阿陶报了价，{人}摇摇头，走出去几步，又走了回来。",
  "最后{人}拿了两样{货}，少给了一文钱。", "阿陶没有计较，把钱收进腰里的布袋。", "中午太阳很大，街上的狗都躲到了墙根底下。",
  "阿陶坐在树荫里吃干粮，{人}端了一碗凉水出来给他。", "“今年的雨水少。”{人}说，“田里的秧苗都蔫了。”", "阿陶说上游也是这样，{镇}那边连井都浅了一截。",
  "下午来了一阵风，把摊子上的{货}吹落了一地。", "{人}帮他一样一样捡起来，拍掉上面的灰。", "“你一年要走多少路？”{人}问他。",
  "阿陶说没有算过，反正鞋子穿破了四双。", "{人}听了直笑，说自己这辈子没有出过{镇}。", "傍晚下起小雨，阿陶把{货}收进货箱，盖上油布。",
  "他在{镇}的小店里要了一张铺，店家只收了半价。", "夜里雨停了，屋檐还在滴水，隔壁有人在咳嗽。", "阿陶点着灯，把一天的账记在本子上。",
  "这一天卖得最好的是{货}，别的都没有怎么动。", "他想，下一回要多进一些{货}。", "{人}的孩子跑过来，想要一颗糖，阿陶给了他两颗。",
  "“明天往哪里去？”{人}问。", "阿陶说先到{镇}，再看天气。", "{镇}前面有一段烂泥路，车子走不了，只能挑着过去。",
  "他走得很慢，肩膀换了好几回。", "路上碰见{人}，两个人结伴走了一程。", "{人}讲起年轻时候赶庙会的事，讲到高兴的地方，把担子都放下了。",
  "阿陶听着，没有插话。", "到了岔路口，{人}往北，阿陶往南。", "河面上有几只鸭子，船家喊了一声，鸭子就散开了。",
  "船钱涨了一文，阿陶跟船家讲了半天，还是照涨的付了。", "船上挤着十来个人，{人}也在，怀里抱着一捆{货}。", "水很平，船走得稳，有人靠着船舷睡着了。",
  "“你上回卖给我的{货}，用了半年还好好的。”{人}说。", "阿陶听了很高兴，又送了他一小包针。", "{镇}的集是逢五逢十，他来早了一天，街上空空的。",
  "他索性歇了半日，把货箱里里外外擦了一遍。", "箱子的搭扣松了，他找{人}借了一把钳子。", "{人}替他修好搭扣，说什么也不肯收钱。",
  "阿陶留下一把{货}，放在门槛上就走了。", "月亮出来的时候，他才看见{镇}的灯火。", "客栈的伙计认得他，老远就打招呼。", "一碗热面下肚，脚上的泡也不那么疼了。",
];
const TITLES = ["早市", "赶路", "渡船", "下雨", "歇脚", "账本", "逢集", "夜宿", "岔路", "风大", "换货", "晴天"];

/** The Chapter with this number: 52 Blocks and about 4,000 characters. A fixed series of numbers chooses its sentences. */
function madeChapter(number: number): Chapter {
  let state = number * 7919;
  const pick = (from: readonly string[]) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return from[(state >>> 16) % from.length]!;
  };
  const [town, other] = [pick(TOWNS), pick(TOWNS)];
  const sentence = () => pick(SENTENCES).replace("{镇}", () => pick([town, town, other])).replace("{人}", () => pick(PEOPLE)).replace("{货}", () => pick(GOODS));
  return { title: `${town}的${pick(TITLES)}`, blocks: Array.from({ length: 52 }, () => sentence() + sentence() + sentence() + sentence()) };
}

type LongCase = Omit<ContinuationCase, "writer"> & { chapters: number; written: Record<string, Chapter>; request: string };

/** The position is the last Chapter. */
const longCase = ({ chapters: count, written, request, ...rest }: LongCase): ContinuationCase => ({ ...rest, writer: {
  project_title: "沿河卖货", project_instruction: null, memory: [], conversation: [], passage_index: "none", request,
  position: { kind: "current_chapter", chapter: count },
  volumes: Array.from({ length: Math.ceil(count / 100) }, (_, volume) => ({ title: `第${volume + 1}卷`,
    chapters: Array.from({ length: Math.min(100, count - volume * 100) }, (_, index) => {
      const number = volume * 100 + index + 1;
      return written[number] ?? madeChapter(number);
    }) })) } });

export const LONG_CASES: ContinuationCase[] = ([oldPromise, closedScene] as LongCase[]).map(longCase);
