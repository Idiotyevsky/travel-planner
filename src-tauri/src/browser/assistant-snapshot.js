(() => {
  try {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const wellFormed = (s) => {
      const str = String(s || '');
      return typeof str.toWellFormed === 'function'
        ? str.toWellFormed()
        : str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
    };
    const redact = (s) =>
      wellFormed(s)
        .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已隐藏]')
        .replace(/\b\d{15,19}\b/g, '[证件或卡号已隐藏]');

    const url = location.href || '';
    const title = clean(document.title || '');
    const bodyTextRaw = document.body ? document.body.innerText || '' : '';
    const bodyClean = bodyTextRaw
      .split(/\n+/)
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter((line) => line.length > 0)
      .join('\n');

    // Detect login wall or anti-bot verification gate
    const lowerUrl = url.toLowerCase();
    let needsTakeover = false;
    let takeoverReason = '';
    if (
      /passport\.|accounts\.|\/login|\/signin|\/verify|captcha|\/sec\/|\/risk\//.test(lowerUrl)
    ) {
      needsTakeover = true;
      takeoverReason = '页面跳转到了登录或安全验证，请手动完成后点击「继续调查」';
    } else if (
      /(?:滑动验证|请完成安全验证|拖动滑块|人机验证|点击完成验证|行为验证|安全验证中|登录后查看完整房价|请先登录)/.test(
        bodyClean.slice(0, 2000)
      )
    ) {
      needsTakeover = true;
      takeoverReason = '当前页面需要登录或人机验证，请手动完成后点击「继续调查」';
    }

    if (needsTakeover) {
      return { url, title: '', readyState: document.readyState, needsTakeover, takeoverReason,
        text: '', images: [], elements: [], scrollY: 0, scrollHeight: 0, viewportHeight: 0 };
    }

    // Clear old refs
    document.querySelectorAll('[data-shitu-ref]').forEach((el) => {
      el.removeAttribute('data-shitu-ref');
    });

    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width >= 8 && rect.height >= 8 && rect.bottom >= -120 && rect.top <= window.innerHeight + 600;
    };

    const selector = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'select',
      'textarea',
      '[role="button"]',
      '[role="tab"]',
      '[role="link"]',
      '[role="combobox"]',
    ].join(',');

    const candidates = Array.from(document.querySelectorAll(selector));
    const elements = [];
    let refSeq = 1;
    const seenLabels = new Set();

    for (const el of candidates) {
      if (refSeq > 80) break;
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      const role = el.getAttribute('role') || '';
      const label = clean(
        el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.innerText ||
          el.textContent ||
          el.getAttribute('placeholder') ||
          ''
      ).slice(0, 80);

      if (!label && tag !== 'input' && tag !== 'select') continue;
      const dedupeKey = `${tag}|${label}|${Math.round(el.getBoundingClientRect().top / 20)}`;
      if (seenLabels.has(dedupeKey)) continue;
      seenLabels.add(dedupeKey);

      const ref = refSeq++;
      el.setAttribute('data-shitu-ref', String(ref));

      const isSensitiveInput =
        inputType === 'password' ||
        /密码|验证码|手机|银行卡|身份证/.test(label + ' ' + (el.getAttribute('placeholder') || ''));

      const entry = {
        ref,
        tag,
        ...(role ? { role } : {}),
        ...(inputType ? { inputType } : {}),
        text: redact(label),
        ...(el.getAttribute('placeholder')
          ? { placeholder: clean(el.getAttribute('placeholder')).slice(0, 50) }
          : {}),
        ...(tag === 'input' || tag === 'textarea' || tag === 'select'
          ? { value: isSensitiveInput ? '[已隐藏]' : redact(clean(el.value || '')).slice(0, 60) }
          : {}),
        ...(el.disabled ? { disabled: true } : {}),
      };
      elements.push(entry);
    }

    // Collect up to 12 visible real content images (for hotel photos)
    const images = [];
    const seenImg = new Set();
    for (const img of Array.from(document.querySelectorAll('img'))) {
      if (images.length >= 12) break;
      const src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
      if (!src || !/^https?:\/\//i.test(src) || seenImg.has(src)) continue;
      const rect = img.getBoundingClientRect();
      const w = img.naturalWidth || rect.width;
      const h = img.naturalHeight || rect.height;
      if (w < 180 || h < 120) continue;
      seenImg.add(src);
      images.push({
        url: src,
        caption: clean(img.alt || img.title || '').slice(0, 80),
        width: Math.round(w),
        height: Math.round(h),
      });
    }

    const hotel = location.hostname === 'hotels.ctrip.com' && typeof readHotel === 'function'
      ? readHotel() : null;
    return ({
      url,
      hotelSelection: hotel?.hotelSelection,
      title: redact(title),
      readyState: document.readyState || 'complete',
      scrollY: Math.round(window.scrollY || 0),
      scrollHeight: Math.round(document.documentElement.scrollHeight || 0),
      viewportHeight: Math.round(window.innerHeight || 0),
      needsTakeover,
      takeoverReason,
      elements,
      text: wellFormed(redact(hotel?.content || bodyClean).slice(0, 30000)),
      images,
    });
  } catch (err) {
    return ({
      url: location.href || '',
      title: document.title || '',
      readyState: 'error',
      needsTakeover: false,
      takeoverReason: '',
      elements: [],
      text: '',
      images: [],
      error: String(err && err.message ? err.message : err),
    });
  }
})();
