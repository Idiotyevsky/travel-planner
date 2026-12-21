(() => {
  const host = location.hostname;
  if (!(host === 'ctrip.com' || host.endsWith('.ctrip.com'))) return { status: 'unknown', ready: document.readyState };
  const visible = node => {
    if (!node) return false;
    if (typeof node.getClientRects === 'function' && node.getClientRects().length === 0) return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(node);
      if (style && (style.visibility === 'hidden' || style.display === 'none')) return false;
    }
    return true;
  };
  const textOf = node => (node?.innerText || node?.textContent || '').trim();
  const title = document.title || '';
  const bodyHead = (document.body?.innerText || '').slice(0, 1800);

  if (/人机验证|安全验证|访问验证|拖动滑块|verify you are human|access denied/i.test(title + '\n' + bodyHead)) {
    return { status: 'needs_verification', ready: document.readyState };
  }
  if (host === 'passport.ctrip.com') {
    return { status: 'signed_out', ready: document.readyState };
  }

  const header =
    document.querySelector('[class*="nfes_home_header"], #cui_hd, #hdAccount, header') ||
    document.querySelector('[class*="header"]');
  const headerText = header ? textOf(header).slice(0, 600) : '';

  const loginNotNode = document.querySelector('[class*="nfes_home_header_login_not_"]');
  const explicitLoginBtn =
    (loginNotNode && visible(loginNotNode)) ||
    (header && typeof header.querySelectorAll === 'function' && Array.from(header.querySelectorAll('a, button, span')).some(node =>
      visible(node) && /^(?:请登录|登录|登录携程|您好，请登录|注册\s*[/|]?\s*登录|登录\s*[/|]?\s*注册)$/.test(textOf(node))
    ));

  const accountNode = document.querySelector(
    'button[aria-label^="我的账户:"], button[aria-label^="我的账户："], [data-ubt-key="PC_head_logout_click"], [class*="nfes_home_header_account_"] [class*="name"], [class*="nfes_home_header_user"]'
  );
  const logoutNode = Array.from(document.querySelectorAll('a, button')).some(node =>
    /^(?:退出登录|退出|注销)$/.test(textOf(node))
  );
  const cookieStr = typeof document.cookie === 'string' ? document.cookie : '';
  const hasAuthCookie =
    /(?:^|;\s*)(?:login_uid|cticket)=[^;]{4,}/.test(cookieStr) ||
    /(?:^|;\s*)AHeadUserInfo=[^;]*UserName=[^&;]+/.test(cookieStr);

  let status = 'unknown';
  if (accountNode || logoutNode || (hasAuthCookie && !explicitLoginBtn)) {
    status = 'signed_in';
  } else if (explicitLoginBtn || /(^|\n)\s*(?:登录|请登录|登录携程|您好，请登录)\s*(\n|$)/.test(headerText)) {
    status = 'signed_out';
  }
  return { status, ready: document.readyState };
})()
