({phase, city, name, expectedPath, expectedReviews, discover}) => {
  const status = status => ({status});
  if (!document.body || document.readyState === 'loading' || location.href === 'about:blank') return status('loading');
  const header = document.body.innerText.slice(0,1800);
  if (/暂时无法访问|暂无法访问|访问.{0,4}频繁|操作.{0,4}频繁|请求.{0,4}频繁|访问受限|异常访问|403 Forbidden|429 Too Many Requests/i.test(header+' '+document.title)) return status('restricted');
  if (location.protocol !== 'https:' || !['www.dianping.com','dianping.com','m.dianping.com'].includes(location.hostname)
      || /login|passport|verify|captcha|account|risk|\/sec\//i.test(location.pathname)) return status('takeover');
  const visible = node => node && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const text = node => (node?.innerText || '').trim();
  const first = selector => text(all(selector)[0]);
  if (all('input[type=password],iframe[src*="captcha"],iframe[src*="passport"],.login-modal').length) return status('takeover');
  if (/请完成验证|安全验证|拖动滑块|访问验证|请先登录|登录后查看|请登录后|验证中心|异常访问|访问受限|403 Forbidden/i.test(header+' '+document.title)) return status('takeover');
  if (phase === 'check') {
    const navRoot = all('#top-nav, .top-nav, header, .header, .site-nav, nav')[0] || document.body;
    const navText = text(navRoot).slice(0, 600);
    const navLinks = typeof navRoot?.querySelectorAll === 'function'
      ? [...navRoot.querySelectorAll('a, button')].filter(visible)
      : all('a, button');
    const slotMatch = /关于我们\s+([^\n]{1,40}?)\s+去APP查看/.exec(header);
    const slotText = slotMatch ? slotMatch[1].trim() : '';
    const slotIsLogin = Boolean(slotText) && /登录|注册|请登录/.test(slotText);
    const slotIsUser = Boolean(slotText) && all('#myInput').length > 0 && !slotIsLogin
      && !/^(?:商务合作|帮助中心|商户服务|网站导航|下载|客服|写点评|消息|我的)$/.test(slotText);
    const hasLoginBtn =
      slotIsLogin ||
      /你好，请登录|请登录\s*[/|]\s*注册|(?<![\p{L}\p{N}])登录\s*[/|]\s*注册/u.test(navText) ||
      navLinks.some(el =>
        /^(?:你好，请)?登录(?:[ /|]+注册)?$/.test(text(el)) ||
        /passport\.meituan\.com|\/login\b/i.test(typeof el.getAttribute === 'function' ? el.getAttribute('href') || '' : '')
      );
    const hasLogout =
      /退出登录|退出帐号|退出账号|消息\s*个人中心/.test(header) ||
      all('a[href*="logout"]').length > 0;
    const hasUserNode = all('.user-info .user-name, .userinfo .username, #top-nav .username, .top-nav .user-name, a[href*="/member/"]').some(el => {
      if (typeof el.closest !== 'function' || !el.closest('header,nav,#top-nav,.top-nav,.header,.user-info,.userinfo,.site-nav')) return false;
      const t = text(el);
      return Boolean(t) && !/^(?:登录|注册|请登录|个人中心|我的点评|消息)$/.test(t);
    });
    const cookieStr = typeof document.cookie === 'string' ? document.cookie : '';
    const hasAuthCookie = /(?:^|;\s*)(?:dper|ua_token)=[^;]{10,}/.test(cookieStr);
    if (hasLoginBtn) return status('signed_out');
    if (hasLogout || hasUserNode || slotIsUser || hasAuthCookie) return status('signed_in');
    return status('unknown');
  }
  if (!/^\/(?:$|shop\/|search\/|[a-z0-9_-]+\/?$|citylist)/i.test(location.pathname) || /^\/(?:member|user|my|order|payment|account|settings|profile)/i.test(location.pathname)) return status('manual');
  const norm = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const target = norm(name);
  if (!target) return status('manual');
  const local = norm(city.replace(/市$/,''));
  const cityNav = all('a').find(el=>text(el).includes('更换'));
  const correctCity = !!local && (norm(text(cityNav).split(/[\[【更]/)[0])===local ||
    document.title.startsWith(city.replace(/市$/,'')) && /大众点评/.test(document.title));
  const [brand,branch=''] = name.normalize('NFKC').split(/[()]/);
  const district = branch.replace(city.replace(/市$/,''),'').replace(/店$/,'').split('·').at(-1).split(/[a-z0-9]/i)[0].trim();
  if (['search','discover'].includes(phase) && !correctCity) {
    if (!local) return status('city');
    if (location.pathname==='/citylist') {
      const targetCity=all('a').find(a=>norm(text(a))===local && a.origin==='https://www.dianping.com' && /^\/[a-z0-9]+$/i.test(a.pathname));
      if (!targetCity) return status('city');
      location.assign(targetCity.href);
      return status('switching');
    }
    const cities = new Map(Object.entries({
      北京:'beijing',上海:'shanghai',广州:'guangzhou',深圳:'shenzhen',杭州:'hangzhou',南京:'nanjing',苏州:'suzhou',
      成都:'chengdu',重庆:'chongqing',武汉:'wuhan',西安:'xian',天津:'tianjin',青岛:'qingdao',厦门:'xiamen',泉州:'quanzhou',
      福州:'fuzhou',长沙:'changsha',大理:'dali',丽江:'lijiang',昆明:'kunming',桂林:'guilin',南宁:'nanning',贵阳:'guiyang',
      宁波:'ningbo',绍兴:'shaoxing',扬州:'yangzhou',无锡:'wuxi',常州:'changzhou',嘉兴:'jiaxing',湖州:'huzhou',舟山:'zhoushan',
      温州:'wenzhou',台州:'taizhou',丽水:'lishui',合肥:'hefei',黄山:'huangshan',宣城:'xuancheng',南昌:'nanchang',景德镇:'jingdezhen',
      济南:'jinan',威海:'weihai',烟台:'yantai',郑州:'zhengzhou',洛阳:'luoyang',太原:'taiyuan',沈阳:'shenyang',大连:'dalian',
      哈尔滨:'harbin',长春:'changchun',珠海:'zhuhai',佛山:'foshan',顺德:'foshan',潮州:'chaozhou',汕头:'shantou',海口:'haikou',
      三亚:'sanya',兰州:'lanzhou',西宁:'xining',银川:'yinchuan',拉萨:'lasa',乌鲁木齐:'urumqi',呼和浩特:'huhehaote',张家界:'zhangjiajie',
    }));
    location.assign('https://www.dianping.com/'+(cities.get(local)||'citylist'));
    return status('switching');
  }
  if (phase==='switching' && !correctCity) {
    if(location.pathname==='/citylist') {
      const targetCity=all('a').find(a=>norm(text(a))===local && a.origin==='https://www.dianping.com' && /^\/[a-z0-9]+$/i.test(a.pathname));
      if (targetCity) { location.assign(targetCity.href); return status('citySelected'); }
    }
    return status('loading');
  }
  if (phase==='citySelected' && !correctCity) return status('loading');
  if (['search','discover','switching','citySelected'].includes(phase)) {
    const input = all('input#myInput,input#J-search-input,input#keyword,input.s-input,input[placeholder*="商户"],input[placeholder*="商家"],input[placeholder*="搜索"]')
      .find(el=>['text','search'].includes(el.type));
    const button = all('#searchBtn,#J-search-btn,.search-btn,button[type=submit],input[type=submit],.search-button,.search-bar a,.search-box a,a.btn-search').find(el=>
      (el.id==='searchBtn' || el.id==='J-search-btn' || /^(搜索|搜 索|搜商户|搜店)$/.test(text(el)||el.value||el.title)) && !el.disabled) || all('a,button').find(el=>text(el)==='搜索');
    if (!input || !button) return status('manual');
    input.focus();
    const isDiscover = Boolean(discover) || phase === 'discover';
    const queryText = isDiscover ? name.trim() : [brand.trim(),district.replace(/银泰$/,'') || district].filter(Boolean).join(' ');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, queryText);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    button.click();
    return status(isDiscover ? 'discoverSubmitted' : 'submitted');
  }
  if (phase === 'discoverResults') {
    if (!/^\/search\//.test(location.pathname)) return status('loading');
    if (!correctCity) return status('city');
    const items = [];
    const seen = new Set();
    for (const a of all('a[href*="/shop/"]')) {
      if (items.length >= 8) break;
      const url = new URL(a.href);
      if (url.origin!=='https://www.dianping.com' || !/^\/shop\/[a-z0-9]+\/?$/i.test(url.pathname)) continue;
      if (seen.has(url.pathname)) continue;
      const label = (text(a)||a.title||'').split('\n')[0].trim();
      if (!label || label.length < 2 || label.length > 80) continue;
      const row = text(a.closest('li'));
      if (!row || /暂停营业|歇业|已关闭|尚未开业/.test(row)) continue;
      seen.add(url.pathname);
      const price = Number(/人均\s*[¥￥]\s*(\d{1,5})(?![\d.])/.exec(row)?.[1]) || null;
      const reviews = Number(/(\d{1,8})\s*条评价/.exec(row)?.[1]) || null;
      const ratingMatch = /([1-5]\.\d{1,2})\s*分/.exec(row) || /(?:^|\s)([3-5]\.\d)(?=\s|$)/.exec(row);
      const rating = ratingMatch ? Number(ratingMatch[1]) : null;
      const recMatch = /推荐菜[：:\s]*([^\n]{2,80})/.exec(row);
      const dishes = recMatch ? recMatch[1].split(/[\s、,，/]+/).filter(s=>/^[\p{L}·]{2,16}$/u.test(s)).slice(0,4) : [];
      items.push({ label, shopPath: url.pathname, price, reviews, rating, dishes });
    }
    if (!items.length) return status('loading');
    return { status: 'discovered', items };
  }
  if (!/^\/shop\/[a-z0-9]+\/?$/i.test(location.pathname)) {
    if (phase==='detail' || !/^\/search\//.test(location.pathname)) return status('manual');
    if (!correctCity) return status('city');
    const links = new Map();
    const possible = new Map();
    for (const a of all('a[href*="/shop/"]')) {
      const url = new URL(a.href);
      if (url.origin!=='https://www.dianping.com' || !/^\/shop\/[a-z0-9]+\/?$/i.test(url.pathname)) continue;
      const label=(text(a)||a.title||'').split('\n')[0];
      const stripGeneric = s => norm(s).replace(/(?:精品面馆|面馆|餐厅|饭店|酒家|酒楼|菜馆|私房菜|老字号|总店|旗舰店)$/u, '');
      const labelBrand = label.split(/[（(]/)[0];
      const brandExact = norm(labelBrand) === norm(brand);
      const brandCore = stripGeneric(labelBrand).length >= 2 && stripGeneric(labelBrand) === stripGeneric(brand);
      if (!label || label.length>100 || (!brandExact && !brandCore)) continue;
      const row=text(a.closest('li'));
      if (/暂停营业|歇业|已关闭|尚未开业/.test(row)) continue;
      const price=Number(/人均\s*[¥￥]\s*(\d{1,5})(?![\d.])/.exec(row)?.[1])||null;
      const reviews=Number(/(\d{1,8})\s*条评价/.exec(row)?.[1])||null;
      // Amap can omit the mall operator ("湖滨in77" vs "湖滨银泰in77").
      // Only reconcile the same numbered mall and zone with a unique brand hit.
      const mall = value=>norm(value.normalize('NFKC').split(/[()]/)[1]?.split('·').at(-1)||'')
        .replace(new RegExp('^'+local),'').replace('银泰in','in').replace(/店$/,'');
      const landmark=mall(name);
      const exact=norm(label)===target || (/^[\p{Script=Han}]{2,}in\d{2,}(?:[a-z]\d*区?)?$/u.test(landmark) && mall(label)===landmark);
      const clue=norm(district);
      if (!exact && (clue.length<2 || !norm(label).includes(clue))) continue;
      (exact?links:possible).set(url.origin+url.pathname,{status:exact?'listed':'candidate',label,price,reviews});
    }
    if (links.size===1) {
      const [url,summary]=[...links][0];
      location.assign(url);
      return {...summary,status:'navigating',expectedPath:new URL(url).pathname};
    }
    if(!links.size && possible.size===1) return [...possible.values()][0];
    return status('manual');
  }
  // Only the visible deals section. A single item or a voucher is not a meal for the party.
  const readDeals = body => {
    const start=/(?:^|\s)团购(?:套餐)?(?=\s|[（(]|$)/m.exec(body);
    if (!start) return [];
    const section=body.slice(start.index+start[0].length,start.index+2100)
      .split(/(?:推荐菜|网友推荐|菜单[（(]|评价[（(]|查看更多|更多\d+个团购)/)[0];
    const deals=[];
    for (const card of section.split(/抢购|立即购买|去购买|买券|详情/)) {
      const plain=card.replace(/^\s*[（(]\d+[）)]/,'').trim();
      const prices=[...plain.matchAll(/[¥￥]\s*(\d{1,5}(?:\.\d{1,2})?)(?![\d.])/g)];
      if (!prices.length || prices.length>2) continue;
      const price=Number(prices[0][1]);
      const title=plain.slice(0,prices[0].index).replace(/^(?:年售|月售|已售)\s*\d+\+?\s*/,'')
        .replace(/(?:随时退|过期自动退|过期退|免预约|已售\s*\d+\+?)/g,' ').replace(/\s+/g,' ').trim();
      if (!price || title.length<2 || title.length>100 || /(?:代金券|抵用券|现金券|储值|充值|买单|满减|优惠券|折扣券|仅限新客|新人专享|新客专享|元起|[¥￥])/.test(title)
        || /^\s*起/.test(plain.slice(prices[0].index+prices[0][0].length))) continue;
      if (prices.length===2 && Number(prices[1][1])<price) continue;
      if (!deals.some(d=>d.title===title)) deals.push({title,price});
      if (deals.length===6) break;
    }
    return deals;
  };
  // New shop pages render an unlabeled rating/count/price group beneath the shop name.
  // Only trust it after following an exact link in the requested city's search results.
  if (phase==='detail' && expectedPath===location.pathname && norm(document.title.split('】')[0])===target) {
    const body=document.body.innerText.slice(0,4500);
    const pos=body.normalize('NFKC').indexOf(name.normalize('NFKC'));
    const summary=pos<0?'':body.slice(pos+name.length,pos+name.length+260).replace(/\s/g,'');
    const values=/^[★☆]*([1-5](?:\.\d{1,2})?)(\d{1,8})条[¥￥](\d{1,5}(?:\.\d{1,2})?)\/人/.exec(summary);
    const joined=expectedReviews && summary.split('条')[0].replace(/^[★☆]+/,'');
    const known=joined && joined.endsWith(String(expectedReviews)) ? joined.slice(0,-String(expectedReviews).length) : '';
    const score=/^[★☆\s]*([1-5](?:\.\d{1,2})?)\s+(\d{1,8})\s*条/.exec(body.slice(pos+name.length,pos+name.length+100));
    const rating=Number(/^[1-5](?:\.\d{1,2})?$/.test(known)?known:score?.[1]);
    if (pos>=0 && values && rating>=1 && rating<=5 && Number(values[3])>0) {
      const hours=summary.split(/到店|团购|代金券/)[0].match(/\d{1,2}:\d{2}[-~至](?:次日)?\d{1,2}:\d{2}/g)?.slice(0,4).join(',');
      const reviewHeader=/评价[（(]\s*(\d{1,8})\s*[）)]/.exec(body);
      const reviews=Number(reviewHeader?.[1]||score?.[2])||null;
      const beforeMenu=body.split(/去大众点评App查看全部\s*\d+\s*道推荐菜/);
      const dishes=beforeMenu.length>1 ? beforeMenu[0].split(/\d+人推荐/).at(-1).trim().split(/\s+/).filter(s=>/^[\p{L}·]{2,18}$/u.test(s)).slice(0,5) : [];
      const tags=body.split(/评价[（(]\s*\d+\s*[）)][^]{0,35}?查看全部/)[1]?.split(/移步至|打开大众|展开更多/)[0].slice(0,140)||'';
      const highlights=[...tags.matchAll(/(?:^|\s)([\p{Script=Han}]{3,12})\s+\d{1,6}(?=\s|$)/gu)].slice(0,4).map(m=>m[1]);
      return {status:'matched',deals:readDeals(body),reviews,dishes,rating,price:Number(values[3]),hours,highlights};
    }
  }
  const title = first('h1.shop-name,.basic-info h1,.shop-name,h1').split('\n')[0];
  if (!title) return status('manual');
  if (norm(title)!==target) return status('mismatch');
  const area = first('.city-name,#J-city,.current-city,.city-selector,.now-city,.city');
  const address = first('#address,.shop-address,.address-info,.basic-info .address');
  if (!correctCity && (!local || ![area,address,title].some(v=>norm(v).includes(local)))) return status('city');
  const cost = first('#avgPriceTitle,.avg-price,.average-price,.price,.shop-avg');
  const stars = first('#comment_score,.mid-score,.shop-score,.star-score,.score');
  const price = Number(/^(?:人均(?:消费)?[：:]?\s*)?[¥￥]?\s*(\d{1,5}(?:\.\d{1,2})?)\s*(?:元|元\/人|\/人)?$/.exec(cost)?.[1]);
  const rating = Number(/^([1-5](?:\.\d{1,2})?)\s*分?$/.exec(stars)?.[1]);
  const dishes = [...new Set(all('.recommend-name,.dish-name,.recommend-item .name,.recommend a.item,.recommend .name,.recommend-list .item-name')
    .map(text).map(s=>s.replace(/\s*[(（]\d+[)）]$/,'')).filter(s=>/^[\p{L}· ]{2,22}$/u.test(s)))].slice(0,5);
  return {status:price || rating<=5 || dishes.length?'matched':'partial',
    deals:readDeals(document.body.innerText.slice(0,4500)),price:price>0?price:null,rating:rating>=1&&rating<=5?rating:null,dishes};
}
