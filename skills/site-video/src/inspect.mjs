#!/usr/bin/env node
// 用法: node src/inspect.mjs <url> <输出目录> [--width 1120] [--pages 6]
// 打开网站，找出它的关键能力线索：成组的内容、能上手操作的东西、站内主要页面。
// 结果打印出来并存到 <输出目录>/inspect.md，截图存成 inspect-*.jpg，供写文案和镜头脚本时参考。
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { viewportFor, USER_AGENT } from './common.mjs';

const [url, outDir] = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
};
if (!url || !outDir) {
  console.error('用法: node src/inspect.mjs <url> <输出目录> [--width 1120] [--pages 6]');
  process.exit(1);
}

const vp = viewportFor(flag('--width', 1120));
await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  userAgent: USER_AGENT,
});
const page = await context.newPage();

// 在页面里收集结构信息
function survey() {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const pick = (sel, limit, map) => [...document.querySelectorAll(sel)].filter(visible).map(map).filter(Boolean).slice(0, limit);
  const pos = (el) => Math.round(el.getBoundingClientRect().top + scrollY);
  const cssOf = (el) => {
    if (el.id && /^[a-z][\w-]*$/i.test(el.id)) return `#${el.id}`;
    const cls = [...el.classList].find((c) => /^[a-z][a-z0-9_-]*$/i.test(c));
    return cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
  };

  // 成组的内容：同一个父元素下 4 个以上长得一样的子元素（卡片墙、列表、作品集）
  const groups = [];
  for (const parent of document.querySelectorAll('body *')) {
    const kids = [...parent.children].filter(visible);
    if (kids.length < 4) continue;
    const sign = (k) => `${k.tagName}.${[...k.classList].slice(0, 2).join('.')}`;
    const tally = {};
    kids.forEach((k) => (tally[sign(k)] = (tally[sign(k)] || 0) + 1));
    const [top, count] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
    if (count < 4) continue;
    const same = kids.filter((k) => sign(k) === top);
    const box = same[0].getBoundingClientRect();
    if (box.width < 60 || box.height < 24) continue;
    const selector = `${cssOf(parent)} > ${cssOf(same[0])}`;
    groups.push({
      selector,
      matches: document.querySelectorAll(selector).length,
      count,
      y: pos(same[0]),
      size: `${Math.round(box.width)}x${Math.round(box.height)}`,
      images: same.filter((k) => k.querySelector('img,svg,canvas,video') || k.tagName === 'IMG').length,
      samples: same.slice(0, 6).map((k) => clean(k.innerText).slice(0, 16)).filter(Boolean),
    });
  }
  groups.sort((a, b) => b.count * (b.images ? 2 : 1) - a.count * (a.images ? 2 : 1));

  // 能上手操作的东西：画布、播放器、输入框、带动作意味的按钮
  const verbs = /生成|开始|运行|试试|体验|创建|新建|搜索|查询|转换|上传|制作|播放|预览|计算|提交|随机|换一|下一|start|run|try|play|generate|create|search|convert/i;
  const interactive = [
    ...pick('canvas,video,audio,iframe,svg', 12, (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 200 && r.height > 150 ? `${cssOf(el)} @y${pos(el)} ${Math.round(r.width)}x${Math.round(r.height)}` : null;
    }),
    ...pick('input,textarea,select,[contenteditable=true]', 20, (el) => {
      const attrs = ['type', 'name', 'id', 'placeholder', 'aria-label'].map((a) => el.getAttribute(a) && `${a}="${el.getAttribute(a)}"`).filter(Boolean).join(' ');
      return `${el.tagName.toLowerCase()} @y${pos(el)} ${attrs}`;
    }),
    ...pick('button,[role=button],a', 200, (el) => {
      const t = clean(el.innerText || el.getAttribute('aria-label'));
      return t && t.length <= 20 && verbs.test(t) ? `按钮 @y${pos(el)}: "${t}"` : null;
    }).slice(0, 15),
  ];

  const text = clean(document.body.innerText);
  return {
    title: document.title,
    description: document.querySelector('meta[name="description"]')?.content || '',
    pageHeight: document.documentElement.scrollHeight,
    headings: pick('h1,h2,h3', 40, (el) => {
      const t = clean(el.innerText);
      return t && `${el.tagName.toLowerCase()} @y${pos(el)}: ${t.slice(0, 80)}`;
    }),
    groups: groups.slice(0, 8),
    interactive,
    clickables: pick('a,button,[role=button],[role=tab]', 70, (el) => {
      const t = clean(el.innerText || el.getAttribute('aria-label'));
      if (!t || t.length > 40) return null;
      const href = el.tagName === 'A' ? ` -> ${el.getAttribute('href')}` : '';
      return `${el.tagName.toLowerCase()} @y${pos(el)}: "${t}"${href}`;
    }),
    // 站内链接，导航栏里的排前面
    links: pick('a[href]', 300, (el) => {
      const u = new URL(el.href, location.href);
      const t = clean(el.innerText);
      if (u.origin !== location.origin || u.pathname === location.pathname || !t || t.length > 20) return null;
      return { href: u.origin + u.pathname, text: t, nav: !!el.closest('nav,header,[role=navigation],aside'), group: el.parentElement ? cssOf(el.parentElement) : '' };
    }),
    walls: [...new Set(text.match(/登录|注册|会员|付费|订阅|充值|验证码|sign ?in|log ?in|pricing/gi) || [])],
    text: text.slice(0, 2500),
  };
}

