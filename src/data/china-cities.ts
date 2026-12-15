import centers from './china-city-centers.json';
import chinaMap from './china-map.json';

export type GazetteerPlace = {
  name: string;
  province: string; // e.g. '江苏' | '北京' | '海外'
  country?: string; // populated for overseas places
  lng?: number;
  lat?: number;
  featured?: boolean; // label priority on the map
  aliases?: string[];
};

type RawCity = [name: string, lng: number, lat: number, featured?: 1 | 0, aliases?: string[]];

const RAW_PROVINCE_CITIES: Record<string, RawCity[]> = {
  北京: [
    ['北京', 116.41, 39.9, 1, ['帝都']],
    ['延庆', 115.97, 40.46, 0],
    ['密云', 116.84, 40.38, 0, ['古北水镇']],
    ['怀柔', 116.63, 40.32, 0, ['慕田峪']],
  ],
  天津: [
    ['天津', 117.2, 39.13, 1],
    ['蓟州', 117.41, 40.05, 0],
  ],
  上海: [
    ['上海', 121.47, 31.23, 1, ['魔都']],
    ['崇明', 121.4, 31.62, 0, ['崇明岛']],
    ['朱家角', 121.05, 31.11, 0],
  ],
  重庆: [
    ['重庆', 106.55, 29.56, 1, ['山城']],
    ['武隆', 107.76, 29.33, 1],
    ['大足', 105.72, 29.7, 0],
    ['奉节', 109.46, 31.02, 0, ['白帝城']],
    ['巫山', 109.88, 31.07, 0],
  ],
  江苏: [
    ['南京', 118.8, 32.06, 1],
    ['苏州', 120.59, 31.3, 1, ['姑苏', '周庄', '同里']],
    ['无锡', 120.31, 31.49, 1],
    ['扬州', 119.41, 32.39, 1],
    ['常州', 119.97, 31.81, 1],
    ['镇江', 119.42, 32.19, 1],
    ['徐州', 117.28, 34.2, 1],
    ['南通', 120.89, 31.98, 1],
    ['连云港', 119.22, 34.6, 1],
    ['淮安', 119.02, 33.61, 1],
    ['盐城', 120.16, 33.35, 1],
    ['泰州', 119.92, 32.46, 1],
    ['宿迁', 118.28, 33.96, 1],
    ['宜兴', 119.82, 31.34, 0],
    ['昆山', 120.98, 31.38, 0],
  ],
  浙江: [
    ['杭州', 120.15, 30.28, 1, ['临安', '千岛湖']],
    ['宁波', 121.55, 29.87, 1],
    ['绍兴', 120.58, 30.0, 1],
    ['嘉兴', 120.76, 30.75, 1, ['乌镇', '西塘']],
    ['湖州', 120.09, 30.89, 1, ['南浔', '安吉', '莫干山']],
    ['舟山', 122.21, 29.99, 1, ['普陀山', '东极岛', '嵊泗', '枸杞岛']],
    ['温州', 120.7, 28.0, 1, ['雁荡山', '楠溪江']],
    ['金华', 119.65, 29.08, 1, ['义乌', '横店']],
    ['台州', 121.42, 28.66, 1, ['临海', '天台山', '神仙居']],
    ['丽水', 119.92, 28.47, 1, ['缙云']],
    ['衢州', 118.86, 28.97, 1],
    ['松阳', 119.48, 28.45, 0],
    ['乌镇', 120.49, 30.74, 0],
    ['西塘', 120.89, 30.94, 0],
    ['莫干山', 119.86, 30.61, 0],
    ['安吉', 119.68, 30.64, 0],
    ['千岛湖', 119.04, 29.61, 0],
  ],
  福建: [
    ['厦门', 118.09, 24.48, 1, ['鼓浪屿']],
    ['泉州', 118.68, 24.87, 1, ['鲤城']],
    ['福州', 119.3, 26.07, 1],
    ['漳州', 117.65, 24.51, 1, ['土楼']],
    ['宁德', 119.55, 26.67, 1],
    ['南平', 118.18, 26.64, 1],
    ['莆田', 119.01, 25.45, 1, ['湄洲岛']],
    ['龙岩', 117.02, 25.08, 1],
    ['三明', 117.64, 26.26, 1],
    ['霞浦', 120.0, 26.89, 1],
    ['平潭', 119.79, 25.5, 1, ['平潭岛']],
    ['东山岛', 117.43, 23.7, 1, ['东山']],
    ['武夷山', 118.03, 27.76, 1],
  ],
  安徽: [
    ['合肥', 117.23, 31.82, 1],
    ['黄山', 118.34, 29.71, 1, ['徽州', '屯溪', '宏村', '西递', '呈坎']],
    ['芜湖', 118.43, 31.35, 1],
    ['宣城', 118.76, 30.94, 1, ['泾县', '查济']],
    ['安庆', 117.06, 30.54, 1],
    ['池州', 117.49, 30.66, 1, ['九华山']],
    ['马鞍山', 118.51, 31.67, 1],
    ['滁州', 118.32, 32.3, 1],
    ['六安', 116.52, 31.74, 1],
    ['蚌埠', 117.39, 32.92, 1],
    ['亳州', 115.78, 33.84, 1],
    ['宏村', 117.99, 30.0, 0],
  ],
  江西: [
    ['南昌', 115.86, 28.68, 1],
    ['景德镇', 117.18, 29.27, 1],
    ['九江', 116.0, 29.71, 1, ['庐山']],
    ['上饶', 117.94, 28.45, 1, ['三清山', '望仙谷']],
    ['赣州', 114.94, 25.83, 1],
    ['萍乡', 113.85, 27.62, 1, ['武功山']],
    ['吉安', 114.99, 27.11, 1, ['井冈山']],
    ['宜春', 114.42, 27.81, 1],
    ['抚州', 116.36, 27.95, 1],
    ['鹰潭', 117.07, 28.26, 1, ['龙虎山']],
    ['婺源', 117.86, 29.25, 1, ['篁岭']],
  ],
  山东: [
    ['青岛', 120.38, 36.07, 1],
    ['济南', 117.12, 36.65, 1],
    ['威海', 122.12, 37.51, 1, ['荣成']],
    ['烟台', 121.45, 37.46, 1, ['蓬莱', '长岛']],
    ['泰安', 117.09, 36.2, 1, ['泰山']],
    ['济宁', 116.59, 35.41, 1, ['曲阜']],
    ['淄博', 118.05, 36.81, 1],
    ['潍坊', 119.16, 36.71, 1, ['青州']],
    ['日照', 119.53, 35.42, 1],
    ['临沂', 118.36, 35.1, 1],
    ['枣庄', 117.32, 34.81, 1, ['台儿庄']],
    ['聊城', 115.99, 36.46, 1],
  ],
  广东: [
    ['广州', 113.26, 23.13, 1],
    ['深圳', 114.06, 22.54, 1],
    ['珠海', 113.58, 22.27, 1],
    ['佛山', 113.12, 23.02, 1, ['顺德']],
    ['潮州', 116.62, 23.66, 1],
    ['汕头', 116.68, 23.35, 1, ['南澳岛']],
    ['惠州', 114.42, 23.11, 1],
    ['江门', 113.08, 22.58, 1, ['开平']],
    ['湛江', 110.36, 21.27, 1],
    ['韶关', 113.6, 24.81, 1, ['丹霞山']],
    ['中山', 113.39, 22.52, 1],
    ['东莞', 113.75, 23.02, 1],
    ['肇庆', 112.47, 23.05, 1],
    ['梅州', 116.12, 24.29, 1],
    ['顺德', 113.29, 22.8, 0],
    ['南澳岛', 117.03, 23.42, 0],
  ],
  广西: [
    ['桂林', 110.29, 25.27, 1, ['龙脊梯田']],
    ['阳朔', 110.5, 24.78, 1],
    ['南宁', 108.37, 22.82, 1],
    ['北海', 109.12, 21.48, 1],
    ['涠洲岛', 109.12, 21.04, 1],
    ['柳州', 109.43, 24.33, 1],
    ['崇左', 107.36, 22.38, 1, ['德天瀑布']],
    ['防城港', 108.35, 21.69, 1],
    ['贺州', 111.57, 24.4, 1, ['黄姚古镇']],
    ['百色', 106.62, 23.9, 1],
    ['河池', 108.09, 24.69, 1, ['巴马']],
  ],
  海南: [
    ['三亚', 109.51, 18.25, 1],
    ['海口', 110.2, 20.04, 1],
    ['万宁', 110.39, 18.8, 1, ['日月湾', '神州半岛']],
    ['陵水', 110.04, 18.51, 1],
    ['文昌', 110.8, 19.54, 1],
    ['琼海', 110.47, 19.26, 1, ['博鳌']],
    ['儋州', 109.58, 19.52, 1],
    ['五指山', 109.52, 18.78, 1],
  ],
  四川: [
    ['成都', 104.07, 30.66, 1, ['都江堰', '青城山']],
    ['乐山', 103.77, 29.55, 1, ['峨眉山']],
    ['九寨沟', 104.24, 33.26, 1],
    ['阿坝', 102.22, 31.9, 1, ['四姑娘山', '毕棚沟', '若尔盖', '黄龙']],
    ['甘孜', 101.96, 30.05, 1, ['康定', '新都桥', '稻城', '亚丁', '色达', '理塘']],
    ['绵阳', 104.68, 31.47, 1],
    ['广元', 105.84, 32.44, 1, ['剑门关']],
    ['阆中', 105.97, 31.56, 1],
    ['宜宾', 104.64, 28.75, 1, ['蜀南竹海']],
    ['自贡', 104.78, 29.34, 1],
    ['西昌', 102.26, 27.89, 1, ['凉山', '泸沽湖']],
    ['攀枝花', 101.72, 26.58, 1],
    ['稻城', 100.3, 29.04, 0, ['稻城亚丁']],
    ['康定', 101.96, 30.05, 0],
    ['都江堰', 103.65, 31.0, 0],
  ],
  云南: [
    ['昆明', 102.83, 24.88, 1],
    ['大理', 100.27, 25.61, 1, ['洱海', '大理古城', '喜洲', '双廊']],
    ['丽江', 100.23, 26.86, 1, ['束河', '玉龙雪山']],
    ['香格里拉', 99.7, 27.83, 1, ['迪庆', '梅里雪山', '雨崩']],
    ['西双版纳', 100.8, 22.01, 1, ['景洪']],
    ['腾冲', 98.49, 25.02, 1],
    ['芒市', 98.58, 24.43, 1, ['德宏', '瑞丽']],
    ['建水', 102.83, 23.63, 1, ['红河', '元阳梯田']],
    ['弥勒', 103.42, 24.41, 1],
    ['普洱', 100.97, 22.79, 1],
    ['抚仙湖', 102.91, 24.51, 1, ['玉溪']],
    ['沙溪', 99.85, 26.32, 1, ['沙溪古镇']],
    ['保山', 99.16, 25.11, 0],
    ['曲靖', 103.8, 25.49, 0],
    ['怒江', 98.86, 25.85, 0, ['丙中洛']],
  ],
  贵州: [
    ['贵阳', 106.63, 26.65, 1],
    ['安顺', 105.95, 26.25, 1, ['黄果树']],
    ['黔东南', 107.98, 26.58, 1, ['凯里', '西江千户苗寨', '肇兴侗寨', '镇远']],
    ['黔南', 107.52, 26.25, 1, ['荔波', '小七孔']],
    ['遵义', 106.93, 27.73, 1, ['赤水']],
    ['铜仁', 109.19, 27.73, 1, ['梵净山']],
    ['兴义', 104.9, 25.09, 1, ['万峰林', '黔西南']],
    ['毕节', 105.29, 27.3, 1],
    ['六盘水', 104.83, 26.59, 1],
    ['镇远', 108.43, 27.05, 0],
    ['荔波', 107.89, 25.41, 0],
  ],
  湖北: [
    ['武汉', 114.31, 30.59, 1],
    ['宜昌', 111.29, 30.69, 1, ['三峡']],
    ['恩施', 109.49, 30.27, 1],
    ['神农架', 110.68, 31.74, 1],
    ['襄阳', 112.12, 32.01, 1],
    ['十堰', 110.8, 32.63, 1, ['武当山']],
    ['荆州', 112.24, 30.33, 1],
    ['咸宁', 114.32, 29.84, 1],
    ['黄冈', 114.87, 30.45, 1],
  ],
  湖南: [
    ['长沙', 112.94, 28.23, 1],
    ['张家界', 110.48, 29.12, 1],
    ['凤凰', 109.6, 27.95, 1, ['湘西', '芙蓉镇']],
    ['岳阳', 113.13, 29.36, 1],
    ['衡阳', 112.57, 26.89, 1, ['衡山']],
    ['郴州', 113.01, 25.77, 1, ['东江湖', '高椅岭']],
    ['株洲', 113.13, 27.83, 1],
    ['湘潭', 112.94, 27.83, 1],
    ['常德', 111.7, 29.03, 1],
    ['怀化', 110.0, 27.57, 1],
  ],
  河南: [
    ['洛阳', 112.45, 34.62, 1, ['龙门石窟']],
    ['开封', 114.31, 34.8, 1],
    ['郑州', 113.62, 34.75, 1, ['登封', '少林寺']],
    ['安阳', 114.39, 36.1, 1, ['林州', '太行大峡谷']],
    ['焦作', 113.24, 35.22, 1, ['云台山']],
    ['南阳', 112.53, 32.99, 1],
    ['新乡', 113.93, 35.3, 1, ['万仙山', '郭亮村']],
    ['信阳', 114.09, 32.15, 1],
    ['商丘', 115.66, 34.41, 1],
    ['许昌', 113.85, 34.04, 1],
  ],
  河北: [
    ['秦皇岛', 119.6, 39.94, 1, ['北戴河', '阿那亚', '山海关']],
    ['承德', 117.96, 40.95, 1, ['坝上', '金山岭']],
    ['石家庄', 114.51, 38.04, 1, ['正定']],
    ['保定', 115.46, 38.87, 1, ['白洋淀', '野三坡']],
    ['张家口', 114.89, 40.77, 1, ['崇礼', '草原天路']],
    ['唐山', 118.18, 39.63, 1],
    ['邯郸', 114.54, 36.63, 1],
    ['廊坊', 116.68, 39.54, 1],
    ['沧州', 116.84, 38.3, 1],
  ],
  山西: [
    ['大同', 113.3, 40.08, 1, ['云冈石窟', '浑源', '悬空寺']],
    ['太原', 112.55, 37.87, 1],
    ['平遥', 112.18, 37.19, 1, ['晋中']],
    ['忻州', 112.73, 38.42, 1, ['五台山', '雁门关']],
    ['运城', 111.01, 35.03, 1],
    ['临汾', 111.52, 36.09, 1, ['壶口瀑布', '隰县']],
    ['长治', 113.12, 36.2, 1],
    ['晋城', 112.85, 35.49, 1],
    ['朔州', 112.43, 39.33, 1, ['应县木塔']],
    ['五台山', 113.59, 39.01, 0],
  ],
  陕西: [
    ['西安', 108.94, 34.34, 1, ['长安', '临潼']],
    ['延安', 109.49, 36.59, 1],
    ['华山', 110.09, 34.49, 1, ['渭南']],
    ['汉中', 107.02, 33.07, 1],
    ['宝鸡', 107.24, 34.36, 1, ['太白山']],
    ['咸阳', 108.71, 34.33, 1],
    ['榆林', 109.73, 38.29, 1, ['靖边波浪谷']],
    ['安康', 109.03, 32.68, 1],
    ['商洛', 109.94, 33.87, 1],
  ],
  甘肃: [
    ['敦煌', 94.66, 40.14, 1, ['酒泉', '莫高窟']],
    ['兰州', 103.83, 36.06, 1],
    ['张掖', 100.45, 38.93, 1, ['七彩丹霞']],
    ['嘉峪关', 98.29, 39.77, 1],
    ['甘南', 102.91, 34.98, 1, ['扎尕那', '夏河', '拉卜楞寺', '郎木寺']],
    ['天水', 105.72, 34.58, 1, ['麦积山']],
    ['武威', 102.64, 37.93, 1],
    ['陇南', 104.92, 33.4, 1],
    ['平凉', 106.66, 35.54, 1],
  ],
  青海: [
    ['西宁', 101.78, 36.62, 1],
    ['青海湖', 100.19, 36.89, 1, ['海北', '海南州']],
    ['海西', 97.37, 37.38, 1, ['茶卡盐湖', '察尔汗', '大柴旦', '茫崖', '格尔木']],
    ['海东', 102.1, 36.5, 1],
    ['玉树', 97.01, 33.0, 1],
    ['果洛', 100.24, 34.47, 1],
    ['祁连', 100.25, 38.18, 1],
  ],
  宁夏: [
    ['银川', 106.23, 38.49, 1],
    ['中卫', 105.2, 37.5, 1, ['沙坡头', '腾格里']],
    ['固原', 106.24, 36.02, 1],
    ['吴忠', 106.2, 37.99, 1],
    ['石嘴山', 106.38, 39.02, 1],
  ],
  新疆: [
    ['乌鲁木齐', 87.62, 43.83, 1],
    ['伊犁', 81.32, 43.92, 1, ['伊宁', '那拉提', '喀拉峻', '夏塔', '琼库什台']],
    ['阿勒泰', 88.14, 47.84, 1, ['喀纳斯', '禾木', '布尔津']],
    ['喀什', 75.99, 39.47, 1, ['塔什库尔干', '帕米尔']],
    ['吐鲁番', 89.19, 42.95, 1],
    ['赛里木湖', 81.19, 44.6, 1, ['博乐', '博尔塔拉']],
    ['库车', 82.96, 41.72, 1, ['阿克苏']],
    ['库尔勒', 86.17, 41.73, 1, ['巴音郭楞', '巴音布鲁克']],
    ['克拉玛依', 84.89, 45.58, 1, ['独山子']],
    ['哈密', 93.51, 42.82, 1],
    ['和田', 79.92, 37.11, 1],
    ['喀纳斯', 87.01, 48.71, 0, ['禾木']],
  ],
  西藏: [
    ['拉萨', 91.17, 29.65, 1],
    ['林芝', 94.36, 29.65, 1, ['南迦巴瓦', '巴松措', '墨脱']],
    ['日喀则', 88.88, 29.27, 1, ['珠峰']],
    ['山南', 91.77, 29.24, 1, ['羊卓雍措']],
    ['那曲', 92.05, 31.48, 1, ['纳木错']],
    ['阿里', 80.11, 32.5, 1, ['冈仁波齐']],
    ['昌都', 97.17, 31.14, 1],
  ],
  内蒙古: [
    ['呼伦贝尔', 119.77, 49.21, 1, ['海拉尔', '满洲里', '额尔古纳', '室韦']],
    ['呼和浩特', 111.75, 40.84, 1],
    ['阿尔山', 119.94, 47.18, 1, ['兴安盟']],
    ['赤峰', 118.89, 42.26, 1, ['乌兰布统']],
    ['鄂尔多斯', 109.78, 39.61, 1, ['响沙湾']],
    ['包头', 109.84, 40.66, 1],
    ['乌兰察布', 113.13, 40.99, 1, ['辉腾锡勒', '乌兰哈达']],
    ['阿拉善', 105.73, 38.85, 1, ['额济纳旗', '巴丹吉林']],
    ['锡林郭勒', 116.05, 43.93, 1],
    ['通辽', 122.24, 43.65, 1],
  ],
  辽宁: [
    ['大连', 121.61, 38.91, 1],
    ['沈阳', 123.43, 41.8, 1],
    ['丹东', 124.35, 40.0, 1],
    ['本溪', 123.77, 41.29, 1],
    ['锦州', 121.13, 41.11, 1],
    ['鞍山', 122.99, 41.11, 1],
    ['盘锦', 122.07, 41.12, 1, ['红海滩']],
    ['营口', 122.24, 40.67, 1],
    ['葫芦岛', 120.84, 40.71, 1],
  ],
  吉林: [
    ['长春', 125.32, 43.82, 1],
    ['延吉', 129.51, 42.89, 1, ['延边', '珲春']],
    ['长白山', 128.05, 42.01, 1, ['二道白河', '白山']],
    ['吉林市', 126.55, 43.84, 1, ['雾凇岛']],
    ['通化', 125.94, 41.73, 1, ['集安']],
    ['松原', 124.82, 45.14, 1, ['查干湖']],
  ],
  黑龙江: [
    ['哈尔滨', 126.53, 45.8, 1, ['雪乡']],
    ['漠河', 122.54, 52.97, 1, ['大兴安岭', '北极村']],
    ['牡丹江', 129.63, 44.55, 1, ['镜泊湖', '亚布力']],
    ['伊春', 128.9, 47.73, 1],
    ['齐齐哈尔', 123.92, 47.35, 1],
    ['黑河', 127.53, 50.25, 1, ['五大连池']],
    ['佳木斯', 130.32, 46.8, 1, ['抚远']],
    ['大庆', 125.1, 46.59, 1],
  ],
  台湾: [
    ['台北', 121.56, 25.03, 1, ['九份', '淡水', '北投']],
    ['高雄', 120.31, 22.63, 1],
    ['台中', 120.68, 24.15, 1, ['日月潭', '清境']],
    ['台南', 120.23, 22.99, 1],
    ['花莲', 121.6, 23.98, 1, ['太鲁阁']],
    ['垦丁', 120.8, 21.95, 1, ['屏东', '恒春']],
    ['台东', 121.15, 22.76, 1],
    ['嘉义', 120.45, 23.48, 1, ['阿里山']],
    ['宜兰', 121.75, 24.76, 1],
  ],
  香港: [
    ['香港', 114.17, 22.32, 1],
  ],
  澳门: [
    ['澳门', 113.54, 22.2, 1],
  ],
};

