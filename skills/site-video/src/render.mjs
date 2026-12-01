#!/usr/bin/env node
// 用法: node src/render.mjs <视频目录>
// 读取 <视频目录>/script.json，产出 final.mp4、cover.jpg、publish.md。
// 流程：配音（拿到每个词的时间）→ 排时间线 → 采集每个镜头的素材 → 在浏览器里逐帧合成 → 配上声音。
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, CANVAS, BANNED } from './common.mjs';
import { capture } from './capture.mjs';

const run = promisify(execFile);
const FPS = 30;
const WORKERS = 4; // 同时开几个页面出帧
const TAIL = 0.35; // 最后一句说完后多留一点画面

const dir = path.resolve(process.argv[2] || '');
if (!process.argv[2]) {
  console.error('用法: node src/render.mjs <视频目录>');
  process.exit(1);
}
const script = JSON.parse(await fs.readFile(path.join(dir, 'script.json'), 'utf8'));
const work = path.join(dir, 'work');
await fs.rm(work, { recursive: true, force: true });
await fs.mkdir(work, { recursive: true });
const log = (msg) => console.log(`[render] ${msg}`);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

async function ffmpeg(args) {
  return run(ffmpegPath, ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: 64 * 1024 * 1024 });
}

// 可复现的随机数：同一个种子每次挑出的转场、版式都一样
function seeded(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.between = (lo, hi) => lo + next() * (hi - lo);
  return next;
}

// ---------- 1. 把脚本拆成镜头 ----------
// 每段旁白可以带多个镜头；镜头用 at 指明从旁白里哪几个字开始
function listShots(segments) {
  const shots = [];
  segments.forEach((seg, i) => {
    let own = seg.shots;
    if (seg.card) own = [{ type: 'card', card: seg.card }];
    else if (!own && seg.actions?.length) own = [{ type: 'demo', actions: seg.actions }]; // 旧格式
    if (!own?.length) {
      if (!shots.length) fail(`第 1 段没有镜头`);
      return; // 没写镜头就沿用上一个
    }
    let cursor = 0;
    own.forEach((shot, k) => {
      // 同一个词在这句话里出现多次时，取上一个镜头之后的那一次
      const at = shot.at ? seg.text.indexOf(shot.at, cursor) : 0;
      if (at < 0) fail(`第 ${i + 1} 段的镜头 at="${shot.at}" 不在这段旁白里: ${seg.text}`);
      if (k && !shot.at) fail(`第 ${i + 1} 段的第 ${k + 1} 个镜头缺 at（从旁白哪几个字开始）`);
      cursor = at + 1;
      let said = at;
      const items = (shot.type === 'spotlight' ? shot.items : []).map((item) => {
        said = seg.text.indexOf(item.say, said);
        if (said < 0) fail(`第 ${i + 1} 段 spotlight 的 say="${item.say}" 不在这段旁白里（要按念的先后顺序写）: ${seg.text}`);
        return { ...item, char: said };
      });
      shots.push({ ...shot, ...(items.length ? { items } : {}), seg: i, char: at });
    });
  });
  return shots;
}

// ---------- 2. 配音 ----------
async function synthesize(segments) {
  const jobs = segments.map((seg, i) => ({ text: seg.text, audio: path.join(work, `raw-${i}.mp3`), words: path.join(work, `words-${i}.json`) }));
  const jobsFile = path.join(work, 'tts.json');
  await fs.writeFile(jobsFile, JSON.stringify(jobs));
  await run(path.join(ROOT, '.venv/bin/python'), [path.join(ROOT, 'src/tts.py'), jobsFile, script.voice || 'zh-CN-YunjianNeural', script.rate || '+20%']).catch((err) =>
    fail(String(err.stderr || err.message).trim().split('\n').pop()),
  );
  let clock = 0;
  for (const [i, seg] of segments.entries()) {
    const words = JSON.parse(await fs.readFile(jobs[i].words, 'utf8'));
    // 配音文件首尾有一大段静音，按第一个词和最后一个词的时间剪掉，段与段之间才不会拖
    const lead = Math.max(0, words[0].t - 0.03);
    const end = words.at(-1).t + words.at(-1).d + 0.1;
    seg.audio = path.join(work, `seg-${i}.wav`);
    await ffmpeg(['-i', jobs[i].audio, '-ss', lead.toFixed(3), '-t', (end - lead).toFixed(3), '-ar', '44100', '-ac', '2', seg.audio]);
    seg.start = clock;
    seg.duration = end - lead;
    seg.times = charTimes(seg.text, words.map((w) => ({ ...w, t: w.t - lead }))).map((t) => seg.start + Math.min(t, seg.duration));
    clock += seg.duration + (script.gap ?? 0.04);
  }
  return clock - (script.gap ?? 0.04) + TAIL;
}

