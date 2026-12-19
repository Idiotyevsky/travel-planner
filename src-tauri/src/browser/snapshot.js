(() => {
  try {
    let root = document.body, hotelText;
    const propertyAddresses = [...document.querySelectorAll('[class*="address" i]')].filter(node=>node.getBoundingClientRect().width>0 && !node.closest('[class*="nearby" i], [class*="recommend" i]')).map(node=>(node.innerText||'').trim()).filter(text=>text.length>=5 && text.length<=150 && /(?:路|街|巷|大道).{0,40}\d+号/.test(text));
    if (['hotels.ctrip.com', 'm.ctrip.com', 'wap.ctrip.com', 'mm.ctrip.com'].includes(location.hostname) && root) {
      const excluded = 'header, nav, footer, input, textarea, iframe, script, style, noscript, template, .c-calendar, [hidden], [aria-hidden="true"], [class*="header" i], [id*="header" i], [class*="account" i], [class*="passport" i], [class*="user-info" i], [class*="userInfo"], [class*="login-modal" i], [class*="login-dialog" i], [class*="login-box" i]';
      const publicHotelLink = node => {
        try {
          const url = new URL(node.getAttribute('href'), location.href);
          return url.hostname === 'hotels.ctrip.com' && /^\/(hotels\/|hoteldetail\/|$)/i.test(url.pathname);
        } catch { return false; }
      };
      // A detached clone's innerText collapses the rendered rooms and table cells.
      // Walk the original layout with the same exclusions before cloning for links and photos.
      const chunks = [];
      let length = 0;
      const append = value => { chunks.push(value); length += value.length; };
      const read = node => {
        if (length >= 30000) return;
        if (node.nodeType === 3) { append(node.nodeValue.replace(/[\t\r\n ]+/g, ' ')); return; }
        if (node.nodeType !== 1 || node !== root && (node.matches(excluded) || node.matches('a[href]') && !publicHotelLink(node))) return;
        const style = document.defaultView?.getComputedStyle?.(node);
        if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') return;
        // Some room policies are rendered as accessible names on icons.
        // Only retain public policy labels; never read arbitrary attributes.
        const policy = (node.getAttribute?.('aria-label') || node.getAttribute?.('title') || '').split(/[,，]/)[0].trim();
        if (/^(?:无早餐|不含早(?:餐)?|含双早|含单早|含早餐|不可取消|(?:入住当天|入住前|订单确认后)[\d:：时分天点前内\s]{0,20}可?免费取消|仅剩\d+间)$/.test(policy) && (!node.textContent?.trim() || node.querySelector?.('[aria-hidden="true"]'))) {
          append('\n' + policy + '\n');
        }
        const tag = node.tagName;
        if (tag === 'BR' || tag === 'HR') { append('\n'); return; }
        const block = /^(?:block|flex|grid|list-item|table(?:-row|-row-group|-header-group|-footer-group)?)$/.test(style?.display || '') ||
          !style && /^(?:BODY|MAIN|DIV|SECTION|ARTICLE|P|UL|OL|LI|DL|DT|DD|H[1-6]|TABLE|TR|BLOCKQUOTE)$/.test(tag);
        if (block) append('\n');
        for (const child of node.childNodes) read(child);
        if (tag === 'TD' || tag === 'TH') append('\t');
        else if (block) append('\n');
      };
      read(root);
      hotelText = chunks.join('').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
      root = root.cloneNode(true);
      root.querySelectorAll(excluded).forEach(node => node.remove());
      root.querySelectorAll('a[href]').forEach(node => { if (!publicHotelLink(node)) node.remove(); });
    }
    let text = (hotelText ?? root?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 30000);
    const context = [];
    const addresses=[...new Set(propertyAddresses)];
    if(addresses.length===1)text+=`\n酒店地址：${addresses[0]}`;
    // Read selected search controls, never infer selection from URL parameters.
    // Guest details are numeric counts only; account and contact fields are excluded.
    const hotelSelection = {};
    const isoDate = value => {
      const parts = String(value || '').match(/(?:^|\D)(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\D|$)/);
      if (!parts) return;
      const result = `${parts[1]}-${parts[2].padStart(2,'0')}-${parts[3].padStart(2,'0')}`;
      const parsed = new Date(`${result}T00:00:00Z`);
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === result ? result : undefined;
    };
    const conflicts = new Set();
    const observe = (key, value) => {
      if (conflicts.has(key)) return;
      if (hotelSelection[key] !== undefined && JSON.stringify(hotelSelection[key]) !== JSON.stringify(value)) { conflicts.add(key); delete hotelSelection[key]; context.push(`页面控件${key}存在冲突，未确认本次条件`); }
      else hotelSelection[key] = value;
    };
    const address = new URL(location.href);
    for (const [key, value] of address.searchParams) if (/^(checkin|checkout|checkindate|checkoutdate|startdate|depdate|curr|currency|adult|adults|children|crn)$/i.test(key)) context.push(`链接参数 ${key}: ${value.slice(0, 40)}`);
    for (const input of document.querySelectorAll('input')) {
      if (!input.getBoundingClientRect().width) continue;
      const label = `${input.name || ''} ${input.id || ''} ${input.placeholder || ''}`;
      if (/入住|退房|离店|check.?in|check.?out/i.test(label)) {
        const candidates = [input.value, input.getAttribute('aria-label'), input.getAttribute('title'), input.getAttribute('data-date'), input.getAttribute('data-value')];
        const calendar = document.getElementById(input.getAttribute('aria-controls') || '');
        if (calendar) for (const selected of calendar.querySelectorAll('[aria-selected="true"], [data-selected="true"]')) candidates.push(selected.getAttribute('data-date'), selected.getAttribute('aria-label'));
        const displayed = input.value.match(/^(\d{1,2})月(\d{1,2})日/);
        const values = [...new Set(candidates.map(isoDate).filter(Boolean).filter(value => !displayed || Number(value.slice(5,7)) === Number(displayed[1]) && Number(value.slice(8,10)) === Number(displayed[2])))];
        const key = /入住|check.?in/i.test(label) ? 'checkIn' : 'checkOut';
        if (values.length > 1) { conflicts.add(key); delete hotelSelection[key]; context.push(`页面日期控件${key}存在冲突`); }
        else if (values.length === 1) { observe(key,values[0]); context.push(`页面日期控件 ${label.trim().slice(0,60)}: ${values[0]}`); }
      }
      if (/check.?in|check.?out/i.test(label) && /^\d{1,2}月\d{1,2}日(?:[（(]周[一二三四五六日天][）)])?$/.test(input.value)) {
        // The page omits the year. Preserve the actual display instead of borrowing
        // the year from the URL and claiming a fully verified date.
        hotelSelection[/check.?in/i.test(label) ? 'displayedCheckIn' : 'displayedCheckOut'] = input.value;
        context.push(`页面日期控件 ${label.trim().slice(0, 60)}: ${input.value}`);
      }
      if (/^(adult|adults|crn|roomcount)$/i.test(input.name || '') && /^\d{1,2}$/.test(input.value)) observe(/adult/i.test(input.name) ? 'adults' : 'rooms',Number(input.value));
    }
    for (const button of document.querySelectorAll('button, [role="button"]')) {
      if (!button.getBoundingClientRect().width) continue;
      const value = (button.innerText || button.textContent || '').trim();
      const counts = value.match(/^(\d{1,2})\s*间[,，\s]+(\d{1,2})\s*成人[,，\s]+(\d{1,2})\s*儿童\s*(?:[（(]([0-9岁、,，\s]+)[）)])?$/);
      if (counts) {
        observe('rooms',Number(counts[1])); observe('adults',Number(counts[2])); observe('children',Number(counts[3]));
        const entries = counts[4]?.split(/[、,，]/).map(value => /^\s*(\d{1,2})\s*岁\s*$/.exec(value));
        if (entries?.length === Number(counts[3]) && entries.every(age => age && Number(age[1]) <= 17)) observe('childAges', entries.map(age => Number(age[1])).sort((a,b) => a-b));
      }
    }
    const roomRow = /^(?:房间\s*(\d{1,2})|第\s*(\d{1,2})\s*间(?:房)?)\s*[:：]\s*(\d{1,2})\s*(?:位)?成人[,，、\s]+(\d{1,2})\s*(?:位)?儿童\s*(?:[（(]([0-9岁、,，\s]+)[）)])?$/;
    for (const node of document.querySelectorAll('button, [role="button"], [role="group"][aria-label], [class*="search" i] [class*="occupancy" i]')) {
      if (!node.getBoundingClientRect().width || node.closest('[hidden], [aria-hidden="true"]')) continue;
      const value = (node.innerText || node.textContent || '').trim().normalize('NFKC');
      const label = node.getAttribute('aria-label') || '';
      const heading = /^已选(?:房间及住客|各房间住客|分房)(?:[:：\s]|$)/;
      if (!heading.test(value) && !heading.test(label)) continue;
      const lines = value.replace(heading, '').split(/[\n;；]|(?=(?:房间\s*\d{1,2}|第\s*\d{1,2}\s*间(?:房)?)\s*[:：])/)
        .map(line => line.trim()).filter(Boolean);
      if (!lines.length || lines.length > 30) continue;
      const rooms = lines.map(line => {
        const match = line.match(roomRow);
        if (!match) return;
        const number = Number(match[1] || match[2]), adults = Number(match[3]), children = Number(match[4]);
        const ageLabels = match[5]?.split(/[、,，]/).map(text => /^\s*(\d{1,2})\s*岁\s*$/.exec(text)) || [];
        if (!number || adults + children < 1 || adults + children > 30 ||
            ageLabels.length !== children || ageLabels.some(age => !age || Number(age[1]) > 17)) return;
        return { number, adults, childAges: ageLabels.map(age => Number(age[1])).sort((a, b) => a - b) };
      });
      if (rooms.some(room => !room)) continue;
      rooms.sort((a, b) => a.number - b.number);
      const adults = rooms.reduce((count, room) => count + room.adults, 0), ages = rooms.flatMap(room => room.childAges).sort((a, b) => a - b);
      if (rooms.some((room, index) => room.number !== index + 1) || adults < 1 || adults + ages.length > 30) continue;
      observe('roomOccupancy', rooms.map(({ adults, childAges }) => ({ adults, childAges })));
      observe('adults', adults); observe('rooms', rooms.length); observe('children', ages.length); observe('childAges', ages);
      context.push(`页面已选分房 ${JSON.stringify(rooms.map(({ adults, childAges }) => ({ adults, childAges })))}`);
    }
    for (const node of document.querySelectorAll('[class*="search" i] [class*="guest" i], [class*="search" i] [class*="occupancy" i], [class*="search" i] [class*="room-guest" i]')) {
      if (!node.getBoundingClientRect().width) continue;
      const value = (node.innerText || node.textContent || '').trim();
      if (value.length > 100 || /房间\s*\d|第\s*\d+\s*间/.test(value)) continue;
      const adults = value.match(/(\d{1,2})\s*(?:位)?成人/), rooms = value.match(/(\d{1,2})\s*间(?:客房|房)?/), children = value.match(/(\d{1,2})\s*(?:位)?儿童/);
      if (adults) observe('adults',Number(adults[1]));
      if (rooms) observe('rooms',Number(rooms[1]));
      if (children) observe('children',Number(children[1]));
    }
    // A conflicting child count must never fall back to older adult-only evidence.
    if (conflicts.has('children') || conflicts.has('childAges') || conflicts.has('roomOccupancy')) delete hotelSelection.adults;
    // A calendar selection supplies the year omitted by the compact input. Never borrow it from the URL.
    for (const node of document.querySelectorAll('.c-calendar .is-selected-first, .c-calendar .is-selected-last')) {
      if (!node.getBoundingClientRect().width) continue;
      const month = node.closest('.c-calendar-month');
      const heading = month?.querySelector('.c-calendar-month__title')?.textContent?.match(/(\d{4})年(\d{1,2})月/);
      const day = (node.innerText || '').trim().match(/^(\d{1,2})(?:\s|$)/);
      const key = node.classList.contains('is-selected-first') ? 'checkIn' : 'checkOut';
      const displayed = hotelSelection[key === 'checkIn' ? 'displayedCheckIn' : 'displayedCheckOut']?.match(/^(\d{1,2})月(\d{1,2})日/);
      if (!heading || !day || !displayed || Number(heading[2]) !== Number(displayed[1]) || Number(day[1]) !== Number(displayed[2])) continue;
      const date = isoDate(`${heading[1]}-${heading[2]}-${day[1]}`);
      if (date) { observe(key, date); context.push(`日历已选${key}: ${date}`); }
    }
    for(const node of document.querySelectorAll('[aria-selected="true"], [class*="calendar" i] [class*="selected" i], [class*="calendar" i] [class*="start" i], [class*="calendar" i] [class*="end" i]')) {
      if(!node.getBoundingClientRect().width)continue;
      const values=[node.getAttribute('data-date'),node.getAttribute('title'),node.getAttribute('aria-label')].map(isoDate).filter(Boolean);
      for(const date of new Set(values))for(const key of ['checkIn','checkOut']) {
        const label=hotelSelection[key==='checkIn'?'displayedCheckIn':'displayedCheckOut'];
        const displayed=label?.match(/^(\d{1,2})月(\d{1,2})日/);
        if(displayed && Number(date.slice(5,7))===Number(displayed[1]) && Number(date.slice(8,10))===Number(displayed[2]))observe(key,date);
      }
    }
    for (const key of ['checkIn','checkOut']) {
      if (conflicts.has(key)) delete hotelSelection[key === 'checkIn' ? 'displayedCheckIn' : 'displayedCheckOut'];
    }
    if (context.length) text = `【日期与报价上下文；链接参数不等于页面已选日期】\n${context.join('\n')}\n\n${text}`;
    const decode = value => {
      try {
        const u = new URL(value);
        if (u.hostname.endsWith('bing.com') && u.pathname.startsWith('/ck/')) {
          let encoded = u.searchParams.get('u') || '';
          if (encoded.startsWith('a1')) return atob(encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'));
        }
        return u.searchParams.get('uddg') || value;
      } catch { return value; }
    };
    const links = Array.from((root || document).querySelectorAll('a[href]')).map(a => ({ text: (a.innerText || a.textContent || a.getAttribute('title') || a.getAttribute('aria-label') || a.querySelector('img')?.getAttribute('alt') || '').trim().slice(0, 120), url: decode(new URL(a.getAttribute('href'), location.href).href) })).filter(a => a.text && /^https?:/i.test(a.url)).slice(0, 100);
    const results = Array.from(document.querySelectorAll('li.b_algo, .result.results_links, .web-result')).map(node => {
      const a = node.querySelector('h2 a, a.result__a, a.result-link');
      return a ? { title: a.innerText, url: decode(a.href), summary: (node.innerText || '').slice(0, 1200) } : null;
    }).filter(Boolean).slice(0, 8);
    const images = collectPageImages(root || document, location.href, document.title);
    return { title: document.title, url: location.href, content: text, links, images, results, hotelSelection, ready: document.readyState };
  } catch (error) { return { error: String(error) }; }
})()