export const OVERSEAS_PLACES: GazetteerPlace[] = [
  { name: '东京', province: '海外', country: '日本', featured: true },
  { name: '京都', province: '海外', country: '日本', featured: true },
  { name: '大阪', province: '海外', country: '日本', featured: true },
  { name: '札幌', province: '海外', country: '日本', aliases: ['北海道', '小樽', '富良野'] },
  { name: '冲绳', province: '海外', country: '日本', aliases: ['那霸'] },
  { name: '奈良', province: '海外', country: '日本' },
  { name: '福冈', province: '海外', country: '日本', aliases: ['九州'] },
  { name: '首尔', province: '海外', country: '韩国', featured: true },
  { name: '济州岛', province: '海外', country: '韩国', featured: true, aliases: ['济州'] },
  { name: '釜山', province: '海外', country: '韩国' },
  { name: '曼谷', province: '海外', country: '泰国', featured: true },
  { name: '清迈', province: '海外', country: '泰国', featured: true },
  { name: '普吉岛', province: '海外', country: '泰国', aliases: ['普吉'] },
  { name: '苏梅岛', province: '海外', country: '泰国' },
  { name: '新加坡', province: '海外', country: '新加坡', featured: true },
  { name: '吉隆坡', province: '海外', country: '马来西亚', featured: true },
  { name: '槟城', province: '海外', country: '马来西亚' },
  { name: '仙本那', province: '海外', country: '马来西亚', aliases: ['沙巴', '亚庇'] },
  { name: '巴厘岛', province: '海外', country: '印度尼西亚', featured: true },
  { name: '芽庄', province: '海外', country: '越南' },
  { name: '岘港', province: '海外', country: '越南', aliases: ['会安'] },
  { name: '河内', province: '海外', country: '越南' },
  { name: '富国岛', province: '海外', country: '越南' },
  { name: '巴黎', province: '海外', country: '法国', featured: true },
  { name: '尼斯', province: '海外', country: '法国', aliases: ['普罗旺斯'] },
  { name: '伦敦', province: '海外', country: '英国', featured: true },
  { name: '爱丁堡', province: '海外', country: '英国' },
  { name: '罗马', province: '海外', country: '意大利', featured: true },
  { name: '佛罗伦萨', province: '海外', country: '意大利', aliases: ['托斯卡纳'] },
  { name: '威尼斯', province: '海外', country: '意大利' },
  { name: '米兰', province: '海外', country: '意大利' },
  { name: '巴塞罗那', province: '海外', country: '西班牙', featured: true },
  { name: '马德里', province: '海外', country: '西班牙' },
  { name: '塞维利亚', province: '海外', country: '西班牙' },
  { name: '苏黎世', province: '海外', country: '瑞士' },
  { name: '因特拉肯', province: '海外', country: '瑞士', aliases: ['少女峰', '卢塞恩'] },
  { name: '布拉格', province: '海外', country: '捷克' },
  { name: '维也纳', province: '海外', country: '奥地利' },
  { name: '布达佩斯', province: '海外', country: '匈牙利' },
  { name: '雅典', province: '海外', country: '希腊' },
  { name: '圣托里尼', province: '海外', country: '希腊', featured: true },
  { name: '伊斯坦布尔', province: '海外', country: '土耳其', featured: true },
  { name: '卡帕多奇亚', province: '海外', country: '土耳其' },
  { name: '雷克雅未克', province: '海外', country: '冰岛', aliases: ['冰岛'] },
  { name: '开罗', province: '海外', country: '埃及' },
  { name: '迪拜', province: '海外', country: '阿联酋' },
  { name: '悉尼', province: '海外', country: '澳大利亚', featured: true },
  { name: '墨尔本', province: '海外', country: '澳大利亚' },
  { name: '皇后镇', province: '海外', country: '新西兰', featured: true },
  { name: '奥克兰', province: '海外', country: '新西兰' },
  { name: '纽约', province: '海外', country: '美国', featured: true },
  { name: '旧金山', province: '海外', country: '美国' },
  { name: '洛杉矶', province: '海外', country: '美国' },
  { name: '温哥华', province: '海外', country: '加拿大' },
  { name: '班夫', province: '海外', country: '加拿大' },
  { name: '马尔代夫', province: '海外', country: '马尔代夫' },
];