// 旁白里每个字开始念的时间（下标 = 字在文本里的位置）
function charTimes(text, words) {
  const times = new Array(text.length + 1).fill(null);
  let cursor = 0;
  for (const w of words) {
    const at = text.indexOf(w.text, cursor);
    if (at < 0) continue;
    for (let k = 0; k <= w.text.length; k++) times[at + k] = w.t + (w.d * k) / w.text.length;
    cursor = at + w.text.length;
  }
  let last = 0;
  return times.map((t) => (last = t ?? last));
}

// ---------- 3. 时间线 ----------
function timeShots(shots, segments, total) {
  shots.forEach((shot, i) => {
    const seg = segments[shot.seg];
    shot.start = shot.char ? seg.times[shot.char] : seg.start;
    if (i) shots[i - 1].end = shot.start;
    if (shot.type === 'spotlight') for (const item of shot.items) item.time = seg.times[item.char] - shot.start;
    if (shot.card === 'series') shot.dayAt = Math.max(0.3, seg.times[Math.max(0, seg.text.indexOf('第'))] - shot.start - 0.1);
  });
  shots.at(-1).end = total;
  shots[0].start = 0;
  shots.forEach((shot, i) => {
    shot.duration = shot.end - shot.start;
    if (shot.duration < 0.25) fail(`镜头 ${i + 1}（${shot.type}）只有 ${shot.duration.toFixed(2)} 秒，太短了，把它和相邻镜头合并`);
    // 这个镜头对应的旁白，检查画面时对照用
    const seg = segments[shot.seg];
    const next = shots[i + 1];
    shot.say = segments
      .slice(shot.seg, next ? next.seg + 1 : segments.length)
      .map((s, k, all) => s.text.slice(s === seg ? shot.char : 0, next && k === all.length - 1 ? next.char : undefined))
      .join('');
  });
}

function timeCues(segments, total) {
  const cues = [];
  segments.forEach((seg) => {
    if (seg.card === 'series') return; // 系列片头卡上已经有同样的字
    // 按标点切成短句，太长的再对半切
    for (const m of seg.text.matchAll(/[^，。！？；：、,.!?;:\n]+/g)) {
      const raw = m[0];
      const n = Math.ceil(raw.trim().length / 18);
      const size = Math.ceil(raw.length / n);
      for (let k = 0; k < raw.length; k += size) {
        const text = raw.slice(k, k + size).trim();
        if (text) cues.push({ text, from: seg.times[m.index + k], to: seg.start + seg.duration });
      }
    }
  });
  // 一条字幕一直显示到下一条出现，中间不闪
  cues.forEach((cue, i) => {
    const next = cues[i + 1];
    if (next && next.from - cue.to < 0.5) cue.to = next.from;
  });
  if (cues.length) cues.at(-1).to = total;
  return cues;
}

// ---------- 4. 随机定下每个镜头的版式和转场 ----------
const TRANSITION_POOL = ['slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoomIn', 'zoomOut', 'flip', 'flyIn', 'swing', 'cube', 'stack', 'drop'];
const TRANSITION_TIME = { cut: 0, flyIn: 0.75, flip: 0.5, cube: 0.55, swing: 0.5, drop: 0.5 };

