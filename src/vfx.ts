import { escapeMarkup as esc } from './parking-scene.js';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------- 1. 顶部金币滚动跳字 ----------------

const coinAnimMap = new WeakMap<HTMLElement, number>();

export function animateCoinRoll(el: HTMLElement | null, nextValue: number): void {
  if (!el) return;
  const target = Math.round(Number(nextValue) || 0);
  const prevRaw = el.dataset.coinVal;
  el.dataset.coinVal = String(target);

  if (prevRaw === undefined || prefersReducedMotion()) {
    el.textContent = target.toLocaleString('zh-CN');
    return;
  }
  const start = Number(prevRaw);
  if (!Number.isFinite(start) || start === target) {
    el.textContent = target.toLocaleString('zh-CN');
    return;
  }

  const prevRaf = coinAnimMap.get(el);
  if (prevRaf) cancelAnimationFrame(prevRaf);

  const cls = target > start ? 'coin-bump-up' : 'coin-bump-down';
  el.classList.remove('coin-bump-up', 'coin-bump-down');
  void el.offsetWidth;
  el.classList.add(cls);

  const duration = 400;
  const t0 = performance.now();
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = Math.round(start + (target - start) * eased);
    el.textContent = cur.toLocaleString('zh-CN');
    if (p < 1) {
      coinAnimMap.set(el, requestAnimationFrame(step));
    } else {
      el.textContent = target.toLocaleString('zh-CN');
      coinAnimMap.delete(el);
      setTimeout(() => el.classList.remove(cls), 260);
    }
  };
  coinAnimMap.set(el, requestAnimationFrame(step));
}

// ---------------- 2. 金牌护盾波纹 ----------------

export function playShieldBurst(slotIndex?: number): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  let anchor: HTMLElement | null = null;
  if (typeof slotIndex === 'number' && slotIndex >= 0) {
    anchor = document.querySelector<HTMLElement>(`.parking-bay[data-slot-index="${slotIndex}"]`);
  }
  if (!anchor) anchor = document.querySelector<HTMLElement>('.parking-stage');
  if (!anchor) return;

  const rect = anchor.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const burst = document.createElement('div');
  burst.className = 'vfx-shield-burst';
  burst.style.left = `${rect.left + rect.width / 2}px`;
  burst.style.top = `${rect.top + rect.height / 2}px`;
  burst.innerHTML =
    '<span class="vfx-shield-ring r1"></span>' +
    '<span class="vfx-shield-ring r2"></span>' +
    '<span class="vfx-shield-hex"></span>' +
    '<span class="vfx-shield-crest">🛡️ 金牌护盾</span>';
  document.body.appendChild(burst);
  setTimeout(() => burst.remove(), 1200);
}

// ---------------- 3. 满院发糖烟花（3 朵礼花 + 红包雨） ----------------

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  alpha: number;
  decay: number;
  size: number;
}