// AreaCity, four-digit prefecture codes only. See public/area-city-license.txt.
// Keep travel aliases and smaller places resolvable for existing records, but
// never use the sightseeing catalogue to populate the province picker.
const officialNames = new Map<string, GazetteerPlace>();
const legacyPlaces: GazetteerPlace[] = [];
export const CHINA_PROVINCE_CITIES: Record<string, GazetteerPlace[]> = {};
for (const [province, list] of Object.entries(RAW_PROVINCE_CITIES)) {
  const cities: GazetteerPlace[] = [];
  CHINA_PROVINCE_CITIES[province] = cities;
  for (const [name, lng, lat, , aliases] of list) {
    const place = { name, province, lng, lat, aliases };
    if (province === name) cities.push(place);
    else legacyPlaces.push(place);
  }
}
for (const [province, name, lng, lat, fullName] of centers as [string, string, number, number, string][]) {
  const old = legacyPlaces.find(p => p.name === name && p.province === province);
  const city = { province, name, lng, lat, aliases: old?.aliases };
  CHINA_PROVINCE_CITIES[province].push(city);
  officialNames.set(fullName, city);
}

export const ALL_GAZETTEER_PLACES: GazetteerPlace[] = [
  ...Object.values(CHINA_PROVINCE_CITIES).flat(),
  ...OVERSEAS_PLACES,
];

