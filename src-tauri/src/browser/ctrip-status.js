(() => {
  const host = location.hostname;
  if (!(host === 'ctrip.com' || host.endsWith('.ctrip.com'))) return { status: 'unknown' };
  // Ctrip's current header renders its account menu only on hover. Recognize
  // the authenticated account button as well; never return its name or label.
  const account = document.querySelector('button[aria-label^="我的账户:"], button[aria-label^="我的账户："], [data-ubt-key="PC_head_logout_click"]');
  const header = document.querySelector('[class*="nfes_home_header_account_"], #hdAccount, #cui_hd');
  const text = (document.body?.innerText || '').slice(0, 1800);
  const title = document.title || '';
  let status = 'unknown';
  if (/人机验证|安全验证|访问验证|verify you are human|access denied/i.test(title + '\n' + text)) status = 'needs_verification';
  else if (host === 'passport.ctrip.com') status = 'signed_out';
  else if (account || Array.from(document.querySelectorAll('a, button')).some(node => /^(退出登录|退出|注销)$/.test((node.innerText || node.textContent || '').trim()))) status = 'signed_in';
  else if (document.querySelector('[class*="nfes_home_header_login_not_"]') || /(^|\n)\s*(登录|请登录|登录携程|您好，请登录)\s*(\n|$)/.test(header?.innerText || text)) status = 'signed_out';
  return { status, ready: document.readyState };
})()