export function playFireworksAndRedPackets(bannerText?: string): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'vfx-fireworks-canvas';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  const palettes = [
    ['#fef08a', '#f59e0b', '#ef4444', '#fb7185'],
    ['#fde047', '#f97316', '#ec4899', '#c084fc'],
    ['#fef9c3', '#38bdf8', '#facc15', '#fb923c']
  ];
  const centers = [
    { x: w * 0.28, y: h * 0.28, delay: 0, palette: palettes[0] },
    { x: w * 0.68, y: h * 0.24, delay: 360, palette: palettes[1] },
    { x: w * 0.48, y: h * 0.34, delay: 740, palette: palettes[2] }
  ];
  const sparks: Spark[] = [];

  const spawnBurst = (cx: number, cy: number, palette: string[]) => {
    const count = 38;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.16;
      const speed = 1.8 + Math.random() * 4.4;
      sparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.6,
        color: palette[i % palette.length],
        alpha: 1,
        decay: 0.013 + Math.random() * 0.012,
        size: 2 + Math.random() * 2.4
      });
    }
  };

  centers.forEach(c => setTimeout(() => spawnBurst(c.x, c.y, c.palette), c.delay));

  // 红包雨层
  const rain = document.createElement('div');
  rain.className = 'vfx-redpacket-rain';
  rain.setAttribute('aria-hidden', 'true');
  const packets = Array.from({ length: 14 }, (_, i) => {
    const x = 6 + ((i * 7 + (i % 3) * 5) % 88);
    const delay = ((i * 170) % 1100) / 1000;
    const dur = 1.9 + (i % 4) * 0.28;
    const rot = (i % 2 === 0 ? 1 : -1) * (14 + (i % 5) * 8);
    return `<span class="vfx-redpacket" style="--x:${x}%;--d:${delay}s;--s:${dur}s;--r:${rot}deg">🧧</span>`;
  }).join('');
  rain.innerHTML = packets + (bannerText ? `<div class="vfx-firework-banner">🎇 ${esc(bannerText)}</div>` : '');
  document.body.appendChild(rain);

  const startAt = performance.now();
  const maxDuration = 2800;
  const tick = (now: number) => {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += s.vx;
      s.y += s.vy;
      s.vx *= 0.982;
      s.vy = s.vy * 0.982 + 0.065;
      s.alpha -= s.decay;
      if (s.alpha <= 0.02) {
        sparks.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.max(0, s.alpha);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (now - startAt < maxDuration || sparks.length > 0) {
      requestAnimationFrame(tick);
    } else {
      canvas.remove();
    }
  };
  requestAnimationFrame(tick);
  setTimeout(() => {
    canvas.remove();
    rain.remove();
  }, 3100);
}

// ---------------- 4. 喜提新车揭幕 ----------------

function buildConfettiHtml(count: number, colors: readonly string[]): string {
  return Array.from({ length: count }, (_, i) => {
    const angle = (360 / count) * i + (i % 3) * 7;
    const dist = 95 + (i % 5) * 32;
    const rad = (angle * Math.PI) / 180;
    const dx = Math.round(Math.cos(rad) * dist);
    const dy = Math.round(Math.sin(rad) * dist - 22);
    const rot = (i % 2 === 0 ? 1 : -1) * (120 + (i % 4) * 60);
    const col = colors[i % colors.length];
    return `<i class="vfx-confetti" style="--dx:${dx}px;--dy:${dy}px;--rot:${rot}deg;--c:${col};--d:${(i % 5) * 0.03}s"></i>`;
  }).join('');
}

export function showCarReveal(opts: {
  name: string;
  image: string;
  fallbackImage?: string;
  tier?: number;
  priceText?: string;
  badge?: string;
}): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  document.querySelectorAll('.vfx-overlay').forEach(el => el.remove());

  const isLuxury = (opts.tier || 1) >= 5;
  const confetti = buildConfettiHtml(
    isLuxury ? 32 : 18,
    isLuxury
      ? ['#fde047', '#f59e0b', '#fb7185', '#fef08a', '#fb923c', '#ffffff']
      : ['#facc15', '#38bdf8', '#fb7185', '#34d399', '#a78bfa']
  );

  const overlay = document.createElement('div');
  overlay.className = 'vfx-overlay is-modal' + (isLuxury ? ' is-luxury' : '');
  overlay.innerHTML =
    '<div class="vfx-reveal-stage">' +
      '<div class="vfx-sunburst" aria-hidden="true"></div>' +
      '<div class="vfx-confetti-box" aria-hidden="true">' + confetti + '</div>' +
      '<div class="vfx-car-card">' +
        '<div class="vfx-reveal-kicker">' + esc(opts.badge || (isLuxury ? '👑 豪车交车仪式' : '🚗 喜提新车')) + '</div>' +
        '<div class="vfx-car-drive-wrap">' +
          '<img class="vfx-car-drive-img" src="' + esc(opts.image) + '" alt="' + esc(opts.name) + '">' +
        '</div>' +
        '<h3 class="vfx-reveal-title">' + esc(opts.name) + '</h3>' +
        (opts.priceText ? '<p class="vfx-reveal-sub">' + esc(opts.priceText) + '</p>' : '') +
        '<button type="button" class="vfx-reveal-close">' + esc(isLuxury ? '👑 收下新车' : '收下新车') + '</button>' +
      '</div>' +
    '</div>';

  const imgEl = overlay.querySelector<HTMLImageElement>('.vfx-car-drive-img');
  const fallback = opts.fallbackImage || (opts.image.includes('/cars-fx/') ? opts.image.replace('/cars-fx/', '/cars/') : '');
  if (imgEl && fallback && fallback !== opts.image) {
    imgEl.onerror = () => {
      imgEl.onerror = null;
      imgEl.src = fallback;
    };
  }

  const close = () => {
    if (!overlay.isConnected) return;
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 220);
  };
  // 只能通过「收下新车」按钮手动关闭：不自动消失，也不响应点击遮罩
  overlay.querySelector<HTMLButtonElement>('.vfx-reveal-close')?.addEventListener('click', close);
  document.body.appendChild(overlay);
}

