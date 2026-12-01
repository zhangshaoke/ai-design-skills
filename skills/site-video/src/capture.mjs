// 采集素材：按镜头顺序在同一个浏览器页面里走一遍，给每个镜头存下它要用的图片或操作录屏。
import fs from 'node:fs/promises';
import path from 'node:path';
import { BANNED, CANVAS, viewportFor, USER_AGENT } from './common.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_TEXTURE = 15000; // 单张图片的高度上限（像素），再高浏览器画不出来

// 注入到被录的网页里：隐藏违禁内容、画一个假鼠标、让新标签页链接在当前页打开
function pageHelpers(banned) {
  const textRe = new RegExp(banned.page, 'i');
  const imageRe = new RegExp(banned.image, 'i');
  const hide = (el) => el.style.setProperty('visibility', 'hidden', 'important');
  const scrub = () => {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || el.id === '__cursor' || !textRe.test(node.nodeValue)) continue;
      hide(el.closest('button,a,[role=button],label') || el);
    }
    for (const el of document.querySelectorAll('input,textarea')) {
      if (textRe.test(el.placeholder || '')) hide(el);
    }
    for (const img of document.querySelectorAll('img')) {
      const mark = `${img.currentSrc || img.src} ${img.alt}`;
      if (!mark.startsWith('data:') && imageRe.test(mark)) hide(img);
    }
  };
  let pending = false;
  const schedule = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => ((pending = false), scrub()));
  };
  document.addEventListener('DOMContentLoaded', () => {
    scrub();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  });

  const install = () => {
    if (!document.documentElement || document.getElementById('__cursor')) return;
    const c = document.createElement('div');
    c.id = '__cursor';
    c.style.cssText =
      'position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;' +
      'background:rgba(255,72,56,.6);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.35);' +
      'z-index:2147483647;pointer-events:none;transition:transform .1s linear;display:none';
    document.documentElement.appendChild(c);
    let x = 0;
    let y = 0;
    // 页面被 zoom 缩放时，圆点的位置和大小要反向补偿，否则会点东指西
    const draw = (s) => {
      const z = parseFloat(document.documentElement.style.zoom) || 1;
      c.style.transform = `translate(${x / z}px,${y / z}px) scale(${s / z})`;
    };
    addEventListener('mousemove', (e) => ((x = e.clientX), (y = e.clientY), draw(1)), true);
    addEventListener('mousedown', () => draw(0.55), true);
    addEventListener('mouseup', () => draw(1), true);
    // 只有录操作演示时才显示鼠标，截图素材里不要
    window.__showCursor = (on) => (c.style.display = on ? 'block' : 'none');
  };
  install();
  document.addEventListener('DOMContentLoaded', install);
  addEventListener(
    'click',
    (e) => {
      const a = e.target.closest?.('a[target]');
      if (a) a.target = '_self';
    },
    true,
  );
  window.open = (u) => (u && (location.href = u), null);
}

async function moveTo(page, selector) {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 8000 });
  const box = await loc.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 });
  await sleep(200);
  return loc;
}

async function smoothScroll(page, dy) {
  const steps = Math.max(12, Math.round(Math.abs(dy) / 30));
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, dy / steps);
    await sleep(22);
  }
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await sleep(300);
}

async function perform(page, action) {
  switch (action.type) {
    case 'goto':
      await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 800 }).catch(() => {});
      break;
    case 'click':
      await (await moveTo(page, action.selector)).click({ timeout: 8000 });
      await sleep(150);
      break;
    case 'hover':
      await moveTo(page, action.selector);
      break;
    case 'type':
      await (await moveTo(page, action.selector)).click({ timeout: 8000 });
      await page.keyboard.type(action.text, { delay: action.delay ?? 90 });
      break;
    case 'clickAt':
      await page.mouse.move(action.x, action.y, { steps: 24 });
      await sleep(150);
      await page.mouse.click(action.x, action.y);
      break;
    case 'clickIn': {
      // 按元素内的比例位置点击（fx、fy 取 0~1），页面排版变了也不会点偏
      const box = await page.locator(action.selector).first().boundingBox({ timeout: 8000 });
      const x = box.x + box.width * action.fx;
      const y = box.y + box.height * action.fy;
      await page.mouse.move(x, y, { steps: 18 });
      await sleep(120);
      await page.mouse.click(x, y);
      break;
    }
    case 'drag':
      await page.mouse.move(action.from[0], action.from[1], { steps: 20 });
      await page.mouse.down();
      await page.mouse.move(action.to[0], action.to[1], { steps: 30 });
      await page.mouse.up();
      break;
    case 'keys':
      await page.keyboard.type(action.text, { delay: action.delay ?? 90 });
      break;
    case 'press':
      await page.keyboard.press(action.key);
      break;
    case 'scroll':
      await smoothScroll(page, action.y);
      break;
    case 'scrollTo': {
      const box = await page.locator(action.selector).first().boundingBox({ timeout: 8000 });
      if (box) await smoothScroll(page, box.y - (action.offset ?? 120));
      break;
    }
    case 'zoom':
      // 缩放当前页面，让棋盘这类比视口高的内容能完整显示；换页后需要重新设置
      await page.evaluate((v) => (document.documentElement.style.zoom = v), action.value);
      await sleep(200);
      break;
    case 'back':
      await page.goBack({ waitUntil: 'domcontentloaded' });
      break;
    case 'wait':
      await sleep(action.ms);
      break;
    default:
      throw new Error(`未知动作类型: ${action.type}`);
  }
}

