/* CCD camera look — a mockup layer for the photo book.
 *
 * Re-develops every photo in a <canvas> the way a mid-2000s compact
 * digital camera (small CCD sensor, built-in flash, in-camera JPEG) would:
 *
 *   1. low resolution + soft lens, then crunchy in-camera sharpening
 *   2. on-camera flash: bright centre, fast fall-off to dark corners
 *   3. punchy S-curve with highlights that clip hard to pure white
 *   4. saturated colour, teal-cool shadows, warm highlights
 *   5. glow/halation around anything bright (lamps, skin, sky)
 *   6. lateral colour fringing toward the edges
 *   7. noisy shadows (blotchy colour noise, not fine film grain)
 *   8. orange 7-segment date stamp (toggle)
 *   9. saved as a compressed JPEG, so the blocky artifacts are real
 *
 * Nothing in the original pages or photos is changed: the processed
 * versions are blob URLs swapped onto the <img> tags at runtime.
 */
(() => {
  const MAX_EDGE = 960;   // working long edge, roughly a 1-2 MP CCD frame
  const JPEG_Q = 0.74;

  const state = { on: true, stamp: true, peek: false };
  const cache = new Map();   // original src -> { plain, stamped }
  const blobToOrig = new Map(); // processed blob url -> original src

  /* ---------- tuning (1 = the default look) ---------- */
  const SLIDERS = [
    // key,       label,       min, max
    ['strength', 'strength',   0, 1.5],
    ['flash',    'flash',      0, 2],
    ['contrast', 'contrast',   0, 2],
    ['glow',     'glow',       0, 2],
    ['noise',    'noise',      0, 3],
    ['lofi',     'lo-fi',      0, 2],
  ];
  const DEFAULTS = { strength: 1, flash: 1, contrast: 1, glow: 1, noise: 1, lofi: 1 };
  let tune = { ...DEFAULTS };
  try { Object.assign(tune, JSON.parse(localStorage.getItem('ccd-tune') || '{}')); } catch (_) {}

  /* ---------- helpers ---------- */
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const smooth = (v) => v * v * (3 - 2 * v);

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function rng(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }
  function toURL(c) {
    return new Promise((resolve) =>
      c.toBlob((b) => resolve(URL.createObjectURL(b)), 'image/jpeg', JPEG_Q));
  }

  /* ---------- 7-segment date stamp ---------- */
  //              a  b  c  d  e  f  g
  const DIGITS = {
    0: [1, 1, 1, 1, 1, 1, 0], 1: [0, 1, 1, 0, 0, 0, 0], 2: [1, 1, 0, 1, 1, 0, 1],
    3: [1, 1, 1, 1, 0, 0, 1], 4: [0, 1, 1, 0, 0, 1, 1], 5: [1, 0, 1, 1, 0, 1, 1],
    6: [1, 0, 1, 1, 1, 1, 1], 7: [1, 1, 1, 0, 0, 0, 0], 8: [1, 1, 1, 1, 1, 1, 1],
    9: [1, 1, 1, 1, 0, 1, 1],
  };
  function drawDigit(ctx, d, x, y, s) {
    const w = s * 0.55, t = s * 0.11, h = s / 2;
    const seg = [
      [x + t, y, w - 2 * t, t],                 // a
      [x + w - t, y + t, t, h - 1.5 * t],       // b
      [x + w - t, y + h + t / 2, t, h - 1.5 * t], // c
      [x + t, y + s - t, w - 2 * t, t],         // d
      [x, y + h + t / 2, t, h - 1.5 * t],       // e
      [x, y + t, t, h - 1.5 * t],               // f
      [x + t, y + h - t / 2, w - 2 * t, t],     // g
    ];
    DIGITS[d].forEach((on, i) => on && ctx.fillRect(...seg[i]));
    return w;
  }
  function drawStamp(ctx, w, h, rand) {
    const month = 1 + Math.floor(rand() * 11);
    const day = 1 + Math.floor(rand() * 28);
    const text = `'26 ${String(month).padStart(2, ' ')} ${String(day).padStart(2, '0')}`;
    const s = Math.round(Math.min(w, h) * 0.05);
    const gap = s * 0.2;
    // measure
    let total = 0;
    for (const ch of text) total += ch === ' ' ? s * 0.45 : ch === "'" ? s * 0.2 : s * 0.55 + gap;
    let x = w - total - s * 0.9;
    const y = h - s * 1.9;

    ctx.save();
    ctx.translate(x, y);
    ctx.transform(1, 0, -0.12, 1, 0, 0); // LCD italic slant
    ctx.fillStyle = '#ff9a3c';
    ctx.shadowColor = 'rgba(255, 70, 0, 0.9)';
    ctx.shadowBlur = s * 0.35;
    let cx = 0;
    for (const ch of text) {
      if (ch === ' ') { cx += s * 0.45; continue; }
      if (ch === "'") { ctx.fillRect(cx, 0, s * 0.09, s * 0.28); cx += s * 0.2; continue; }
      cx += drawDigit(ctx, +ch, cx, 0, s) + gap;
    }
    ctx.restore();
  }

  /* ---------- the "camera" ---------- */
  async function develop(src) {
    const img = await loadImage(src);
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const rand = rng(hash(src));

    // effective amount of each effect = its slider x overall strength
    const S = tune.strength;
    const F = tune.flash * S, C = tune.contrast * S, G = tune.glow * S;
    const N = tune.noise * S, R = tune.lofi * S;

    // 1a. small sensor: capture at ~55% then upscale -> soft, slightly mushy detail
    const cap = Math.max(0.25, 1 - 0.45 * R);
    const small = canvas(w * cap, h * cap);
    const sctx = small.getContext('2d');
    sctx.imageSmoothingQuality = 'medium';
    sctx.drawImage(img, 0, 0, small.width, small.height);

    const out = canvas(w, h);
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(small, 0, 0, w, h);
    const srcData = ctx.getImageData(0, 0, w, h).data;

    // 1b. in-camera sharpening: strong 3x3 unsharp -> halos on edges
    const sharp = new Float32Array(w * h * 3);
    const AMT = 0.9 * R;
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x;
        const i = (y * w + x) * 4;
        const n = (y0 * w + x) * 4, s = (y1 * w + x) * 4, e = (y * w + x1) * 4, wv = (y * w + x0) * 4;
        for (let c = 0; c < 3; c++) {
          const v = srcData[i + c];
          const blur = (srcData[n + c] + srcData[s + c] + srcData[e + c] + srcData[wv + c]) * 0.25;
          sharp[(y * w + x) * 3 + c] = (v + (v - blur) * AMT) / 255;
        }
      }
    }

    // 2-7. tone, colour, flash, fringing, noise
    const outData = ctx.createImageData(w, h);
    const o = outData.data;
    const bloomSrc = ctx.createImageData(w, h);
    const bl = bloomSrc.data;
    const exposure = 1.06 + rand() * 0.06;

    for (let y = 0; y < h; y++) {
      const dy = y / h - 0.42; // flash aims a little above centre (faces)
      for (let x = 0; x < w; x++) {
        const dx = x / w - 0.5;
        const p = y * w + x;

        // lateral chromatic aberration grows toward the edges
        const ca = Math.round(dx * 5 * S);
        const xr = Math.min(w - 1, Math.max(0, x + ca));
        const xb = Math.min(w - 1, Math.max(0, x - ca));
        let r = sharp[(y * w + xr) * 3];
        let g = sharp[p * 3 + 1];
        let b = sharp[(y * w + xb) * 3 + 2];

        // on-camera flash fall-off
        const r2 = dx * dx * 1.1 + dy * dy;
        const lit = Math.exp(-r2 * 3.0); // 1 at the centre, ~0.15 in the corners
        const flash = 1 + F * (0.14 * lit - 0.13 * (1 - lit));
        const k = exposure * flash;
        r *= k; g *= k; b *= k;

        // punchy S-curve
        r = clamp(r); g = clamp(g); b = clamp(b);
        r = r + (smooth(r) - r) * 0.32 * C;
        g = g + (smooth(g) - g) * 0.32 * C;
        b = b + (smooth(b) - b) * 0.32 * C;

        // highlights clip hard (steep knee), blacks crush a touch
        const slope = 1 + 1.4 * C;
        const knee = (v) => (v > 0.8 ? 0.8 + (v - 0.8) * slope : v);
        r = clamp((knee(r) - 0.01 * C) / (1 - 0.01 * C));
        g = clamp((knee(g) - 0.01 * C) / (1 - 0.01 * C));
        b = clamp((knee(b) - 0.01 * C) / (1 - 0.01 * C));

        // colour: saturated, cool shadows / warm highlights
        let L = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = 1 + 0.14 * C;
        r = L + (r - L) * sat; g = L + (g - L) * sat; b = L + (b - L) * sat;
        const sh = (1 - L) * (1 - L), hi = L * L;
        r += (-0.035 * sh + 0.03 * hi) * C;
        g += (0.012 * sh + 0.008 * hi) * C;
        b += (0.04 * sh - 0.03 * hi) * C;

        // sensor noise: blotchy, colourful, strongest in the shadows
        const amt = (0.012 + 0.05 * sh) * N;
        const lum = (rand() - 0.5) * amt;
        r += lum + (rand() - 0.5) * amt * 0.9;
        g += lum + (rand() - 0.5) * amt * 0.5;
        b += lum + (rand() - 0.5) * amt * 1.2;

        r = clamp(r); g = clamp(g); b = clamp(b);
        const i = p * 4;
        o[i] = r * 255; o[i + 1] = g * 255; o[i + 2] = b * 255; o[i + 3] = 255;

        // what glows: only the brightest parts, warm-tinted
        L = 0.299 * r + 0.587 * g + 0.114 * b;
        const glow = Math.max(0, L - 0.72) * 3.6;
        bl[i] = Math.min(255, r * glow * 255);
        bl[i + 1] = Math.min(255, g * glow * 0.88 * 255);
        bl[i + 2] = Math.min(255, b * glow * 0.72 * 255);
        bl[i + 3] = 255;
      }
    }
    ctx.putImageData(outData, 0, 0);

    // 5. bloom / halation: blur the bright pass by down- and up-scaling
    const bright = canvas(w, h);
    bright.getContext('2d').putImageData(bloomSrc, 0, 0);
    const tiny = canvas(w / 14, h / 14);
    const tctx = tiny.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(bright, 0, 0, tiny.width, tiny.height);
    const mid = canvas(w / 4, h / 4);
    const mctx = mid.getContext('2d');
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(tiny, 0, 0, mid.width, mid.height);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, 0.6 * G);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(mid, 0, 0, w, h);
    ctx.restore();

    const plain = await toURL(out);
    drawStamp(ctx, w, h, rand);
    const stamped = await toURL(out);
    blobToOrig.set(plain, src);
    blobToOrig.set(stamped, src);
    return { plain, stamped };
  }

  /* ---------- swapping images on the page ---------- */
  function urlFor(orig) {
    if (!state.on || state.peek) return orig;
    const v = cache.get(orig);
    if (!v) return orig;
    return state.stamp ? v.stamped : v.plain;
  }
  function applyAll() {
    document.querySelectorAll('.photo img').forEach((img) => {
      if (!img.dataset.orig) img.dataset.orig = img.getAttribute('src');
      const want = urlFor(img.dataset.orig);
      if (img.getAttribute('src') !== want) img.setAttribute('src', want);
    });
    // keep an open lightbox in step
    const lb = document.getElementById('lightboxImg');
    if (lb && lb.dataset.orig) {
      const want = urlFor(lb.dataset.orig);
      if (lb.src !== want) {
        lb.src = want;
        const glow = document.getElementById('lightboxGlow');
        if (glow) glow.src = want;
      }
    }
    document.body.classList.toggle('ccd-on', state.on && !state.peek);
  }

  // remember which original the lightbox is showing
  const lbImg = document.getElementById('lightboxImg');
  if (lbImg) {
    new MutationObserver(() => {
      const src = lbImg.getAttribute('src') || '';
      if (blobToOrig.has(src)) lbImg.dataset.orig = blobToOrig.get(src);
      else if (src && !src.startsWith('blob:')) lbImg.dataset.orig = src;
    }).observe(lbImg, { attributes: true, attributeFilter: ['src'] });
  }

  /* ---------- control panel ---------- */
  const panel = document.createElement('div');
  panel.className = 'ccd-panel';
  panel.innerHTML = `
    <div class="ccd-title"><span class="ccd-dot"></span>CCD mockup</div>
    <label><input type="checkbox" data-k="on" checked> filter</label>
    <label><input type="checkbox" data-k="stamp" checked> date stamp</label>
    <div class="ccd-sliders">${SLIDERS.map(([k, label, min, max]) => `
      <label class="ccd-slider"><span>${label}</span>
        <input type="range" data-t="${k}" min="${min}" max="${max}" step="0.05" value="${tune[k]}">
        <output data-o="${k}">${(+tune[k]).toFixed(2)}</output></label>`).join('')}
    </div>
    <button type="button" class="ccd-reset">reset</button>
    <div class="ccd-hint">hold <kbd>C</kbd> to see the original</div>
    <div class="ccd-progress"></div>`;
  document.body.appendChild(panel);
  panel.addEventListener('change', (e) => {
    const k = e.target.dataset.k;
    if (k) { state[k] = e.target.checked; applyAll(); }
    // sliders: re-develop once the knob is let go
    if (e.target.dataset.t) retune();
  });
  panel.addEventListener('input', (e) => {
    const t = e.target.dataset.t;
    if (!t) return;
    tune[t] = +e.target.value;
    panel.querySelector(`[data-o="${t}"]`).textContent = tune[t].toFixed(2);
  });
  panel.querySelector('.ccd-reset').addEventListener('click', () => {
    tune = { ...DEFAULTS };
    panel.querySelectorAll('[data-t]').forEach((el) => {
      el.value = tune[el.dataset.t];
      panel.querySelector(`[data-o="${el.dataset.t}"]`).textContent = tune[el.dataset.t].toFixed(2);
    });
    retune();
  });
  function retune() {
    try { localStorage.setItem('ccd-tune', JSON.stringify(tune)); } catch (_) {}
    run();
  }
  // keep drags on the panel from panning the canvas
  ['pointerdown', 'mousedown', 'touchstart', 'wheel'].forEach((t) =>
    panel.addEventListener(t, (e) => e.stopPropagation(), { passive: true }));

  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'c' && !e.repeat) { state.peek = true; applyAll(); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key.toLowerCase() === 'c') { state.peek = false; applyAll(); }
  });

  new MutationObserver(applyAll).observe(document.getElementById('infinite') || document.body,
    { childList: true, subtree: true });

  /* ---------- run ---------- */
  let generation = 0;
  async function run() {
    const gen = ++generation;
    const imgs = Array.from(document.querySelectorAll('.photo img'));
    imgs.forEach((i) => { if (!i.dataset.orig) i.dataset.orig = i.getAttribute('src'); });
    // photos on screen (and the one in the lightbox) get re-developed first
    const onScreen = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    const first = new Set();
    const lb = document.getElementById('lightboxImg');
    if (lb && lb.dataset.orig) first.add(lb.dataset.orig);
    imgs.filter(onScreen).forEach((i) => first.add(i.dataset.orig));
    const sources = [...new Set([...first, ...imgs.map((i) => i.dataset.orig)])];

    const progress = panel.querySelector('.ccd-progress');
    let done = 0;
    const queue = sources.slice();
    async function worker() {
      while (queue.length && gen === generation) {
        const src = queue.shift();
        try {
          const fresh = await develop(src);
          if (gen !== generation) { URL.revokeObjectURL(fresh.plain); URL.revokeObjectURL(fresh.stamped); return; }
          const old = cache.get(src);
          cache.set(src, fresh);
          applyAll();
          if (old) setTimeout(() => { URL.revokeObjectURL(old.plain); URL.revokeObjectURL(old.stamped); }, 2000);
        } catch (err) { console.warn('ccd:', src, err); }
        done++;
        progress.textContent = done < sources.length ? `developing ${done}/${sources.length}…` : '';
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    applyAll();
    await Promise.all([worker(), worker()]);
  }
  run();
})();