function dress(shots, rand) {
  const recent = [];
  shots.forEach((shot, i) => {
    const prev = shots[i - 1];
    // 连着的操作演示是同一个页面上的连续动作，中间不能加转场
    const continues = prev?.type === 'demo' && shot.type === 'demo' && !shot.url;
    const count = shot.items?.length ?? shot.count ?? 8;
    shot.look = {
      sign: rand() < 0.5 ? -1 : 1,
      ...(rand() < 0.5 ? { s0: 1, s1: 1.14 } : { s0: 1.14, s1: 1 }),
      ox: rand.between(25, 75),
      oy: rand.between(25, 75),
      reach: 1,
      style: shot.style || rand.pick(count >= 5 ? ['ring', 'coverflow', 'marquee'] : ['coverflow', 'marquee']),
    };
    const frames = { scroll: ['full', 'full', 'card', 'card', 'tilt'], demo: ['full', 'card'], focus: ['card', 'card', 'tilt'] }[shot.type];
    if (continues) shot.cameraFrom = prev.camera; // 镜头推近的位置从上一段接着走，不跳
    shot.frame = shot.frame || (continues ? prev.frame : frames ? rand.pick(frames) : 'full');

    let transition = shot.in;
    if (!transition) {
      if (script.transitions === false || continues) transition = 'cut';
      else if (i === 0) transition = 'flyIn'; // 开场固定是页面飞进来，和历史视频一致
      else {
        // 轮播和逐个凸显自带 3D 入场，再叠翻转类转场会有半秒几乎空屏
        const own3d = ['gallery', 'spotlight'].includes(shot.type) ? ['flip', 'cube', 'flyIn'] : [];
        transition = rand.pick(TRANSITION_POOL.filter((name) => !recent.includes(name) && !own3d.includes(name)));
      }
    }
    if (!TRANSITION_TIME[transition] && !TRANSITION_POOL.includes(transition) && transition !== 'cut') fail(`镜头 ${i + 1} 的转场 "${transition}" 不存在，可用: cut ${TRANSITION_POOL.join(' ')}`);
    if (transition !== 'cut') recent.push(transition);
    if (recent.length > 4) recent.shift();
    shot.transition = transition;
    const base = i === 0 ? 0.9 : (TRANSITION_TIME[transition] ?? 0.42);
    shot.tdur = Math.min(base, shot.duration * 0.55);
    // 转场提前一点开始，旁白念到那个词时画面已经基本到位（翻转类前半程看不到新画面，要提前更多）
    shot.tin = i === 0 ? 0 : Math.max(prev.tin + 0.05, shot.start - (['flip', 'cube'].includes(transition) ? shot.tdur * 0.7 : Math.min(0.16, shot.tdur * 0.4)));
  });
}

