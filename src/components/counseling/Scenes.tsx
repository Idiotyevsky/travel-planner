import { usePhotoKeys } from './usePhotoKeys';
import { useState } from 'react';
import { ArrowRight, Check, Compass, Images, RefreshCw, ArrowUpRight } from 'lucide-react';
import type { CounselSession, DestinationProposal } from '../../core/traveler-memory';
import {
  filterAndRankProposals,
  type FootprintsStore,
} from '../../core/travel-footprints';

const photos = [
  ['1476673160081-cf065607f449', '海边醒来', '拉开窗帘，就是海。'],
  ['1441974231531-c6227db76b6e', '林间散步', '沿着光照进来的方向走。'],
  ['1480796927426-f609979314bd', '街边小店', '在陌生的街角吃早饭。'],
  ['1470770841072-f978cf4d019e', '湖畔小屋', '坐在岸边看云慢慢散开。'],
  ['1499856871958-5b9627545d1a', '河岸漫步', '等城市一盏盏亮起来。'],
  ['1464822759023-fed622ff2c3b', '雪山远眺', '穿过松林，抬头看雪线。'],
  ['1442512595331-e89e73853f31', '手冲咖啡', '坐在吧台前，虚度一下午。'],
  ['1499678329028-101435549a4e', '海边小镇', '沿着山坡走到海边。'],
  ['1470071459604-3b5ec3a7fe05', '山间徒步', '去高处，迎着风。'],
  ['1476514525535-07fb3b4ae5f1', '湖上泛舟', '坐小船去湖的另一边。'],
  ['1488646953014-85cb44e25828', '随走随拍', '带上相机，不定路线。'],
  ['1473116763249-2faaef81ccda', '海边日落', '把傍晚留给潮水。'],
  ['1470770903676-69b98201ea1c', '木屋度假', '住在山脚，不赶时间。'],
  ['1447933601403-0c6688de566e', '寻找风味', '循着烘焙的香气逛街。'],
  ['1500375592092-40eb2168fd21', '听海放空', '什么也不做，只听海浪。'],
  ['1501785888041-af3ef285b470', '晴日游湖', '在碧色的湖面晒太阳。'],
];
export const photo = (i: number) => '/scenes/' + photos[i][0] + '.jpg';
export const sceneName = (i: number) => photos[i][1];
export function sceneFor(p: DestinationProposal) {
  const text = p.tagline + p.soulNote;
  return /海|沙滩|岛/.test(text)
    ? 11
    : /湖|泛舟/.test(text)
      ? 15
      : /咖啡/.test(text)
        ? 6
        : /林|森林/.test(text)
          ? 1
          : /山|徒步/.test(text)
            ? 8
            : 10;
}

export function Welcome({
  recent,
  resume,
  start,
}: {
  recent?: CounselSession;
  resume: () => void;
  start: (mode: 'chat' | 'gallery' | 'discover') => void;
}) {
  const [cover, setCover] = useState(0);
  const covers = [15, 0, 4, 7];
  const index = covers[cover];
  usePhotoKeys(true, cover, covers.length, setCover);
  return (
    <div className="cr-welcome">
      <section>
        <span className="cr-eyebrow">心旅室</span>
        <h1>
          最近，
          <br />
          想去哪里走走？
        </h1>
        <p>还没想好也没关系。</p>
        <button className="primary" onClick={() => start('chat')}>
          随便聊聊 <ArrowRight size={18} />
        </button>
        <div className="cr-row">
          <button onClick={() => start('gallery')}>
            <Images />
            看看风景
          </button>
          <button onClick={() => start('discover')}>
            <Compass />
            帮我找个地方
          </button>
        </div>
        {recent && (
          <button className="cr-recent" onClick={resume}>
            <small>继续上次对话</small>
            <span>
              {recent.title} <ArrowUpRight size={15} />
            </span>
          </button>
        )}
      </section>
      <figure>
        <div className="cr-photo-stack">
          {covers.map(id => <img key={id} src={photo(id)} alt={sceneName(id)} aria-hidden={id !== index} />)}
        </div>
        <figcaption aria-live="polite">
          <span>
            0{cover + 1}　/　04　　 {sceneName(index)}
          </span>
          <button title="用左右方向键切换封面" onClick={() => setCover((cover + 1) % covers.length)}>
            换一幅 <ArrowRight size={15} />
          </button>
        </figcaption>
      </figure>
    </div>
  );
}