export const PROVINCE_ORDER = Object.keys(RAW_PROVINCE_CITIES);

const DEG = Math.PI / 180;
const PROJ = chinaMap.projection;
const LON0 = PROJ.lon0 * DEG;
const LAT1 = PROJ.lat1 * DEG;
const LAT2 = PROJ.lat2 * DEG;
const PROJ_N = 0.5 * (Math.sin(LAT1) + Math.sin(LAT2));
const PROJ_C = Math.cos(LAT1) ** 2 + 2 * PROJ_N * Math.sin(LAT1);
const PROJ_RHO0 = Math.sqrt(PROJ_C - 2 * PROJ_N * Math.sin(PROJ.originLat * DEG)) / PROJ_N;

/** Exact Albers Equal-Area Conic projection matching src/data/china-map.json */
export function projectChinaCoord(lng: number, lat: number): [number, number] {
  const theta = PROJ_N * (lng * DEG - LON0);
  const rho = Math.sqrt(Math.max(1e-9, PROJ_C - 2 * PROJ_N * Math.sin(lat * DEG))) / PROJ_N;
  const rx = rho * Math.sin(theta);
  const ry = -(PROJ_RHO0 - rho * Math.cos(theta));
  return [rx * PROJ.scale + PROJ.tx, ry * PROJ.scale + PROJ.ty];
}

