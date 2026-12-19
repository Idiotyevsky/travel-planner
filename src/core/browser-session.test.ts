import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';

const run = (name: string, html: string, url = 'https://hotels.ctrip.com/hotels/123.html?checkin=2026-11-06', bodyClass = '') => {
  const { document } = parseHTML(`<!doctype html><html><head><title>携程酒店</title></head><body class="${bodyClass}">${html}</body></html>`);
  for(const node of document.querySelectorAll('*'))node.getBoundingClientRect=()=>({width:node.hasAttribute('hidden')?0:100} as DOMRect);
  Object.defineProperty(document, 'readyState', { value: 'complete' });
  const address = new URL(url);
  const script = readFileSync(new URL(`../../src-tauri/src/browser/${name}.js`, import.meta.url), 'utf8');
  if (name === 'assistant-snapshot') {
    const reader = readFileSync(new URL('../../src-tauri/src/browser/snapshot.js', import.meta.url), 'utf8');
    const run = new Function('document','location','window',
      `const readHotel = () => {const collectPageImages = () => []; return ${reader};}; return ${script}`);
    return run(document, address, { getComputedStyle: () => ({opacity: '1'}) });
  }
  const images = name === 'snapshot' ? readFileSync(new URL('../../src-tauri/src/browser/images.js', import.meta.url), 'utf8').replace('export function', 'function') : '';
  return new Function('document', 'location', 'URL', 'atob', `${images}; return ${script}`)(document, address, URL, atob);
};