export function Gallery({
  picks,
  page,
  setPage,
  setPicks,
  next,
  skip,
}: {
  page: number;
  setPage: (index: number) => void;
  picks: number[];
  setPicks: (ids: number[]) => void;
  next: () => void;
  skip: () => void;
}) {
  const count = Math.ceil(photos.length / 4);
  usePhotoKeys(true, page, count, setPage);
  return (
    <section className="cr-gallery">
      <h1>此刻，你向往哪种风景？</h1>
      <p>选一幅或几幅，拼出你想过的一天。</p>
      <div className="cr-grid">
        {photos.slice(page * 4, page * 4 + 4).map(([, title, caption], i) => {
          const id = page * 4 + i;
          const checked = picks.includes(id);
          return (
            <button
              key={id}
              aria-pressed={checked}
              onClick={() => setPicks(checked ? picks.filter((n) => n !== id) : [...picks, id])}
            >
              <div>
                <img src={photo(id)} alt="" />
                {checked && <Check size={30} />}
              </div>
              <strong>{title}</strong>
              <span>{caption}</span>
            </button>
          );
        })}
      </div>
      <div className="cr-row">
        <button title="用左右方向键切换风景" aria-live="polite" onClick={() => setPage((page + 1) % count)}>
          <RefreshCw />
          换一组 · {page + 1}/{count}
        </button>
        <button onClick={skip}>继续聊聊</button>
        <button disabled={!picks.length} className="primary" onClick={next}>
          看看推荐{picks.length ? ' · ' + picks.length : ''} <ArrowRight />
        </button>
      </div>
      {!!picks.length && (
        <div className="cr-row">
          {picks.map((n) => (
            <button key={n} onClick={() => setPicks(picks.filter((i) => i !== n))}>
              {sceneName(n)} ×
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// Local editorial picks for browsing without a configured model.
const destinations: Array<{
  city: string;
  region: string;
  tagline: string;
  soulNote: string;
  honestCaveat: string;
  transitHint: string;
  budgetHint: string;
  seasonFit: string;
  highlights: string[];
  daySketch: string;
  interest: string;
}> = [
  {
    city: '霞浦',
    region: '福建',
    tagline: '沿海岸等一场日落',
    soulNote: '潮声、滩涂与海风把时间拉得很长，适合什么也不赶、只看天色变暗的人。',
    honestCaveat: '海岸观景点较分散，无自驾建议提前包车，并留意当日潮汐时间。',
    transitHint: '动车直达霞浦站 · 适合 2–3 天',
    budgetHint: '人均约 ¥1,000–1,600 · 海鲜与民宿性价比高',
    seasonFit: '冬春多微风薄雾，晴日傍晚光线极柔',
    highlights: ['东壁村日落栈道', '北岐滩涂晨光', '三沙光影步道', '太康路海鲜排档'],
    daySketch: '睡到自然醒吃碗海鲜面，午后沿东壁海边公路慢走，傍晚找家临海咖啡馆等潮水退去。',
    interest: '自然风光',
  },
  {
    city: '松阳',
    region: '浙江',
    tagline: '茶山与夯土老村的慢日子',
    soulNote: '既有县城老街清晨的热乎烟火，也有躲进山雾古村里彻底安静下来的空间。',
    honestCaveat: '古村散落在山间，没有自驾需提前约车；县城晚上九点后很安静。',
    transitHint: '高铁至松阳站 · 适合 2–3 天',
    budgetHint: '人均约 ¥900–1,600 · 县城吃住很实在',
    seasonFit: '四季皆宜，清晨山间常有薄雾',
    highlights: ['松阳老街早市', '杨家堂金色夯土村', '先锋陈家铺书店', '大木山茶园骑行'],
    daySketch: '早上在南直街喝碗热豆浆配灰汁糕，午后上山在陈家铺书店窗边发呆，傍晚回城吃顿土灶菜。',
    interest: '自然风光',
  },
  {
    city: '泉州',
    region: '福建',
    tagline: '半城烟火，半城古早',
    soulNote: '人情浓但不催促，就算一个人钻进骑楼巷子从早吃到晚，也会觉得自在踏实。',
    honestCaveat: '西街主街节假日较拥挤，想清静建议往开元寺背后与老城东侧支巷走。',
    transitHint: '动车/直飞可达 · 适合 2–4 天',
    budgetHint: '人均约 ¥1,200–1,800 · 小吃极多且实惠',
    seasonFit: '冬日暖阳多在 15–22°C，午后散步最舒服',
    highlights: ['西街清晨面线糊', '开元寺东西塔晒太阳', '中山路骑楼老巷', '梧林古村落'],
    daySketch: '上午九点半慢悠悠吃碗面线糊配油条，去开元寺石阶晒太阳，傍晚沿骑楼随缘找家姜母鸭。',
    interest: '当地美食',
  },
  {
    city: '大理',
    region: '云南',
    tagline: '沿着洱海晒一整个下午的太阳',
    soulNote: '天高云低、风吹得散心里的紧绷感，哪怕半天窝在海边院子里发呆也毫无亏欠感。',
    honestCaveat: '环洱海一圈距离很长，挑喜洲或龙龛一小段慢慢走即可，切忌赶路打卡。',
    transitHint: '直飞大理或昆明转高铁 · 适合 3–5 天',
    budgetHint: '人均约 ¥1,800–3,000 · 丰俭由人',
    seasonFit: '冬春晴天极多、日照暖，早晚温差大需备外套',
    highlights: ['龙龛码头晨光', '喜洲麦田与老街', '沙溪古镇慢居', '洱海生态廊道散步'],
    daySketch: '清晨看一眼洱海日出再睡个回笼觉，午后去喜洲喝杯手冲看风吹麦浪，傍晚回村里吃菌子锅。',
    interest: '自然风光',
  },
  {
    city: '苏州',
    region: '江苏',
    tagline: '园林留白与水巷暮色',
    soulNote: '老城尺度精巧，走几步就是桥与小园，能在不远不近的距离里安静喘一口气。',
    honestCaveat: '拙政园、苏博周末需提前预约；避开观前主街，拐进艺圃、十全街旁巷更舒服。',
    transitHint: '高铁极密直达 · 适合 2–3 天',
    budgetHint: '人均约 ¥1,000–1,800 · 丰俭由人',
    seasonFit: '春秋最宜，冬日晴天园林人少更见清雅',
    highlights: ['艺圃延光阁临水喝茶', '苏博光影建筑', '十全街咖啡与老面馆', '网师园傍晚散步'],
    daySketch: '早上吃碗热腾腾的苏式焖肉面，躲进深巷里的艺圃临水喝茶发呆，傍晚沿着护城河慢慢走回住处。',
    interest: '城市漫步',
  },
  {
    city: '丽江',
    region: '云南',
    tagline: '清晨抬头看见雪山光影',
    soulNote: '束河或白沙一带比大研清静得多，坐在雪山脚下的院子里，很容易把琐事抛在脑后。',
    honestCaveat: '海拔约 2400 米注意放慢节奏；玉龙雪山云雾变化快，未必每天能见全貌。',
    transitHint: '直飞丽江三义机场 · 适合 3–4 天',
    budgetHint: '人均约 ¥1,800–2,800 · 淡季民宿划算',
    seasonFit: '冬春干燥晴朗，见到日照金山的概率更高',
    highlights: ['白沙古镇看雪山', '束河清静水巷', '忠义市场本地早市', '雪山脚下咖啡露台'],
    daySketch: '在白沙古镇抬头看一眼雪山晨光，上午逛逛忠义市场买点当季水果，午后在院子里晒太阳看书。',
    interest: '自然风光',
  },
  {
    city: '成都',
    region: '四川',
    tagline: '把整个下午留给茶馆与老街',
    soulNote: '这座城天生允许人慢下来，哪怕什么景点都不去，喝茶、掏耳朵、吃顿好饭也理直气壮。',
    honestCaveat: '热门网红馆子排队久，避开饭点或直接钻进玉林、望平街一带的社区小店更从容。',
    transitHint: '直飞/高铁便利 · 适合 3–4 天',
    budgetHint: '人均约 ¥1,500–2,400 · 吃喝体验极值',
    seasonFit: '春秋舒适，冬日略阴湿但火锅茶馆极治愈',
    highlights: ['人民公园竹椅喝茶', '玉林社区小店漫步', '望平街河畔傍晚', '菜市场地道小吃'],
    daySketch: '睡到十点下楼吃碗红油抄手，午后在老茶馆竹椅上发呆两小时，傍晚沿锦江走去吃顿热腾腾的蹄花。',
    interest: '当地美食',
  },
  {
    city: '景德镇',
    region: '江西',
    tagline: '在老窑厂与市集里慢慢挑一只杯子',
    soulNote: '节奏松弛，年轻人与手艺人混居的社区感很强，逛集市、喝咖啡、看窑火都很轻松。',
    honestCaveat: '周末陶溪川与乐天市集人较多，建议工作日逛工作室，周边三宝村适合租电瓶车。',
    transitHint: '高铁直达景德镇北站 · 适合 2–3 天',
    budgetHint: '人均约 ¥1,000–1,700 · 住行实惠，留点预算买瓷器',
    seasonFit: '春秋最宜，冬日偶有阴雨但室内逛窑厂很舒服',
    highlights: ['御窑博物馆夜游', '三宝村慢骑逛小店', '雕塑瓷厂集市', '抚州弄油条包麻糍'],
    daySketch: '上午去三宝村慢慢逛几家独立陶瓷工作室，午后在老茶室喝茶，傍晚去御窑博物馆看灯光映在红砖上。',
    interest: '艺术展馆',
  },
  {
    city: '扬州',
    region: '江苏',
    tagline: '早茶、园林与修脚泡澡的松弛感',
    soulNote: '一座把“舒服”写进日常的城市，上午皮包水、下午水包皮，根本不需要任何宏大计划。',
    honestCaveat: '瘦西湖节假日游人密集，早八点前入园或改去何园、个园与皮市街更从容。',
    transitHint: '高铁直达扬州东站 · 适合 2–3 天',
    budgetHint: '人均约 ¥900–1,600 · 吃住舒心且性价比高',
    seasonFit: '春秋微风最舒服，冬日暖阳下喝早茶泡温泉也很惬意',
    highlights: ['趣园/冶春早茶', '个园四季假山', '皮市街独立书店与咖啡', '古运河夜步'],
    daySketch: '清晨慢慢吃一顿烫干丝配蟹黄汤包，午后逛完小园林去老澡堂泡个澡，晚上沿皮市街散步消食。',
    interest: '当地美食',
  },
  {
    city: '宣城',
    region: '安徽',
    tagline: '被江南名城包围的一处安静留白',
    soulNote: '没有苏州杭州的喧闹，敬亭山、水墨查济与宣纸古镇藏在皖南低山间，适合彻底清净两天。',
    honestCaveat: '古村与山水点位分散在泾县一带，高铁到泾县站后建议包车或自驾。',
    transitHint: '高铁直达宣城/泾县站 · 适合 2–3 天',
    budgetHint: '人均约 ¥800–1,400 · 物价友好、民宿清静',
    seasonFit: '春秋山色青翠，初冬薄雾配粉墙黛瓦极有画意',
    highlights: ['查济古村清晨写生', '中国宣纸文化园', '敬亭山茶园慢步', '泾县徽菜老馆'],
    daySketch: '清早在查济溪边听水声喝茶，午后沿着老石桥逛完无人打扰的深巷，傍晚回院子看山影暗下来。',
    interest: '自然风光',
  },
  {
    city: '平潭',
    region: '福建',
    tagline: '石头厝、风车田与环岛海风',
    soulNote: '海面开阔、公路笔直，骑车沿着北部生态廊道吹一整下午的风，很容易把杂念吹空。',
    honestCaveat: '海风常年偏大，需备防风外套；岛上景点以自驾或租电瓶车环线最顺。',
    transitHint: '动车直达平潭站 · 适合 2–3 天',
    budgetHint: '人均约 ¥1,000–1,700 · 淡季海景房划算',
    seasonFit: '春末至秋初海色最蓝，冬日少人安静但海风较凉',
    highlights: ['北部湾生态廊道', '长江澳风车日落', '北港石头厝', '海鲜夜市小吃'],
    daySketch: '睡醒租辆小电驴沿环岛路慢慢开，在风车下的沙滩发会儿呆，傍晚回石头厝院子听浪。',
    interest: '自然风光',
  },
  {
    city: '腾冲',
    region: '云南',
    tagline: '火山温泉与古镇银杏的暖冬小城',
    soulNote: '比大理更偏安一隅，既有和顺古镇的书卷气，又能随时找一池天然温泉把疲惫泡散。',
    honestCaveat: '无直达高铁，需飞抵腾冲驼峰机场或保山转车，适合留足 3–4 天慢慢住。',
    transitHint: '直飞腾冲或保山转车约 2 小时 · 适合 3–4 天',
    budgetHint: '人均约 ¥1,800–2,800 · 温泉民宿选择丰富',
    seasonFit: '冬日昼暖夜凉极舒服，深秋银杏村金黄一片',
    highlights: ['和顺古镇早市与图书馆', '热海天然温泉', '北海湿地散步', '稀豆粉配饵丝'],
    daySketch: '清晨在和顺古镇喝碗热稀豆粉，去百年乡村图书馆看会儿书，傍晚泡进山谷里的天然温泉。',
    interest: '自然风光',
  },
  {
    city: '青岛',
    region: '山东',
    tagline: '红瓦坡道、老洋房与海边啤酒',
    soulNote: '老城起伏的石板路配上咸咸的海风，走累了拐进转角咖啡馆或啤酒屋，随时能歇脚。',
    honestCaveat: '暑期沿海人流大，春秋与初冬的栈桥、八大关与大学路反而最见清朗。',
    transitHint: '高铁/直飞直达 · 适合 2–4 天',
    budgetHint: '人均约 ¥1,300–2,200 · 丰俭由人',
    seasonFit: '五六月与九十月最舒服，晴日海色清透',
    highlights: ['八大关梧桐漫步', '信号山俯瞰红瓦老城', '琴屿路海边日落', '营口路海鲜啤酒屋'],
    daySketch: '上午顺着大学路老坡道慢逛，午后在琴屿路海边喝杯咖啡看礁石，傍晚打一袋鲜啤配辣炒蛤蜊。',
    interest: '城市漫步',
  },
];
export function localIdeas(
  picks: number[],
  offset = 0,
  footprints?: FootprintsStore,
  sessionRejected: string[] = [],
): DestinationProposal[] {
  const allIndices = destinations.map((_, idx) => idx);
  const pickMap = [0, 1, 2, 3, 4, 5, 6, 10, 9, 8, 7, 0, 11, 8, 10, 12];
  const preferred = [...new Set([...picks.map((n) => pickMap[n] ?? 0), ...allIndices])];
  const allProposals: DestinationProposal[] = preferred.map((idx) => {
    const item = destinations[idx];
    return {
      city: item.city,
      region: item.region,
      tagline: item.tagline,
      soulNote: item.soulNote,
      honestCaveat: item.honestCaveat,
      transitHint: item.transitHint,
      budgetHint: item.budgetHint,
      seasonFit: item.seasonFit,
      highlights: item.highlights,
      daySketch: item.daySketch,
      suggestedPace: 'relaxed',
      suggestedInterests: [item.interest],
    };
  });

  const pool = footprints
    ? filterAndRankProposals(allProposals, footprints, { sessionRejected })
    : allProposals;
  const source = pool.length > 0 ? pool : allProposals;
  const count = Math.min(3, source.length);
  return Array.from({ length: count }, (_, i) => source[(i + offset) % source.length]);
}