// ---------------- 5. 抽券 / 合成 / 派遣出特殊车 翻牌闪光 ----------------

export function showCardReveal(opts: {
  tier: 'silver' | 'gold' | 'prism' | 'special';
  icon: string;
  title: string;
  subtitle: string;
  badge?: string;
}): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  document.querySelectorAll('.vfx-overlay').forEach(el => el.remove());

  const paletteMap: Record<typeof opts.tier, readonly string[]> = {
    silver: ['#93c5fd', '#e2e8f0', '#60a5fa', '#ffffff'],
    gold: ['#c084fc', '#fde047', '#f59e0b', '#e9d5ff'],
    prism: ['#fde047', '#fb7185', '#38bdf8', '#a78bfa', '#34d399', '#f59e0b'],
    special: ['#fde047', '#f59e0b', '#fb923c', '#38bdf8', '#fef08a']
  };
  const confettiCount = opts.tier === 'silver' ? 12 : opts.tier === 'gold' ? 20 : 32;
  const confetti = buildConfettiHtml(confettiCount, paletteMap[opts.tier]);

  const overlay = document.createElement('div');
  overlay.className = `vfx-overlay vfx-gacha tier-${opts.tier}`;
  overlay.innerHTML =
    '<div class="vfx-reveal-stage">' +
      '<div class="vfx-sunburst" aria-hidden="true"></div>' +
      '<div class="vfx-confetti-box" aria-hidden="true">' + confetti + '</div>' +
      '<div class="vfx-flip-scene">' +
        '<div class="vfx-flip-card">' +
          '<div class="vfx-flip-face vfx-flip-back"><span>✨</span></div>' +
          '<div class="vfx-flip-face vfx-flip-front">' +
            '<div class="vfx-reveal-kicker">' + esc(opts.badge || '🎉 恭喜获得') + '</div>' +
            '<div class="vfx-gacha-icon">' + esc(opts.icon) + '</div>' +
            '<h3 class="vfx-reveal-title">' + esc(opts.title) + '</h3>' +
            '<p class="vfx-reveal-sub">' + esc(opts.subtitle) + '</p>' +
            '<span class="vfx-reveal-tap">点击任意处关闭</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';

  const close = () => {
    if (!overlay.isConnected) return;
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 220);
  };
  overlay.addEventListener('click', close, { once: true });
  document.body.appendChild(overlay);
  setTimeout(close, opts.tier === 'prism' || opts.tier === 'special' ? 3000 : 2300);
}

// ---------------- 6. 特殊车技能触发特效 ----------------

export type SpecialSkillVfxType = 'drift' | 'armor' | 'music' | 'wedding' | 'stealth' | 'stink';

const SPECIAL_VFX_CONFIG: Record<SpecialSkillVfxType, { sprite?: string; badge: string; cls: string; duration: number }> = {
  drift: { sprite: '/art/vfx/fx-drift.png', badge: '🌀 排水渠甩尾！', cls: 'spfx-drift', duration: 1350 },
  armor: { sprite: '/art/vfx/fx-armor.png', badge: '🛡️ 武装押运！', cls: 'spfx-armor', duration: 1300 },
  music: { sprite: '/art/vfx/fx-music.png', badge: '🔊 凤凰传奇噪音税！', cls: 'spfx-music', duration: 1400 },
  wedding: { sprite: '/art/vfx/fx-wedding.png', badge: '🍬 喜糖撒满院！', cls: 'spfx-wedding', duration: 1450 },
  stealth: { badge: '🛸 光学迷彩匿踪！', cls: 'spfx-stealth', duration: 1250 },
  stink: { sprite: '/art/vfx/fx-stink.png', badge: '🗑️ 臭气熏天！', cls: 'spfx-stink', duration: 1400 }
};