// ---------- 5. 逐帧合成 ----------
async function renderFrames(browser, timeline, total) {
  const out = path.join(work, 'out');
  await fs.mkdir(out, { recursive: true });
  const stage = path.join(work, 'stage.html');
  await fs.writeFile(stage, `<!doctype html><meta charset="utf-8"><body><script src="file://${path.join(ROOT, 'src/stage.js')}"></script></body>`);
  const count = Math.ceil(total * FPS);
  const chunk = Math.ceil(count / WORKERS);
  const context = await browser.newContext({ viewport: { width: CANVAS.w, height: CANVAS.h } });
  let done = 0;
  await Promise.all(
    Array.from({ length: WORKERS }, async (_, w) => {
      const page = await context.newPage();
      page.on('pageerror', (err) => fail(`合成舞台出错: ${err.message}`));
      await page.goto(`file://${stage}`);
      await page.evaluate((data) => window.__init(data), timeline);
      for (let i = w * chunk; i < Math.min(count, (w + 1) * chunk); i++) {
        await page.evaluate((t) => window.__seek(t), i / FPS);
        await page.screenshot({ path: path.join(out, `f-${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93 });
        if (++done % 150 === 0) log(`  ${done}/${count} 帧`);
      }
    }),
  );
  await context.close();
  return { pattern: path.join(out, 'f-%05d.jpg'), count, file: (t) => path.join(out, `f-${String(Math.min(count - 1, Math.round(t * FPS))).padStart(5, '0')}.jpg`) };
}

// ---------- 6. 配上声音 ----------
// 三种略有差别的"嗖"，转场时随机用一种
const WHOOSH = [
  'anoisesrc=d=0.5:c=pink:r=44100:a=0.9,highpass=f=500,lowpass=f=6000,afade=t=in:d=0.24:curve=qsin,afade=t=out:st=0.26:d=0.24',
  'anoisesrc=d=0.4:c=white:r=44100:a=0.6,highpass=f=1200,lowpass=f=9000,afade=t=in:d=0.2:curve=qsin,afade=t=out:st=0.2:d=0.2',
  'anoisesrc=d=0.6:c=brown:r=44100:a=1,highpass=f=250,lowpass=f=3200,afade=t=in:d=0.3:curve=qsin,afade=t=out:st=0.32:d=0.28',
];

async function mux(frames, segments, shots, total, rand, output) {
  const args = ['-framerate', String(FPS), '-i', frames.pattern];
  const filters = [];
  const mixed = [];
  const add = (file, at, volume) => {
    const n = mixed.length + 1;
    args.push('-i', file);
    filters.push(`[${n}:a]volume=${volume},adelay=${Math.max(0, Math.round(at * 1000))}:all=1[a${n}]`);
    mixed.push(`[a${n}]`);
  };
  segments.forEach((seg) => add(seg.audio, seg.start, 1));
  if (script.sfx !== false) {
    const files = [];
    for (const [i, source] of WHOOSH.entries()) {
      files.push(path.join(work, `whoosh-${i}.wav`));
      await ffmpeg(['-f', 'lavfi', '-i', source, '-ac', '2', files[i]]);
    }
    shots.forEach((shot, i) => {
      if (i && shot.transition !== 'cut') add(rand.pick(files), shot.tin - 0.08, 0.3);
    });
  }
  filters.push(`${mixed.join('')}amix=inputs=${mixed.length}:normalize=0:duration=longest[aout]`);
  args.push(
    '-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-t', total.toFixed(3), '-movflags', '+faststart', output,
  );
  await ffmpeg(args);
}

// ---------- 主流程 ----------
const segments = script.segments;
const copy = { name: script.name, series: script.series, title: script.title, hashtags: (script.hashtags || []).join(' ') };
segments.forEach((seg, i) => (copy[`第 ${i + 1} 段旁白`] = seg.text));
const violations = Object.entries(copy).flatMap(([where, text]) => {
  const hit = BANNED.copy.exec(text || '');
  return hit ? [`${where} 含有"${hit[0]}": ${text}`] : [];
});
if (violations.length) fail(`文案里有抖音不允许出现的内容，先改掉再渲染:\n  ${violations.join('\n  ')}`);

const shots = listShots(segments);
log(`配音 ${segments.length} 段…`);
const total = await synthesize(segments);
timeShots(shots, segments, total);
const cues = timeCues(segments, total);
const seed = script.seed ?? Math.floor(Math.random() * 1e6);
const rand = seeded(seed);
dress(shots, rand);

const browser = await chromium.launch();
log(`采集 ${shots.length} 个镜头的素材…`);
const captured = await capture(browser, script, shots, work);
const timeline = { shots, cues, total, name: script.name, day: script.day, series: script.series || '每天认识一个|宝藏网站', logo: captured.logo };
await fs.writeFile(path.join(work, 'timeline.json'), JSON.stringify({ seed, ...timeline }, null, 1));
log(`合成 ${Math.ceil(total * FPS)} 帧…`);
const frames = await renderFrames(browser, timeline, total);
await browser.close();

const output = path.join(dir, 'final.mp4');
await mux(frames, segments, shots, total, rand, output);
await fs.copyFile(frames.file(Math.min(1.5, total / 2)), path.join(dir, 'cover.jpg'));

// 检查用的图：每个镜头中间一帧，外加整片每半秒一格的总览（看节奏和转场）
for (const [i, shot] of shots.entries()) {
  await ffmpeg(['-i', frames.file((Math.max(shot.start, shot.tin + shot.tdur) + shot.end) / 2), '-vf', 'scale=960:-1', '-q:v', '4', path.join(work, `check-${i + 1}.jpg`)]);
}
await ffmpeg(['-i', output, '-vf', 'fps=2,scale=480:-1,tile=6x5', '-q:v', '4', path.join(work, 'sheet-%d.jpg')]);
// 每个转场正中间的一帧拼成一张图：转场只有半秒不到，总览图抓不到
const moving = shots.filter((s, i) => i && s.transition !== 'cut');
if (moving.length) {
  const mids = path.join(work, 'mids');
  await fs.mkdir(mids, { recursive: true });
  for (const [i, s] of moving.entries()) await fs.copyFile(frames.file(s.tin + s.tdur * 0.5), path.join(mids, `m-${String(i).padStart(3, '0')}.jpg`));
  await ffmpeg(['-framerate', '1', '-i', path.join(mids, 'm-%03d.jpg'), '-vf', `scale=480:-1,tile=4x${Math.ceil(moving.length / 4)}`, '-frames:v', '1', '-q:v', '4', path.join(work, 'transitions.jpg')]);
}

// 自检：画面不动的镜头、配音里过长的停顿
const warnings = [];
for (const [i, shot] of shots.entries()) {
  if (shot.duration < 1.2 || shot.type === 'card') continue;
  const settled = Math.max(shot.start, shot.tin + shot.tdur);
  const [a, b] = await Promise.all([0.3, 0.9].map((p) => fs.readFile(frames.file(settled + (shot.end - settled) * p))));
  if (a.equals(b)) warnings.push(`镜头 ${i + 1}（${shot.say.slice(0, 14)}）画面完全不动，加动作、camera，或换成别的镜头类型`);
}
const { stderr: heard } = await run(ffmpegPath, ['-hide_banner', '-i', output, '-af', 'silencedetect=noise=-35dB:d=0.2', '-f', 'null', '-']).catch((e) => e);
const pauses = [...String(heard).matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)].map((m) => ({ at: m[1] - m[2], d: Number(m[2]) })).filter((p) => p.at < total - TAIL - 0.2);
const longest = pauses.sort((x, y) => y.d - x.d)[0];
if (longest?.d > 0.5) warnings.push(`配音在 ${longest.at.toFixed(1)} 秒处停了 ${longest.d.toFixed(2)} 秒，偏长：检查那句话的标点`);

const tags = (script.hashtags || []).map((t) => `#${t.replace(/^#/, '')}`).join(' ');
await fs.writeFile(
  path.join(dir, 'publish.md'),
  `# 发布信息\n\n**标题**\n\n${script.title || script.name}\n\n**话题**\n\n${tags}\n\n**网址（仅自己留档，不要发到抖音）**\n\n${script.url}\n\n**旁白全文**\n\n${segments.map((s) => s.text).join('\n')}\n`,
);

log(`完成: ${output}  时长 ${total.toFixed(1)} 秒，随机种子 ${seed}（想保留这一版的转场和版式，就在 script.json 里写 "seed": ${seed}）`);
shots.forEach((s, i) =>
  log(`  镜头 ${String(i + 1).padStart(2)}  ${s.start.toFixed(1).padStart(5)}s +${s.duration.toFixed(1)}s  ${s.type.padEnd(9)} ${(s.type === 'gallery' ? s.look.style : s.frame).padEnd(9)} ${s.transition.padEnd(10)} ${s.say.slice(0, 22)}`),
);
log(`  配音最长停顿 ${longest ? longest.d.toFixed(2) : '0'} 秒`);
warnings.forEach((w) => log(`  注意: ${w}`));
if (captured.failures.length) {
  log(`有 ${captured.failures.length} 处素材没拿到（画面可能和旁白对不上）:`);
  captured.failures.forEach((f) => log(`  ${f}`));
  process.exitCode = 2;
}