const NORMALIZED_INDEX = new Map<string, GazetteerPlace>();
const ALIAS_INDEX = new Map<string, GazetteerPlace>();

function normPlaceKey(value: string): string {
  return value
    .trim()
    .replace(/^(中国|中华人民共和国)/, '')
    .replace(/(?:特别行政区|自治区|自治州|地区|盟|市|省|县|区)$/u, '')
    .trim()
    .toLowerCase();
}

for (const place of [...legacyPlaces, ...ALL_GAZETTEER_PLACES]) {
  NORMALIZED_INDEX.set(place.name.toLowerCase(), place);
  const n = normPlaceKey(place.name);
  if (n && n !== "海南" && !NORMALIZED_INDEX.has(n)) NORMALIZED_INDEX.set(n, place);
  for (const alias of place.aliases || []) {
    ALIAS_INDEX.set(alias.toLowerCase(), place);
    const na = normPlaceKey(alias);
    if (na && !ALIAS_INDEX.has(na)) ALIAS_INDEX.set(na, place);
  }
}

/** Resolve any raw city, town, or province-prefixed name (e.g. "云南大理", "杭州市", "沙溪古镇", "京都") */
export function lookupGazetteerPlace(raw: string): { place?: GazetteerPlace; spotHint?: string } {
  const cleaned = raw.trim().replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!cleaned) return {};
  const lower = cleaned.toLowerCase();

  // 1. Direct canonical match
  const direct = officialNames.get(cleaned) || NORMALIZED_INDEX.get(lower) || NORMALIZED_INDEX.get(normPlaceKey(cleaned));
  if (direct) return { place: direct };

  // 2. Direct alias match (preserve specific town/spot hint if different from canonical city)
  const aliasHit = ALIAS_INDEX.get(lower) || ALIAS_INDEX.get(normPlaceKey(cleaned));
  if (aliasHit) {
    return {
      place: aliasHit,
      spotHint: aliasHit.name !== cleaned && cleaned.length <= 12 ? cleaned : undefined,
    };
  }

  // 3. Strip leading province prefix (e.g. "云南大理", "浙江杭州", "福建泉州", "日本京都")
  for (const prov of PROVINCE_ORDER) {
    if (cleaned.startsWith(prov) && cleaned.length > prov.length + 1) {
      const rest = cleaned.slice(prov.length).replace(/^(?:维吾尔|壮族|回族)?自治区/, '').replace(/^[省市区·\s-]+/, '');
      const hit = lookupGazetteerPlace(rest);
      if (hit.place && hit.place.province === prov) return hit;
    }
  }
  const overseasCountries = ['日本', '韩国', '泰国', '马来西亚', '新加坡', '越南', '印尼', '印度尼西亚', '法国', '英国', '意大利', '西班牙', '瑞士', '希腊', '土耳其', '澳大利亚', '新西兰', '美国', '加拿大', '冰岛'];
  for (const country of overseasCountries) {
    if (cleaned.startsWith(country) && cleaned.length > country.length + 1) {
      const rest = cleaned.slice(country.length).replace(/^[·\s-]+/, '');
      const hit = lookupGazetteerPlace(rest);
      if (hit.place) return hit;
      return {
        place: { name: rest, province: '海外', country },
      };
    }
  }

  // 4. Suffix strip for "古镇/古城/岛/山" if needed
  const stripped = cleaned.replace(/(?:古镇|古城|风景区|景区)$/u, '').trim();
  if (stripped.length >= 2 && stripped !== cleaned) {
    const sub = NORMALIZED_INDEX.get(stripped.toLowerCase()) || ALIAS_INDEX.get(stripped.toLowerCase());
    if (sub) return { place: sub, spotHint: cleaned };
  }

  return {};
}

export function searchPlaces(raw: string, province?: string) {
  const q = raw.trim().toLowerCase();
  const list = province ? CHINA_PROVINCE_CITIES[province] ?? [] : ALL_GAZETTEER_PLACES;
  if (!q) return list;
  const exact = lookupGazetteerPlace(q).place;
  const matches = list.filter(p => p !== exact && (
    p.name.toLowerCase().includes(q) || (!province && p.province.includes(q)) ||
    p.country?.includes(q) || p.aliases?.some(a => a.toLowerCase().includes(q) && !NORMALIZED_INDEX.has(a.toLowerCase()))
  ));
  if (exact && list.includes(exact)) matches.unshift(exact);
  return matches;
}
