// 成片的合成舞台，在浏览器里运行。render.mjs 把时间线交给 __init，再逐帧调 __seek(t) 截图。
// 这里不做任何随机：转场、版式、轮播样式都由 render.mjs 按随机种子定好写在时间线里。
(() => {
  const W = 1920;
  const H = 1080;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, p) => a + (b - a) * p;
  const ease = {
    in: (p) => p ** 3,
    out: (p) => 1 - (1 - p) ** 3,
    inOut: (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2),
    sine: (p) => -(Math.cos(Math.PI * p) - 1) / 2,
    back: (p) => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2, // 稍微冲过头再回来
  };
  const el = (tag, css, parent, html) => {
    const node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (html != null) node.innerHTML = html;
    parent?.appendChild(node);
    return node;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fileUrl = (f) => (/^(https?|file|data):/.test(f) ? f : `file://${encodeURI(f)}`);
  const pose = (s = {}) =>
    s.t ||
    `translate3d(${s.x || 0}px,${s.y || 0}px,${s.z || 0}px) rotateX(${s.rx || 0}deg) rotateY(${s.ry || 0}deg) rotateZ(${s.rz || 0}deg) scale(${s.s ?? 1})`;
  const GOLD = 'background:linear-gradient(180deg,#ffe9a8 0%,#f5b93a 55%,#c9861a 100%);-webkit-background-clip:text;color:transparent';
  const SHADOW = 'box-shadow:0 30px 90px rgba(0,0,0,.65),0 0 0 2px rgba(201,162,74,.45)';

  // ---------- 转场：p 从 0 到 1，返回新镜头（in）和旧镜头（out）各自的姿态 ----------
  const push = (dx, dy) => (p) => {
    const e = ease.inOut(p);
    return { in: { x: dx * W * (1 - e), y: dy * H * (1 - e) }, out: { x: -dx * W * e, y: -dy * H * e } };
  };
  const TRANSITIONS = {
    cut: () => ({ in: {}, out: { o: 0 } }),
    slideLeft: push(1, 0),
    slideRight: push(-1, 0),
    slideUp: push(0, 1),
    slideDown: push(0, -1),
    zoomIn: (p) => ({ in: { s: lerp(0.3, 1, ease.back(p)), o: clamp(p * 3) }, out: { s: lerp(1, 1.5, ease.inOut(p)), o: 1 - ease.inOut(p) } }),
    zoomOut: (p) => ({ in: { s: lerp(1.9, 1, ease.out(p)), o: clamp(p * 2.5) }, out: { s: lerp(1, 0.6, ease.inOut(p)), o: 1 - ease.inOut(p) } }),
    flip: (p) => ({
      in: { ry: -90 * (1 - ease.out(clamp(p * 2 - 1))), o: p >= 0.5 ? 1 : 0 },
      out: { ry: 90 * ease.in(clamp(p * 2)), o: p < 0.5 ? 1 : 0 },
    }),
    // 像一张纸从远处翻滚着飞进来
    flyIn: (p) => {
      const e = ease.out(p);
      return {
        in: { x: lerp(-760, 0, e), y: lerp(300, 0, e), z: lerp(-2800, 0, e), rx: lerp(58, 0, e), ry: lerp(-75, 0, e), rz: lerp(-28, 0, e), o: clamp(p * 5) },
        out: { s: lerp(1, 0.8, ease.inOut(p)), o: 1 - ease.inOut(p) },
      };
    },
    swing: (p) => ({
      in: { y: lerp(H * 1.1, 0, ease.out(p)), rz: lerp(12, 0, ease.back(p)) },
      out: { y: lerp(0, -H * 0.2, ease.inOut(p)), s: lerp(1, 0.88, ease.inOut(p)), o: 1 - ease.inOut(p) },
    }),
    cube: (p) => {
      const e = ease.inOut(p);
      const face = (deg) => `translateZ(${-W / 2}px) rotateY(${deg}deg) translateZ(${W / 2}px)`;
      return { in: { t: face(90 * (1 - e)) }, out: { t: face(-90 * e) } };
    },
    stack: (p) => ({
      in: { x: lerp(W * 1.05, 0, ease.out(p)), rz: lerp(7, 0, ease.out(p)) },
      out: { x: lerp(0, -180, ease.inOut(p)), s: lerp(1, 0.84, ease.inOut(p)), o: 1 - ease.inOut(p) },
    }),
    drop: (p) => ({
      in: { y: lerp(-H * 1.1, 0, ease.back(p)) },
      out: { y: lerp(0, H * 1.1, ease.in(p)), rz: lerp(0, 9, ease.in(p)) },
    }),
  };

  // ---------- 版式：整屏、居中卡片、带一点 3D 倾斜的卡片 ----------
  function makeBox(shot, parent, size) {
    const full = shot.frame === 'full' && !size;
    const w = size?.w ?? (full ? W : 1664);
    const h = size?.h ?? (full ? H : 936);
    const box = el(
      'div',
      `position:absolute;left:${(W - w) / 2}px;top:${full ? 0 : (H - 60 - h) / 2 + 8}px;width:${w}px;height:${h}px;overflow:hidden;
       background:#fff;${full ? '' : `border-radius:22px;${SHADOW}`}`,
      parent,
    );
    const tilt = shot.frame === 'tilt' ? shot.look.sign : 0;
    return {
      box,
      w,
      h,
      // 卡片一直有很轻微的漂移，画面不会死
      drift(p) {
        if (full) return;
        box.style.transform = `rotateY(${tilt * lerp(7, 2.5, p)}deg) rotateX(${tilt ? 2.5 : 0}deg) scale(${lerp(1, 1.025, p)})`;
      },
    };
  }

  const fit = (w, h, maxW, maxH) => {
    const k = Math.min(maxW / w, maxH / h);
    return { w: Math.round(w * k), h: Math.round(h * k) };
  };
  const image = (media, css, parent) => {
    const img = el('img', css, parent);
    img.src = fileUrl(media.file);
    return img;
  };

  // ---------- 各种镜头 ----------
  const BUILD = {
    scroll(shot, root) {
      const frame = makeBox(shot, root);
      const k = frame.w / shot.media.w;
      const img = image(shot.media, `display:block;width:${frame.w}px;height:${shot.media.h * k}px;transform-origin:50% 0`, frame.box);
      const travel = Math.max(0, shot.media.h * k - frame.h);
      return (tl, dur) => {
        const p = clamp(tl / dur);
        frame.drift(p);
        // 页面太短滚不动时改成缓慢推近
        const y = travel * lerp(p, ease.sine(p), 0.55);
        img.style.transform = travel > 80 ? `translateY(${-y}px)` : `scale(${lerp(1, 1.07, p)})`;
      };
    },

    focus(shot, root) {
      const m = shot.media;
      const wide = Math.abs(m.w / m.h - W / H) < 0.05;
      const size = wide && shot.frame === 'full' ? null : fit(m.w, m.h, Math.min(1640, m.w * 1.25), Math.min(880, m.h * 1.25));
      const frame = makeBox(shot, root, size);
      const img = image(m, 'display:block;width:100%;height:100%', frame.box);
      const kb = shot.look;
      img.style.transformOrigin = `${kb.ox}% ${kb.oy}%`;
      return (tl, dur) => {
        const p = clamp(tl / dur);
        frame.drift(p);
        img.style.transform = `scale(${lerp(kb.s0, kb.s1, ease.sine(p))})`;
      };
    },

    gallery(shot, root) {
      return GALLERY[shot.look.style](shot, root);
    },

    // 旁白念到谁，谁就滑到正中间放大
    spotlight(shot, root) {
      const items = shot.media.items;
      const plane = el('div', `position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-style:preserve-3d`, root);
      const cards = items.map((m) => {
        const s = fit(m.w, m.h, Math.min(980, m.w * 1.3), Math.min(600, m.h * 1.3));
        const card = el('div', `position:absolute;left:${(W - s.w) / 2}px;top:${(H - 150 - s.h) / 2}px;width:${s.w}px;height:${s.h}px;border-radius:20px;overflow:hidden;background:#fff`, plane);
        image(m, 'display:block;width:100%;height:100%', card);
        return { card, ...s };
      });
      const label = el('div', `position:absolute;left:0;top:${H - 300}px;width:${W}px;text-align:center;font-size:84px;font-weight:900;letter-spacing:6px;white-space:nowrap`, root);
      const showLabels = shot.labels !== false && items.some((m) => m.label);
      const spacing = Math.max(...cards.map((c) => c.w)) * 0.62 + 220;
      return (tl) => {
        // c 是"当前在正中间的是第几个"，在每一项被念到之前一点点滑过去
        let c = 0;
        items.forEach((m, i) => {
          if (i) c += ease.inOut(clamp((tl - (m.at - 0.3)) / 0.36));
        });
        const current = Math.round(c);
        cards.forEach(({ card }, i) => {
          const d = i - c;
          const a = Math.abs(d);
          const pop = i === current ? ease.back(clamp((tl - (items[i].at - 0.3)) / 0.4)) : 0;
          card.style.transform = `translate3d(${d * spacing}px,0,${-a * 420}px) rotateY(${clamp(-d * 38, -58, 58)}deg) scale(${1 + 0.08 * pop * (1 - clamp(a * 2))})`;
          card.style.opacity = clamp(1.7 - a * 0.55);
          card.style.filter = `brightness(${lerp(1, 0.4, clamp(a))})`;
          card.style.boxShadow = a < 0.5 ? '0 0 0 5px #f5b93a,0 30px 110px rgba(245,185,58,.45)' : '0 20px 60px rgba(0,0,0,.6)';
        });
        if (showLabels) {
          const since = tl - (items[current].at - 0.3);
          label.innerHTML = `<span style="${GOLD}">${esc(items[current].label || '')}</span>`;
          label.style.transform = `translateY(${lerp(40, 0, ease.out(clamp(since / 0.3)))}px) scale(${lerp(0.7, 1, ease.back(clamp(since / 0.35)))})`;
          label.style.opacity = current ? clamp(since / 0.15) : 1;
        }
      };
    },

    demo(shot, root) {
      const frame = makeBox(shot, root);
      const img = el('img', 'display:block;width:100%;height:100%', frame.box);
      const { frames, duration } = shot.media;
      let shown = -1;
      // camera：把画面推近到页面上正在操作的那一块（x、y 是 0~1 的位置，scale 是放大倍数）
      const cam = (c) => ({ x: 0.5, y: 0.5, scale: 1, ...c });
      const from = cam(shot.cameraFrom);
      const to = cam(shot.camera);
      return async (tl, dur) => {
        frame.drift(clamp(tl / dur));
        const p = ease.inOut(clamp(tl / 0.6));
        img.style.transformOrigin = `${lerp(from.x, to.x, p) * 100}% ${lerp(from.y, to.y, p) * 100}%`;
        img.style.transform = `scale(${lerp(from.scale, to.scale, p)})`;
        // 录得比旁白长就整体加速，录得短就原速放完停在最后一帧
        const at = clamp(tl, 0, dur) * Math.max(1, duration / dur);
        let i = frames.findLastIndex((f) => f.t <= at);
        if (i < 0) i = 0;
        if (i === shown) return;
        shown = i;
        img.src = fileUrl(frames[i].file);
        await img.decode().catch(() => {});
      };
    },

    card(shot, root, timeline) {
      const wrap = el('div', `position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;white-space:nowrap;color:#fff`, root);
      const rise = (node, tl, from, d = 0.3) => {
        const p = clamp((tl - from) / d);
        node.style.opacity = p;
        node.style.transform = `translateY(${lerp(50, 0, ease.out(p))}px)`;
      };
      if (shot.card === 'series') {
        const [line1, line2] = timeline.series.includes('|') ? timeline.series.split('|') : [timeline.series, ''];
        const a = el('div', 'font-size:124px;font-weight:600;letter-spacing:6px', wrap, esc(line1));
        const b = el('div', `font-size:156px;font-weight:900;letter-spacing:8px;margin-top:10px;${GOLD}`, wrap, esc(line2));
        const day = el('div', 'position:relative;font-size:104px;font-weight:900;margin-top:30px;letter-spacing:6px', wrap);
        const text = timeline.day ? `第 ${esc(timeline.day)} 期` : '';
        const ghost = (color) => el('div', `position:absolute;inset:0;color:${color};mix-blend-mode:screen`, day, text);
        const cyan = ghost('#21e6ff');
        const pink = ghost('#ff2bd6');
        el('div', 'position:relative', day, text);
        // 期数在旁白念到"第"的时候弹出来，带一下故障抖动
        const dayAt = shot.dayAt ?? 0.6;
        return (tl) => {
          rise(a, tl, -0.1);
          const pb = clamp((tl - 0.12) / 0.4);
          b.style.opacity = clamp(pb * 3);
          b.style.transform = `scale(${lerp(1.8, 1, ease.out(pb))})`;
          const pd = clamp((tl - dayAt) / 0.3);
          day.style.opacity = pd > 0 ? 1 : 0;
          day.style.transform = `scale(${lerp(0.4, 1, ease.back(pd))})`;
          const shake = Math.max(0.12, 1 - clamp((tl - dayAt) / 0.7));
          const n = (k) => Math.sin(tl * 61 * k) * Math.cos(tl * 37 * k + k);
          cyan.style.transform = `translate(${n(1) * 16 * shake - 4}px,${n(2) * 6 * shake}px)`;
          pink.style.transform = `translate(${n(3) * 16 * shake + 4}px,${n(4) * 6 * shake}px)`;
        };
      }
      const row = el('div', 'display:flex;align-items:center;gap:56px', wrap);
      const arrow = (d) => el('div', `font-size:170px;font-weight:900;${GOLD}`, row, d);
      const left = arrow('»');
      const name = el(
        'div',
        `display:flex;align-items:center;gap:36px;font-size:${timeline.logo ? 160 : 190}px;font-weight:900;letter-spacing:6px;padding:24px 60px;border-radius:28px;background:#1c1c1c;box-shadow:0 0 0 2px rgba(201,162,74,.5)`,
        row,
        `${timeline.logo ? `<img src="${esc(timeline.logo)}" style="height:230px">` : ''}${esc(timeline.name)}`,
      );
      const right = arrow('«');
      const nameAt = shot.nameAt ?? 0.15;
      return (tl) => {
        const p = clamp((tl - nameAt) / 0.4);
        name.style.opacity = clamp(p * 3);
        name.style.transform = `scale(${lerp(0.3, 1, ease.back(p))})`;
        const nudge = Math.sin(tl * Math.PI * 3.2) * 22;
        left.style.transform = `translateX(${nudge}px)`;
        right.style.transform = `translateX(${-nudge}px)`;
      };
    },
  };

  // ---------- 一组图片的三种展示法 ----------
  const GALLERY = {
    // 围成一圈转
    ring(shot, root) {
      const items = shot.media.items;
      const n = items.length;
      const cardW = 560;
      const R = Math.max(620, (n * cardW * 1.12) / (2 * Math.PI));
      const TILT = 6;
      // 整个圈略微俯视，前排会因此下沉，圆心相应上移
      const ring = el('div', `position:absolute;left:${W / 2}px;top:${H / 2 - 50 - R * Math.sin((TILT * Math.PI) / 180)}px;width:0;height:0;transform-style:preserve-3d`, root);
      const cards = items.map((m) => {
        const s = fit(m.w, m.h, cardW, 380);
        const card = el('div', `position:absolute;left:${-s.w / 2}px;top:${-s.h / 2}px;width:${s.w}px;height:${s.h}px;transform-style:preserve-3d`, ring);
        // 正反两面都贴图，转到背面时看到的不是镜像字
        for (const turn of [0, 180]) {
          const face = el('div', `position:absolute;inset:0;border-radius:18px;overflow:hidden;background:#fff;backface-visibility:hidden;transform:rotateY(${turn}deg);box-shadow:0 20px 60px rgba(0,0,0,.6)`, card);
          image(m, 'display:block;width:100%;height:100%', face);
        }
        return card;
      });
      return (tl) => {
        const spin = shot.look.sign * (tl * 34 + 20);
        ring.style.transform = `translateZ(${-R * lerp(1.5, 0.8, ease.out(clamp(tl / 0.7)))}px) rotateX(${-TILT}deg) rotateY(${spin}deg) scale(${lerp(0.5, 1, ease.back(clamp(tl / 0.6 + 0.3)))})`;
        cards.forEach((card, i) => {
          const angle = (i * 360) / n;
          card.style.transform = `rotateY(${angle}deg) translateZ(${R}px)`;
          // 转到后排的卡片压暗一些
          const facing = Math.cos(((angle + spin) * Math.PI) / 180);
          card.style.filter = `brightness(${lerp(0.4, 1, clamp(facing * 0.5 + 0.5))})`;
        });
      };
    },

    // 一张接一张滑到正中间
    coverflow(shot, root) {
      const items = shot.media.items;
      const n = items.length;
      const plane = el('div', `position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-style:preserve-3d`, root);
      const cards = items.map((m) => {
        const s = fit(m.w, m.h, Math.min(900, m.w * 1.3), Math.min(580, m.h * 1.3));
        const card = el('div', `position:absolute;left:${(W - s.w) / 2}px;top:${(H - 80 - s.h) / 2}px;width:${s.w}px;height:${s.h}px;border-radius:20px;overflow:hidden;background:#fff;box-shadow:0 20px 70px rgba(0,0,0,.6)`, plane);
        image(m, 'display:block;width:100%;height:100%', card);
        return { card, ...s };
      });
      const spacing = Math.max(...cards.map((c) => c.w)) * 0.6 + 200;
      return (tl, dur) => {
        // 每张停一下再走，像轮播图
        const u = clamp(tl / dur) * (n - 1) * shot.look.reach;
        const c = Math.floor(u) + ease.inOut(u - Math.floor(u));
        const at = shot.look.sign > 0 ? c : n - 1 - c;
        cards.forEach(({ card }, i) => {
          const d = i - at;
          const a = Math.abs(d);
          card.style.transform = `translate3d(${d * spacing}px,0,${-a * 380}px) rotateY(${clamp(-d * 40, -60, 60)}deg)`;
          card.style.opacity = clamp(1.8 - a * 0.5);
          card.style.filter = `brightness(${lerp(1, 0.45, clamp(a))})`;
        });
      };
    },

    // 几排卡片朝相反方向滑动
    marquee(shot, root) {
      const items = shot.media.items;
      const rows = 3;
      const rowH = 330;
      const gap = 30;
      const plane = el('div', `position:absolute;left:${-W * 0.25}px;top:${(H - 50 - rows * (rowH + gap)) / 2}px;width:${W * 1.5}px;transform:rotate(${shot.look.sign * -6}deg) scale(1.12)`, root);
      const tracks = [];
      for (let r = 0; r < rows; r++) {
        const track = el('div', `display:flex;gap:${gap}px;height:${rowH}px;margin-bottom:${gap}px;width:max-content`, plane);
        let width = 0;
        let period = 0;
        // 一排里把图片循环铺够两倍宽，滑动时接得上
        for (let k = 0; width < W * 3.2 || k % items.length; k++) {
          const m = items[(k + r * Math.ceil(items.length / rows)) % items.length];
          const s = fit(m.w, m.h, 620, rowH);
          const card = el('div', `flex:none;width:${s.w}px;height:${rowH}px;border-radius:16px;overflow:hidden;background:#fff;display:flex;align-items:center;box-shadow:0 14px 40px rgba(0,0,0,.55)`, track);
          image(m, `display:block;width:${s.w}px;height:${s.h}px`, card);
          width += s.w + gap;
          if (k === items.length - 1) period = width;
        }
        tracks.push({ track, period, dir: r % 2 ? 1 : -1 });
      }
      return (tl) => {
        for (const { track, period, dir } of tracks) {
          const shift = ((tl + 2) * 190) % period;
          track.style.transform = `translateX(${dir < 0 ? -shift : shift - period}px)`;
        }
      };
    },
  };

  // ---------- 舞台 ----------
  let timeline;
  let shots = [];
  let subtitle;
  let backdrop;

  window.__init = async (data) => {
    timeline = data;
    document.body.style.cssText = `margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#050505;font-family:'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif`;
    // 黑底加金色三角网格，和历史视频的背景一致；网格缓慢漂移
    backdrop = el('div', `position:absolute;left:-200px;top:-346px;width:${W + 400}px;height:${H + 700}px`, document.body,
      `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><defs>
        <pattern id="tri" width="200" height="346.4" patternUnits="userSpaceOnUse">
          <path d="M0 0H200M0 173.2H200M0 0L100 173.2L200 0M0 346.4L100 173.2L200 346.4" fill="none" stroke="#c9a24a" stroke-width="1.2" stroke-opacity=".38"/>
        </pattern>
        <radialGradient id="glow" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="#1b1b1b"/><stop offset="1" stop-color="#050505"/></radialGradient>
      </defs><rect width="100%" height="100%" fill="url(#glow)"/><rect width="100%" height="100%" fill="url(#tri)"/></svg>`);
    const stage = el('div', `position:absolute;inset:0;perspective:2300px;transform-style:preserve-3d;overflow:hidden`, document.body);
    shots = timeline.shots.map((shot) => {
      const root = el('div', `position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-style:preserve-3d;display:none`, stage);
      return { shot, root, update: BUILD[shot.type](shot, root, timeline) };
    });
    subtitle = el('div', `position:absolute;left:0;bottom:34px;width:${W}px;text-align:center;font-size:56px;font-weight:800;color:#fff;letter-spacing:2px;
      white-space:nowrap;-webkit-text-stroke:9px #000;paint-order:stroke fill;text-shadow:0 4px 14px rgba(0,0,0,.6)`, document.body);
    await Promise.all([...document.images].map((img) => (img.src ? img.decode().catch(() => {}) : null)));
  };

  window.__seek = async (t) => {
    backdrop.style.transform = `translate(${(t * 14) % 200}px,${(t * 9) % 346.4}px)`;
    const jobs = [];
    shots.forEach(({ shot, root, update }, i) => {
      const next = shots[i + 1]?.shot;
      const visible = t >= shot.tin && (!next || t < next.tin + next.tdur);
      root.style.display = visible ? 'block' : 'none';
      if (!visible) return;
      let style = {};
      if (next && t >= next.tin) style = TRANSITIONS[next.transition](clamp((t - next.tin) / next.tdur)).out;
      else if (t < shot.tin + shot.tdur) style = TRANSITIONS[shot.transition](clamp((t - shot.tin) / shot.tdur)).in;
      root.style.transform = pose(style);
      root.style.opacity = style.o ?? 1;
      jobs.push(update(t - shot.start, shot.end - shot.start));
    });
    const cue = timeline.cues.find((c) => t >= c.from && t < c.to);
    subtitle.textContent = cue ? cue.text : '';
    await Promise.all(jobs);
  };
})();
