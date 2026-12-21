({phase, limit = 10, keyword}) => {
  const status = s => ({status: s});
  if (!document.body || document.readyState === 'loading' || location.href === 'about:blank') return {status:'loading',reason:'document'};
  const host = location.hostname.toLowerCase();
  if (location.protocol !== 'https:' || !['www.xiaohongshu.com', 'xiaohongshu.com'].includes(host)) {
    return status('takeover');
  }
  if (/captcha|verify|login|risk|\/sec\//i.test(location.pathname)) return status('takeover');

  const visible = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).display !== 'none';
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const text = node => (node?.innerText || node?.textContent || '').replace(/\s+/g, ' ').trim();
  const headerText = (document.body.innerText || '').slice(0, 2000);

  const hasCaptcha =
    all('iframe[src*="captcha"],[class*="captcha"],[id*="captcha"]').length > 0 ||
    /请完成安全验证|滑动验证|拖动滑块|人机验证|行为验证|安全校验|完成验证后继续/i.test(headerText + ' ' + document.title);
  if (hasCaptcha) return status('takeover');
  if (/操作过于频繁|网络异常，请稍后重试|访问异常/.test(headerText + ' ' + document.title)) return status('blocked');

  if (phase === 'note') {
    if (all('.login-container,.login-modal,[class*="login-modal"],input[placeholder*="手机号"]').length ||
        /登录后查看|扫码登录|手机验证码登录/.test(headerText)) return status('takeover');
    const id = u => u.pathname.match(/^\/(?:explore|search_result)\/([a-z0-9]{12,40})\/?$/i)?.[1];
    if (!id(location) || id(location)!==id(new URL(keyword))) return status('loading');
    const root=all('#noteContainer,.note-container,.note-detail-mask')[0];
    if(!root)return status('loading');
    const body=text(root.querySelector('#detail-desc,.note-content .desc,.note-text'));
    if(body.length<8)return status('loading');
    const comments=Array.from(root.querySelectorAll('.parent-comment .content,.comment-item .content,.comments-container .comment-text'))
      .filter(visible).map(text).filter(Boolean).slice(0,Math.min(8,limit)).map(v=>v.slice(0,160));
    const images=Array.from(root.querySelectorAll('.swiper-slide img,.media-container img,.note-slider-img,.slider-container img'))
      .filter(visible).map(n=>n.currentSrc||n.src).filter(src=>/^https:\/\/(?:[a-z0-9-]+\.)+xhscdn\.com\//i.test(src)).slice(0,3);
    return {status:'read',body:body.slice(0,2400),comments,images};
  }

  if (phase === 'check') {
    const profileLink = all('a[href*="/user/profile/"]').find(el => {
      const box = el.closest('nav,aside,.side-bar,.sidebar,.header,.channel-list,.user,.side-nav');
      return Boolean(box) && !/登录/.test(text(el));
    });
    const sideUser = all('.side-bar .user, .sidebar .user, nav .user, [class*="side-bar"] [class*="user"]').find(el =>
      Boolean(el.querySelector('img')) && /我/.test(text(el)) && !/登录/.test(text(el))
    );
    const loginBtn = all('button,a').find(el => /^(?:登录|立即登录|登录\s*\/\s*注册)$/.test(text(el)));
    const loginModal = all('.login-container,.login-modal,[class*="login-modal"],input[placeholder*="手机号"]').length > 0;
    let checkStatus = 'unknown';
    if ((profileLink || sideUser) && !loginBtn && !loginModal) checkStatus = 'signed_in';
    else if (loginBtn || loginModal) checkStatus = 'signed_out';
    return { status: checkStatus, ready: document.readyState };
  }

  const parseLikes = raw => {
    const clean = (raw || '').replace(/[,，\s+]/g, '');
    if (!clean) return null;
    const wan = /^(\d+(?:\.\d+)?)万$/i.exec(clean);
    if (wan) return Math.round(Number(wan[1]) * 10000);
    const k = /^(\d+(?:\.\d+)?)k$/i.exec(clean);
    if (k) return Math.round(Number(k[1]) * 1000);
    const num = /^(\d{1,8})$/.exec(clean);
    return num ? Number(num[1]) : null;
  };

  const extractCards = () => {
    const items = [];
    const seen = new Set();
    const containers = all('section.note-item,[class*="note-item"]');
    const fallbackLinks = containers.length ? [] : all('a[href*="/search_result/"],a[href*="/explore/"]');

    const pushItem = (rawUrl, title, author, likes, coverUrl) => {
      if (!rawUrl || !title || title.length < 3) return;
      let parsed;
      try {
        parsed = new URL(rawUrl, location.origin);
      } catch {
        return;
      }
      if (parsed.origin !== 'https://www.xiaohongshu.com') return;
      if (!/^\/(?:explore|search_result)\/[a-z0-9]{12,40}\/?$/i.test(parsed.pathname)) return;
      const key = parsed.pathname.split('/').filter(Boolean).pop() || parsed.pathname;
      if (seen.has(key)) return;
      seen.add(key);
      const cleanCover =
        coverUrl && /^https:\/\/(?:[a-z0-9-]+\.)*(?:xhscdn\.com|xiaohongshu\.com)\//i.test(coverUrl)
          ? coverUrl
          : null;
      items.push({
        title: title.slice(0, 110),
        author: author ? author.slice(0, 40) : null,
        likes: parseLikes(likes),
        url: parsed.origin + parsed.pathname + parsed.search,
        coverUrl: cleanCover,
      });
    };

    for (const card of containers) {
      if (items.length >= limit) break;
      const link =
        card.querySelector('a[href*="xsec_token"][href*="/search_result/"],a[href*="xsec_token"][href*="/explore/"]') ||
        card.querySelector('a.cover[href*="/search_result/"],a.cover[href*="/explore/"],a[href*="/search_result/"],a[href*="/explore/"]');
      if (!link) continue;
      const titleNode =
        card.querySelector('.footer .title,a.title,.title,[class*="title"]');
      const title = text(titleNode) || text(link);
      const authorNode = card.querySelector('.author .name,.author-wrapper .name,.name');
      const likeNode = card.querySelector('.like-wrapper .count,.count');
      const img =
        card.querySelector('a.cover img, .cover img, img:not([class*="avatar"])');
      const coverUrl = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
      pushItem(link.getAttribute('href') || link.href, title, text(authorNode), text(likeNode), coverUrl);
    }

    for (const link of fallbackLinks) {
      if (items.length >= limit) break;
      const card = link.closest('section,article,li,div');
      const title = text(card?.querySelector('.title,[class*="title"]')) || text(link);
      const img = card?.querySelector('img:not([class*="avatar"])');
      const coverUrl = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
      pushItem(link.getAttribute('href') || link.href, title, '', '', coverUrl);
    }
    return items;
  };

  if (phase === 'results') {

    const loginWall =
      all('.login-container,.login-modal,[class*="login-modal"],input[placeholder*="手机号"]').length > 0 ||
      /登录后查看更多|登录后查看搜索结果|扫码登录|手机验证码登录|立即登录/.test(headerText);
    if (loginWall) return status('takeover');
    if (location.pathname.replace(/\/$/, '') !== '/search_result') return {status:'loading',reason:'redirect'};
    if (keyword && new URL(location.href).searchParams.get('keyword') !== keyword) return {status:'loading',reason:'previous'};
    const items = extractCards();
    if (items.length >= 2) {
      return {status: 'discovered', items};
    }

    if (/没有找到相关笔记|换个关键词试试|暂无相关内容/.test(headerText)) {
      return {status: 'empty', items: []};
    }
    if (items.length === 1 && document.readyState === 'complete') {
      return {status: 'discovered', items};
    }
    return {status:'loading',reason:'cards'};
  }

  return status('unknown');
}