describe('携程本机登录会话', () => {
  it('从日历已选日期和月份标题读取年份，排除日历价格和未选日期',()=>{
    const html='<input id="checkInInput" value="11月6日(周五)"><input id="checkOutInput" value="11月7日(周六)"><div class="c-calendar"><div class="c-calendar-month"><h2 class="c-calendar-month__title">2026年11月</h2><div class="is-selected-first">6\n310</div><div class="is-selected-last">7\n310</div><div>8\n8888</div></div></div><main>大床房 每晚300元</main>';
    const page=run('snapshot',html,'https://hotels.ctrip.com/hotels/123.html?checkin=2030-11-06');
    expect(page.hotelSelection.checkIn).toBe('2026-11-06');expect(page.hotelSelection.checkOut).toBe('2026-11-07');expect(page.content).not.toContain('8888');
    const mismatch=run('snapshot',html.replace('2026年11月','2026年12月'));expect(mismatch.hotelSelection.checkIn).toBeUndefined();
  });
  it('日期和人数只读取实际搜索控件，不从链接参数补齐，生日和账号字段不进入资料', () => {
    const html = '<header><input type="date" name="birthday" value="1990-01-01"></header><input name="checkin" value="2026-10-26"><input name="checkout" value="2026-10-27"><input name="adult" value="2"><input name="crn" value="1"><main>商务标准间 每晚 ¥75</main>';
    const page = run('snapshot', html, 'https://hotels.ctrip.com/hotels/123.html?checkin=2026-11-11&checkout=2026-11-14&adult=1');
    expect(page.hotelSelection).toEqual({ checkIn: '2026-10-26', checkOut: '2026-10-27', adults: 2, rooms: 1 });
    expect(page.content).not.toContain('1990-01-01');
    expect(run('snapshot', '<main>商务标准间 每晚 ¥75</main>').hotelSelection).toEqual({});
  });
  it('携程当前月日格式和房间人数按钮可读取，但不凭URL补造页面未展示的年份', () => {
    const page = run('snapshot', '<input id="checkInInput" value="11月11日(周三)"><input id="checkOutInput" value="11月14日(周六)"><button>1间, 1成人, 0儿童</button><main>房型参考</main>');
    expect(page.hotelSelection).toEqual({ displayedCheckIn: '11月11日(周三)', displayedCheckOut: '11月14日(周六)', rooms: 1, adults: 1, children: 0 });
    expect(page.hotelSelection.checkIn).toBeUndefined();
  });
  it('儿童人数和年龄读取已选控件，链接参数和入住政策只作参考', () => {
    const page = run('snapshot', '<button>1间, 2成人, 2儿童（8岁、3岁）</button><main>6岁及以上儿童视为成人入住</main>', 'https://hotels.ctrip.com/hotels/123.html?children=6');
    expect(page.hotelSelection).toEqual({ rooms: 1, adults: 2, children: 2, childAges: [3, 8] });
    expect(run('snapshot', '<button>1间, 2成人, 2儿童</button><main>儿童年龄说明 8岁</main>').hotelSelection.childAges).toBeUndefined();
    expect(run('snapshot', '<button>1间, 2成人, 2儿童</button><button>1间, 2成人, 0儿童</button>').hotelSelection.adults).toBeUndefined();
  });
  it('只有已选分房控件能证明各间住客，缺年龄和冲突分房均不能用', () => {
    const block = '<div role="group" aria-label="已选各房间住客">房间1：2成人，1儿童（8岁）\n房间2：1成人，0儿童</div>';
    const roomOccupancy = [{ adults: 2, childAges: [8] }, { adults: 1, childAges: [] }];
    expect(run('snapshot', block).hotelSelection).toMatchObject({ rooms: 2, adults: 3, children: 1, childAges: [8], roomOccupancy });
    expect(run('snapshot', block.replace('（8岁）', '')).hotelSelection.roomOccupancy).toBeUndefined();
    expect(run('snapshot', block.replace('已选各房间住客', '房型推荐')).hotelSelection.roomOccupancy).toBeUndefined();
    const conflict = block.replace('2成人，1儿童（8岁）', '2成人，0儿童').replace('1成人，0儿童', '1成人，1儿童（8岁）');
    expect(run('snapshot', block + conflict).hotelSelection.adults).toBeUndefined();
    const hidden = block.replace('role=', 'hidden role=');
    expect(run('snapshot', hidden).hotelSelection.roomOccupancy).toBeUndefined();
  });
  it('状态检查只返回固定状态，不返回账号、密码、验证码或页面正文', () => {
    const value = run('ctrip-status', '<header>私人昵称 13800138000<a href="/logout">退出登录</a></header><input type="password" value="private-password"><input value="987654">');
    expect(value).toEqual({ status: 'signed_in', ready: 'complete' });
    expect(JSON.stringify(value)).not.toMatch(/私人|13800138000|private-password|987654/);
    expect(run('ctrip-status', '<header>登录</header>')).toEqual({ status: 'signed_out', ready: 'complete' });
    expect(run('ctrip-status', '暂无明确状态').status).toBe('unknown');
    expect(run('ctrip-status', '<h1>安全验证</h1>').status).toBe('needs_verification');
    expect(run('ctrip-status', '<a>退出登录</a>', 'https://ctrip.com.evil.example/').status).toBe('unknown');
  });
  it('页面日期属性或关联的选中日历可证明完整日期，非补造URL中的年份', () => {
    const page = run('snapshot', '<input id="checkInInput" value="11月11日(周三)" data-date="2026-11-11"><input id="checkOutInput" value="11月14日(周六)" aria-controls="calendar"><div id="calendar"><button aria-selected="true" data-date="2026-11-14">14</button></div>');
    expect(page.hotelSelection.checkIn).toBe('2026-11-11'); expect(page.hotelSelection.checkOut).toBe('2026-11-14');
  });
  it('无补零日期可正规化，冲突控件与非法日期不能提供保证', () => {
    expect(run('snapshot','<input name="checkin" value="2026年1月2日">').hotelSelection.checkIn).toBe('2026-01-02');
    expect(run('snapshot','<input name="checkin" value="2026-02-30">').hotelSelection.checkIn).toBeUndefined();
    const conflicting = run('snapshot','<input name="checkin" value="2026-11-11" data-date="2026-11-12"><input name="adult" value="1"><button>1间, 2成人, 0儿童</button>');
    expect(conflicting.hotelSelection.checkIn).toBeUndefined(); expect(conflicting.hotelSelection.adults).toBeUndefined(); expect(conflicting.content).toContain('冲突');
  });
  it('保留不同房型与表格价格的边界，排除隐藏的日期、人数和房价', () => {
    const page = run('snapshot', '<input hidden name="checkin" value="2026-11-06"><input hidden name="adults" value="9"><main><div>大床房 <span>¥</span><span>320</span></div><div>双床房 ¥410</div><div hidden>隐藏房型 ¥999</div><table><tr><th>房型</th><th>含税总房费</th></tr><tr><td>标准间</td><td>¥500</td></tr></table></main>', undefined, 'ibu-hotel-online-tripgeom NEW-HEADER');
    expect(page.hotelSelection).toEqual({});
    expect(page.content).toContain('大床房 ¥320\n双床房 ¥410');
    expect(page.content).toContain('房型\t含税总房费\n标准间\t¥500');
    expect(page.content).not.toContain('隐藏房型');
  });
  it.each(['hotels.ctrip.com', 'm.ctrip.com', 'wap.ctrip.com', 'mm.ctrip.com'])('%s酒店正文保留房价与日期，去除账号导航、登录表单和私人页面链接', host => {
    const page = run('snapshot', '<header>私人昵称 13800138000<a href="https://my.ctrip.com/orders">我的订单</a></header><main><h1>测试酒店</h1><p>双床房 每晚 ¥320 免费取消</p><input type="date" name="checkin" value="2026-11-06"><a href="https://hotels.ctrip.com/hotels/456.html">另一家酒店</a><a href="https://passport.ctrip.com/user/login">账号信息</a><a href="/order/1">私人订单</a></main><div class="login-modal"><p>短信验证码</p><input value="987654"></div>', `https://${host}/${host === 'hotels.ctrip.com' ? 'hotels' : 'html5/hotel/hoteldetail'}/123.html?checkin=2026-11-06`);
    expect(page.error).toBeUndefined();
    expect(page.content).toContain('测试酒店');
    expect(page.content).toContain('¥320');
    expect(page.content).toContain('2026-11-06');
    expect(page.content).not.toMatch(/私人昵称|13800138000|私人订单|账号信息|987654|短信验证码/);
    expect(page.links).toEqual([{ text: '另一家酒店', url: 'https://hotels.ctrip.com/hotels/456.html' }]);
  });
  it('新版账号按钮已登录时，无需展开退出菜单，不被房价登录广告误判', () => {
    const value = run('ctrip-status', '<header><button aria-label="我的账户: 私人昵称"><div>私人昵称</div></button></header><main><p>登录</p><p>登录可享更多优惠</p></main>');
    expect(value).toEqual({ status: 'signed_in', ready: 'complete' });
    expect(JSON.stringify(value)).not.toContain('私人昵称');
    expect(run('ctrip-status', '<div class="tl_nfes_home_header_login_not_frb4a"><button>登录</button></div>').status).toBe('signed_out');
    expect(run('ctrip-status', '<div data-ubt-key="PC_head_logout_click" title="退出登录"></div>').status).toBe('signed_in');
    expect(run('ctrip-status', '<header><button>我的订单</button></header>').status).toBe('unknown');
  });
});

it('助手快照直接返回对象，只采用实际显示的入住条件', () => {
  const missing = run('assistant-snapshot','<main>酒店详情</main>');
  expect(missing).toMatchObject({readyState:'complete',hotelSelection:{}});
  expect(missing.hotelSelection.checkIn).toBeUndefined();
  const page = run('assistant-snapshot','<input name="checkin" value="2026-11-07"><input name="checkout" value="2026-11-10"><button>1间, 2成人, 0儿童</button><main>豪华大床房</main>');
  expect(page.hotelSelection).toMatchObject({checkIn:'2026-11-07',checkOut:'2026-11-10',adults:2,rooms:1});
  expect(page.text).toContain('豪华大床房');
});

it('reads meal and refund labels on icons without copying unrelated labels', () => {
  const page = run('snapshot','<main><div aria-label="无早餐, More info"><span aria-hidden="true">图标</span></div><div aria-label="入住当天08:00前可免费取消"><span aria-hidden="true">图标</span></div><span aria-label="私人标签"></span></main>');
  expect(page.content).toContain('无早餐');
  expect(page.content).toContain('入住当天08:00前可免费取消');
  expect(page.content).not.toContain('私人标签');
});