export function playSpecialSkillFx(type: SpecialSkillVfxType, slotIndex?: number, customBadge?: string): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  const cfg = SPECIAL_VFX_CONFIG[type];
  if (!cfg) return;

  let anchor: HTMLElement | null = null;
  if (typeof slotIndex === 'number' && slotIndex >= 0) {
    anchor = document.querySelector<HTMLElement>(`.parking-bay[data-slot-index="${slotIndex}"]`);
  }
  if (!anchor) anchor = document.querySelector<HTMLElement>('.parking-stage');
  if (!anchor) return;

  const rect = anchor.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  // 甩尾时让车位里的车辆同步侧滑震动一下
  if (type === 'drift') {
    const carEl = anchor.querySelector<HTMLElement>('.bay-car');
    if (carEl) {
      carEl.classList.remove('is-drifting-now');
      void carEl.offsetWidth;
      carEl.classList.add('is-drifting-now');
      setTimeout(() => carEl.classList.remove('is-drifting-now'), 700);
    }
  }

  const el = document.createElement('div');
  el.className = `vfx-special-burst ${cfg.cls}`;
  el.style.left = `${rect.left + rect.width / 2}px`;
  el.style.top = `${rect.top + rect.height / 2}px`;

  const spriteHtml = cfg.sprite
    ? `<img class="vfx-sp-sprite" src="${esc(cfg.sprite)}" alt="">`
    : '<span class="vfx-sp-holo-ring"></span><span class="vfx-sp-holo-scan"></span>';

  const extras = type === 'wedding'
    ? '<span class="vfx-candy-fly c1">🍬</span><span class="vfx-candy-fly c2">🍬</span><span class="vfx-candy-fly c3">🌸</span><span class="vfx-candy-fly c4">🍬</span>'
    : type === 'music'
      ? '<span class="vfx-sound-ring r1"></span><span class="vfx-sound-ring r2"></span>'
      : '';

  el.innerHTML = spriteHtml + extras + `<span class="vfx-sp-badge">${esc(customBadge || cfg.badge)}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), cfg.duration);
}

// 车辆进场停稳时与特殊车技能特效联动（不常驻糊车，只在停稳瞬间或技能触发时帅气亮相）
const MODEL_TO_VFX: Readonly<Record<string, { type: SpecialSkillVfxType; arriveBadge: string }>> = {
  sp01: { type: 'drift', arriveBadge: '🌀 漂移入库！' },
  sp02: { type: 'armor', arriveBadge: '🛡️ 30m 武装免贴护航！' },
  sp03: { type: 'music', arriveBadge: '🔊 广场舞音响就位！' },
  sp04: { type: 'wedding', arriveBadge: '🍬 林肯婚车到场！' },
  sp05: { type: 'stealth', arriveBadge: '🛸 光学迷彩启动！' },
  sp06: { type: 'stink', arriveBadge: '🗑️ 垃圾车进场预热！' }
};

if (typeof window !== 'undefined') {
  window.addEventListener('park:special-arrived', (ev: Event) => {
    const detail = (ev as CustomEvent<{ modelId?: string; slotIndex?: number }>).detail;
    const mapped = detail?.modelId ? MODEL_TO_VFX[detail.modelId] : undefined;
    if (mapped) playSpecialSkillFx(mapped.type, detail.slotIndex, mapped.arriveBadge);
  });
  (window as unknown as Record<string, unknown>).__parkVfx = {
    playShieldBurst,
    playFireworksAndRedPackets,
    showCarReveal,
    showCardReveal,
    playSpecialSkill: playSpecialSkillFx
  };
}