export async function capture(browser, script, shots, work) {
  const vp = viewportFor(script.viewportWidth);
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.scale,
    locale: 'zh-CN',
    userAgent: USER_AGENT,
  });
  await context.addInitScript(pageHelpers, { ...BANNED, page: [BANNED.page, ...(script.hideText || [])].join('|') });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const failures = [];
  let fileNo = 0;

  // 截一块页面区域（页面坐标），zoom 大于 1 时按更高清晰度重新绘制，小元素放大后不糊
  const grab = async (clip, zoom = 1, format = 'jpeg') => {
    const { data } = await cdp.send('Page.captureScreenshot', {
      format,
      ...(format === 'jpeg' ? { quality: 92 } : {}),
      captureBeyondViewport: true,
      clip: { ...clip, scale: zoom },
    });
    const file = path.join(work, `media-${String(fileNo++).padStart(3, '0')}.${format === 'jpeg' ? 'jpg' : 'png'}`);
    await fs.writeFile(file, Buffer.from(data, 'base64'));
    return { file, w: Math.round(clip.width * zoom * vp.scale), h: Math.round(clip.height * zoom * vp.scale) };
  };
  const pageBox = (loc) =>
    loc.evaluate((el) => {
      let r = el.getBoundingClientRect();
      // 标题这类元素会占满一整行，实际内容只有中间一小块：按内容收紧，放大后才不会是一张大白卡
      const range = document.createRange();
      range.selectNodeContents(el);
      const inner = range.getBoundingClientRect();
      if (inner.width > 8 && inner.height > 8 && inner.width < r.width * 0.7) r = inner;
      const z = parseFloat(document.documentElement.style.zoom) || 1;
      return { x: (r.left + scrollX) * z, y: (r.top + scrollY) * z, width: r.width * z, height: r.height * z };
    });
  // 元素是否真的看得见（违禁词过滤会把元素设成不可见，但位置还在）
  const shown = (loc) => loc.evaluate((el) => getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0');
  // 小元素放大到成片里够清晰的倍数
  const zoomFor = (box, target = 1100) => Math.max(1, Math.min(4, target / (box.width * vp.scale)));
  const grabElement = async (selector, pad = 0) => {
    const loc = page.locator(selector).first();
    await loc.scrollIntoViewIfNeeded({ timeout: 8000 });
    await sleep(250);
    if (!(await shown(loc))) throw new Error(`"${selector}" 含违禁内容被隐藏了，截出来会是空白，换一个元素`);
    const box = await pageBox(loc);
    const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 };
    return grab(clip, zoomFor(clip), 'png');
  };
  const grabViewport = async () => {
    const top = await page.evaluate(() => scrollY * (parseFloat(document.documentElement.style.zoom) || 1));
    return grab({ x: 0, y: top, width: vp.width, height: vp.height });
  };
  const open = async (url) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await settle(page);
  };
  // 一个素材来源：可以先打开某个页面、做几步准备动作，再截元素或截当前一屏
  const grabItem = async (item) => {
    if (item.url) await open(item.url);
    for (const action of item.prepare || []) await perform(page, action);
    return item.selector ? grabElement(item.selector, item.pad ?? 0) : grabViewport();
  };

  const handlers = {
    card: async () => {},

    // 长页面截成一张长图，合成时再平滑地移动它，比真滚动录屏顺滑
    scroll: async (shot) => {
      const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      let from = shot.from ?? 0;
      if (shot.fromSelector) from = Math.max(0, (await pageBox(page.locator(shot.fromSelector).first())).y - 80);
      const maxSpan = Math.floor(MAX_TEXTURE / vp.scale) - vp.height;
      // 没指定滚多远就按镜头时长估一个不快不慢的距离
      const want = shot.to != null ? shot.to - from : shot.y ?? Math.round(Math.max(1.2, shot.duration) * 520);
      const span = Math.max(0, Math.min(want, pageHeight - vp.height - from, maxSpan));
      // 先走一遍，把懒加载的图片触发出来
      for (let y = from; y <= from + span; y += vp.height * 0.8) {
        await page.evaluate((v) => scrollTo(0, v), y);
        await sleep(160);
      }
      await page.evaluate((v) => scrollTo(0, v), from);
      await sleep(250);
      shot.media = { ...(await grab({ x: 0, y: from, width: vp.width, height: vp.height + span })), span: span * vp.scale };
      await page.evaluate((v) => scrollTo(0, v), from + span);
    },

    focus: async (shot) => {
      shot.media = await grabItem({ selector: shot.selector, pad: shot.pad });
    },

    gallery: async (shot) => {
      let items = shot.items;
      if (!items) {
        // 一个选择器匹配到的一组元素，取前几个看得见的
        const count = await page.locator(shot.selector).count();
        items = [];
        for (let i = 0; i < count && items.length < (shot.count ?? 8); i++) {
          const one = page.locator(shot.selector).nth(i);
          const box = await one.boundingBox();
          if (box && box.width > 40 && box.height > 30 && (await shown(one))) items.push({ selector: `${shot.selector} >> nth=${i}` });
        }
        if (items.length < 3) throw new Error(`"${shot.selector}" 只匹配到 ${items.length} 个可见元素，轮播至少要 3 个`);
      }
      shot.media = { items: [] };
      for (const item of items) shot.media.items.push({ ...(await grabItem(item)), label: item.label });
    },

    spotlight: async (shot) => {
      shot.media = { items: [] };
      for (const item of shot.items) shot.media.items.push({ ...(await grabItem(item)), label: item.label ?? item.say, at: item.time });
    },

    // 真实操作录屏：按时间戳存帧，合成时按镜头时长对齐
    demo: async (shot, index) => {
      const dir = path.join(work, `demo-${index}`);
      await fs.mkdir(dir, { recursive: true });
      const frames = [];
      const writes = [];
      const onFrame = (frame) => {
        const file = path.join(dir, `f-${String(frames.length).padStart(5, '0')}.jpg`);
        frames.push({ file, t: frame.metadata.timestamp });
        writes.push(fs.writeFile(file, Buffer.from(frame.data, 'base64')));
        cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      };
      cdp.on('Page.screencastFrame', onFrame);
      await page.evaluate(() => window.__showCursor?.(true)).catch(() => {});
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
      // 动一下鼠标，保证开头就有一帧
      await page.mouse.move(vp.width / 2 + 1, vp.height / 2);
      await sleep(150);
      const began = Date.now() / 1000;
      for (const action of shot.actions || []) {
        try {
          await perform(page, action);
          // 点完跳了页面的话，假鼠标要重新打开
          await page.evaluate(() => window.__showCursor?.(true)).catch(() => {});
        } catch (err) {
          failures.push(`镜头 ${index + 1}（${shot.say}）动作 ${JSON.stringify(action)}: ${err.message.split('\n')[0]}`);
        }
      }
      await sleep(450);
      const ended = Date.now() / 1000;
      await cdp.send('Page.stopScreencast').catch(() => {});
      cdp.off('Page.screencastFrame', onFrame);
      await Promise.all(writes);
      await page.evaluate(() => window.__showCursor?.(false)).catch(() => {});
      if (!frames.length) throw new Error('没有录到任何画面');
      shot.media = { frames: frames.map((f) => ({ file: f.file, t: Math.max(0, f.t - began) })), duration: ended - began };
    },
  };

  await open(script.url);
  await page.mouse.move(vp.width / 2, vp.height / 2);
  // 网站图标：优先拿图片地址（放大不糊），拿不到就截图
  let logo = null;
  if (script.logoSelector) {
    const el = page.locator(script.logoSelector).first();
    logo = await el.evaluate((n) => n.currentSrc || n.src || null).catch(() => null);
    if (!logo) logo = `file://${(await grabElement(script.logoSelector)).file}`;
  }

  for (const [i, shot] of shots.entries()) {
    try {
      if (!handlers[shot.type]) throw new Error(`未知镜头类型: ${shot.type}`);
      if (shot.type !== 'card') {
        if (shot.url) await open(shot.url);
        for (const action of shot.prepare || []) await perform(page, action);
      }
      await handlers[shot.type](shot, i);
    } catch (err) {
      failures.push(`镜头 ${i + 1}（${shot.say}）${shot.type}: ${err.message.split('\n')[0]}`);
      // 素材没拿到就用当前这一屏顶上，至少不会黑屏
      shot.type = 'focus';
      shot.media = await grabViewport().catch(() => null);
    }
  }
  await context.close();
  return { failures, logo, canvas: CANVAS };
}
