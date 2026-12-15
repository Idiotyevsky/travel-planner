// Shared by the native rendered-page reader and the HTTP preview reader.
export function collectPageImages(root, baseUrl, pageTitle) {
  const base = new URL(baseUrl), hotel = /(^|\.)ctrip\.com$/.test(base.hostname);
  const detail = /\/(?:hotels|hoteldetail)\/\d+/i.test(base.pathname) || /\/hotels\/detail\/?$/i.test(base.pathname) && [...base.searchParams].some(([key, value]) => /^hotelid$/i.test(key) && /^\d+$/.test(value));
  if (hotel && !detail) return [];
  const found = [], seen = new Set();
  const add = (value, caption = '', width = 0, height = 0) => {
    try {
      const url = new URL(value, base);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || seen.has(url.href)) return;
      if (/logo|avatar|qrcode|qr[_-]?code|captcha|sprite|favicon|\/icons?\/|\/nfes\/|list_dragon|pages\.c-ctrip\.com|标识|图标|二维码|扫码|公众号|小程序/i.test(url.href + ' ' + caption)) return;
      if (width && width < 140 || height && height < 90) return;
      if (!width && !height && !/\.(?:jpe?g|png|webp|avif)(?:[!_/?]|$)/i.test(url.href)) return;
      if ([...url.searchParams.keys()].some(key => /^(?:token|access_token|session|sessionid|auth|password)$/i.test(key))) return;
      seen.add(url.href);
      const text = caption.replace(/\s+/g, ' ').trim().slice(0, 160);
      const guide = /导览图|导览地图|导游图|游览图|平面图|示意图|路线图|景区地图|页面地图|全景图|guide\s*map|visitor\s*map/i.test(text) || /(?:^|[/_.-])(?:map|guide[-_]?map|ditu|daolan)(?:[/_.-]|$)/i.test(url.pathname);
      const generic = !text || text === pageTitle || text.length < 15 && pageTitle.includes(text);
      if (generic && !guide && /\.png(?:[!_/?]|$)/i.test(url.href) && (!width || !height || width < 400 || height < 250)) return;
      let hash = 2166136261; for (const char of url.href) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
      found.push({ id: `I${(hash >>> 0).toString(36)}`, url: url.href, caption: text || pageTitle.slice(0, 100), kind: guide ? 'map' : 'photo', ...(width ? { width } : {}), ...(height ? { height } : {}) });
    } catch { /* Ignore invalid and non-public image references. */ }
  };
  for (const img of root.querySelectorAll('img')) {
    if (img.closest('header,nav,footer,[class*="avatar" i],[class*="qrcode" i],[class*="recommend" i],[class*="related" i]') || !hotel && img.closest('[class*="header" i],[class*="footer" i]')) continue;
    const caption = img.getAttribute('alt') || img.getAttribute('title') || img.closest('figure')?.querySelector('figcaption')?.textContent || img.parentElement?.textContent?.trim().slice(0, 100) || '';
    const width = img.naturalWidth || parseInt(img.getAttribute('width') || '0') || 0;
    const height = img.naturalHeight || parseInt(img.getAttribute('height') || '0') || 0;
    const srcset = img.getAttribute('data-srcset') || img.getAttribute('srcset') || '';
    const largest = srcset.split(',').map(item => item.trim().split(/\s+/)[0]).filter(Boolean).at(-1);
    add(img.getAttribute('data-original') || img.getAttribute('data-src') || img.getAttribute('data-echo') || img.getAttribute('data-lazy') || largest || img.currentSrc || img.getAttribute('src'), caption, width, height);
    if (found.length >= 36) break;
  }
  for (const node of root.querySelectorAll('[style*="background"]')) {
    if (found.length >= 36 || node.closest('header,nav,footer,[class*="avatar" i]')) continue;
    const value = /url\(["']?([^"')]+)["']?\)/i.exec(node.getAttribute('style') || '')?.[1];
    if (value) add(value, node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent?.trim().slice(0, 100) || '', 0, 0);
  }
  const view = (root.ownerDocument || root).defaultView;
  if (typeof view?.getComputedStyle === 'function') for (const node of [...root.querySelectorAll('[class*="map" i],[id*="map" i],[class*="guide" i],[class*="banner" i],[class*="photo" i],[class*="picture" i]')].slice(0, 100)) {
    if (node.closest('header,nav,footer,[class*="header" i],[class*="footer" i]')) continue;
    const rect = node.getBoundingClientRect(); if (rect.width < 300 || rect.height < 160) continue;
    const value = /url\(["']?([^"')]+)["']?\)/i.exec(view.getComputedStyle(node).backgroundImage || '')?.[1];
    const label = node.getAttribute('aria-label') || node.getAttribute('title') || (node.matches('[class*="map" i],[id*="map" i]') ? `${pageTitle} 页面地图` : node.textContent?.trim().slice(0, 100) || pageTitle);
    if (value) add(value, label, Math.round(rect.width), Math.round(rect.height));
  }
  if (found.length < 36) {
    const document = root.ownerDocument || root;
    for (const meta of document.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"]')) add(meta.getAttribute('content'), document.querySelector('meta[property="og:image:alt"]')?.getAttribute('content') || pageTitle, 0, 0);
  }
  for (const anchor of root.querySelectorAll('a[href]')) if (/导览|导游图|游览图|景区地图|平面图|全景图/i.test(anchor.textContent || '')) add(anchor.getAttribute('href'), anchor.textContent || '导览图', 0, 0);
  return found.sort((a, b) => Number(b.kind === 'map') - Number(a.kind === 'map')).slice(0, 36);
}