async function visit(target) {
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  return page.evaluate(survey);
}

const out = [];
const say = (line = '') => out.push(line);
const info = await visit(url);
say(`最终网址: ${page.url()}`);
say(`视口: ${vp.width}x${vp.height}  页面高度: ${info.pageHeight}`);
say(`标题: ${info.title}`);
say(`描述: ${info.description}`);
if (info.walls.length) say(`可能有门槛的字样: ${info.walls.join(' ')}（演示前确认不登录能不能用）`);
say(`\n## 成组的内容（适合做 gallery 轮播、spotlight 逐个凸显）`);
for (const g of info.groups) say(`${g.selector}  匹配 ${g.matches} 个，每个约 ${g.size}${g.images ? '，带图' : ''} @y${g.y}  例: ${g.samples.join(' / ')}`);
if (!info.groups.length) say('（没有找到）');
say(`\n## 能上手操作的东西（适合做 demo 真实演示）\n${info.interactive.join('\n') || '（没有找到）'}`);
say(`\n## 标题层级\n${info.headings.join('\n')}`);
say(`\n## 可点击元素\n${info.clickables.join('\n')}`);
say(`\n## 正文\n${info.text}`);

// 按一屏一屏截图，最多 5 屏
say(`\n## 首页截图`);
const screens = Math.min(5, Math.ceil(info.pageHeight / vp.height));
for (let i = 0; i < screens; i++) {
  await page.evaluate((y) => scrollTo(0, y), i * vp.height);
  await page.waitForTimeout(500);
  const file = path.join(outDir, `inspect-${i + 1}.jpg`);
  await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
  say(`${file} (y=${i * vp.height})`);
}

// 站内主要页面各看一眼：关键能力经常不在首页
// 同一组里的链接（比如一整面作品墙）只抽两个看，把名额留给不同类型的页面
const seen = new Set();
const perGroup = {};
const subpages = info.links
  .sort((a, b) => b.nav - a.nav)
  .filter((l) => !seen.has(l.href) && seen.add(l.href))
  .filter((l) => l.nav || (perGroup[l.group] = (perGroup[l.group] || 0) + 1) <= 2)
  .slice(0, flag('--pages', 6));
if (subpages.length) say(`\n## 站内页面`);
for (const [i, link] of subpages.entries()) {
  try {
    const sub = await visit(link.href);
    const file = path.join(outDir, `inspect-page-${i + 1}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
    say(`\n### "${link.text}" ${link.href}`);
    say(`标题: ${sub.title}  页面高度: ${sub.pageHeight}  截图: ${file}`);
    if (sub.walls.length) say(`可能有门槛的字样: ${sub.walls.join(' ')}`);
    if (sub.headings.length) say(`标题层级: ${sub.headings.slice(0, 6).join(' | ')}`);
    for (const g of sub.groups.slice(0, 3)) say(`成组内容: ${g.selector}  匹配 ${g.matches} 个，${g.size}${g.images ? '，带图' : ''}  例: ${g.samples.slice(0, 4).join(' / ')}`);
    if (sub.interactive.length) say(`能操作: ${sub.interactive.slice(0, 8).join(' ; ')}`);
    say(`正文: ${sub.text.slice(0, 300)}`);
  } catch (err) {
    say(`\n### "${link.text}" ${link.href}\n打不开: ${err.message.split('\n')[0]}`);
  }
}
await browser.close();

await fs.writeFile(path.join(outDir, 'inspect.md'), out.join('\n'));
console.log(out.join('\n'));
