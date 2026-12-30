'use strict';

// Помехи повреждённых панелей, как в горе из The Witness. Они ложатся
// поверх готовой картинки и правил не меняют. Всё зависит только от
// уровня и времени t (мс), поэтому кадр всегда можно повторить.
(function (LG) {
  const { SIGN_COLORS, mulberry32, clamp } = LG.core;

  const TAU = Math.PI * 2;
  const GLITCH_FRAME = 90; // как часто меняется рисунок сбоя
  const GLITCH_CYCLE = 3600;
  const GLITCH_BURST = 900; // сильный сбой в начале каждого цикла
  const SHUFFLE_CYCLE = 3200;
  const SHUFFLE_FADE = 550; // цвета уходят в серый и возвращаются другими
  const SHUFFLE_POOL = ['blue', 'pink', 'yellow', 'white'];
  const FADE_CYCLE = 6400;

  const SPLIT_CYCLE = 11000;
  // Вторая палитра: цвета не пересекаются с первой, чтобы не путать.
  const SECOND_PALETTE = {
    panel: '#ff5a48',
    line: '#8ff0c0',
    signs: { black: '#15161a', white: '#d79bff', blue: '#3fdc78', pink: '#ff9a2e', yellow: '#5a74ff' },
  };

  let copy = null; // холст с копией кадра для сдвигов

  function seedOf(level) {
    let hash = 7;
    for (const char of String(level.id)) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    return hash;
  }

  const smooth = (value) => {
    const t = clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  };

  function mix(from, to, amount) {
    const parse = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const a = parse(from);
    const b = parse(to);
    return `rgb(${a.map((channel, i) => Math.round(channel + (b[i] - channel) * amount)).join(', ')})`;
  }

  /**
   * Цвета знаков в момент t. При перемешке они меняются местами, но
   * одинаковые знаки всегда остаются одинаковыми, а разные — разными.
   */
  function colorsAt(level, t) {
    if (level.effect !== 'shuffle' || t === undefined) return SIGN_COLORS;
    const turn = Math.floor(t / SHUFFLE_CYCLE);
    const phase = t % SHUFFLE_CYCLE;
    const grey = 1 - smooth(Math.min(phase, SHUFFLE_CYCLE - phase) / SHUFFLE_FADE);
    const colors = { ...SIGN_COLORS };
    SHUFFLE_POOL.forEach((name, i) => {
      const shown = SHUFFLE_POOL[(i + turn) % SHUFFLE_POOL.length];
      colors[name] = mix(SIGN_COLORS[shown], '#9a9a9a', grey);
    });
    return colors;
  }

  /** Копия того, что уже нарисовано. */
  function snapshot(ctx) {
    if (!copy) copy = document.createElement('canvas');
    copy.width = ctx.canvas.width;
    copy.height = ctx.canvas.height;
    copy.getContext('2d').drawImage(ctx.canvas, 0, 0);
    return copy;
  }

  // screen — { x, y, size } экрана внутри рамки, step — сторона клетки.

  function glitch(ctx, screen, step, level, t) {
    const source = snapshot(ctx);
    const scale = source.width / (screen.full || 1);
    const burst = t % GLITCH_CYCLE < GLITCH_BURST;
    const rng = mulberry32(seedOf(level) + Math.floor(t / GLITCH_FRAME));
    const slice = (y, height, dx, dy) =>
      ctx.drawImage(
        source,
        screen.x * scale, y * scale, screen.size * scale, height * scale,
        screen.x + dx, y + dy, screen.size, height
      );
    if (burst) {
      // Картинка съезжает вниз и заходит сверху, как при потере синхронизации.
      const roll = screen.size * 0.22 * Math.sin(((t % GLITCH_CYCLE) / GLITCH_BURST) * Math.PI);
      slice(screen.y, screen.size - roll, 0, roll);
      slice(screen.y + screen.size - roll, roll, 0, roll - screen.size);
      // Второй, сдвинутый контур изображения.
      ctx.globalAlpha = 0.3;
      slice(screen.y, screen.size, step * 0.14, 0);
      ctx.globalAlpha = 1;
    }
    for (let i = 0; i < (burst ? 9 : 2); i++) {
      const height = step * (0.08 + rng() * (burst ? 0.5 : 0.2));
      const y = screen.y + rng() * (screen.size - height);
      slice(y, height, (rng() - 0.5) * step * (burst ? 1.3 : 0.35), 0);
      if (rng() < 0.35) {
        ctx.fillStyle = ['rgba(95, 255, 226, .25)', 'rgba(255, 70, 150, .25)'][i % 2];
        ctx.fillRect(screen.x, y, screen.size, height);
      }
    }
    // Выбитые столбцы стоят на месте всегда.
    const fixed = mulberry32(seedOf(level));
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = ['rgba(95, 255, 226, .75)', 'rgba(255, 70, 150, .75)', 'rgba(10, 11, 15, .85)'][i];
      ctx.fillRect(screen.x + fixed() * screen.size, screen.y, Math.max(1, step * 0.03 * (i + 1)), screen.size);
    }
  }

  function burnt(ctx, screen, step, level) {
    // Краска выцвела: контраст всей панели падает.
    ctx.fillStyle = 'rgba(196, 180, 150, .42)';
    ctx.fillRect(screen.x, screen.y, screen.size, screen.size);
    const rng = mulberry32(seedOf(level));
    const signs = LG.core.SIGN_KINDS.flatMap((kind) => level[kind] || []);
    const spot = (x, y, radius, alpha) => {
      const stain = ctx.createRadialGradient(x, y, radius * 0.15, x, y, radius);
      stain.addColorStop(0, `rgba(17, 12, 9, ${alpha})`);
      stain.addColorStop(0.6, `rgba(30, 20, 13, ${alpha * 0.92})`);
      stain.addColorStop(0.82, `rgba(84, 52, 26, ${alpha * 0.55})`);
      stain.addColorStop(1, 'rgba(110, 72, 36, 0)');
      ctx.fillStyle = stain;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
      ctx.fill();
    };
    // Подпалины закрывают часть знаков: их видно, но надо присмотреться.
    signs.forEach((sign, i) => {
      if (i % 2) return;
      const x = screen.pad + (sign.cell[0] + 0.35 + rng() * 0.3) * step;
      const y = screen.pad + (sign.cell[1] + 0.35 + rng() * 0.3) * step;
      spot(x, y, step * (0.75 + rng() * 0.4), 0.84);
    });
    for (let i = 0; i < 16; i++) {
      spot(screen.x + rng() * screen.size, screen.y + rng() * screen.size, step * (0.06 + rng() * 0.22), 0.7);
    }
  }

  function fade(ctx, screen, step, level, t) {
    // Экран плавно гаснет и загорается, без резких вспышек.
    const phase = t % FADE_CYCLE;
    const dark = smooth((phase - 2200) / 900) - smooth((phase - 5500) / 900);
    ctx.fillStyle = `rgba(8, 9, 12, ${0.96 * dark})`;
    ctx.fillRect(screen.x, screen.y, screen.size, screen.size);
  }

  function stripes(ctx, screen, step, level, t) {
    ctx.fillStyle = 'rgba(8, 9, 12, .16)';
    for (let y = 0; y < screen.size; y += 4) ctx.fillRect(screen.x, screen.y + y, screen.size, 1.5);
    ctx.fillStyle = 'rgba(8, 9, 12, .94)';
    const bar = (from, speed, height) => {
      const span = screen.size + height;
      const y = (((from * span + (t / 1000) * speed * step) % span) + span) % span;
      ctx.fillRect(screen.x, screen.y + y - height, screen.size, height);
    };
    bar(0.1, 0.7, step * 0.75);
    bar(0.5, 0.45, step * 0.5);
    bar(0.75, -0.35, step * 0.6);
    // Чёрные пятна медленно ходят по кругу.
    const rng = mulberry32(seedOf(level));
    for (let i = 0; i < 3; i++) {
      const angle = (t / 9000) * TAU + rng() * TAU;
      const radius = screen.size * (0.15 + rng() * 0.25);
      ctx.beginPath();
      ctx.arc(
        screen.x + screen.size / 2 + Math.cos(angle) * radius,
        screen.y + screen.size / 2 + Math.sin(angle) * radius,
        step * 0.4, 0, TAU
      );
      ctx.fill();
    }
  }

  function leds(ctx, screen, step, level, t) {
    // Картинка в негативе и в одном цвете: светятся клетки, а не дорожки.
    const area = [screen.x, screen.y, screen.size, screen.size];
    ctx.globalCompositeOperation = 'difference';
    ctx.fillStyle = '#fff';
    ctx.fillRect(...area);
    ctx.globalCompositeOperation = 'multiply';
    const power = 0.82 + 0.18 * Math.sin(t / 1300);
    ctx.fillStyle = `rgb(${[40, 205, 75].map((channel) => Math.round(channel * power)).join(', ')})`;
    ctx.fillRect(...area);
    // Чёрная сетка между светодиодами.
    ctx.globalCompositeOperation = 'source-over';
    const pitch = Math.max(3, step / 16);
    ctx.strokeStyle = 'rgba(3, 6, 4, .8)';
    ctx.lineWidth = pitch * 0.45;
    ctx.beginPath();
    for (let at = 0; at <= screen.size; at += pitch) {
      ctx.moveTo(screen.x + at, screen.y);
      ctx.lineTo(screen.x + at, screen.y + screen.size);
      ctx.moveTo(screen.x, screen.y + at);
      ctx.lineTo(screen.x + screen.size, screen.y + at);
    }
    ctx.stroke();
  }

  function flare(ctx, screen, step, level, t) {
    // Белая решётка медленно ползёт и открывает разные части панели.
    const pitch = step * 0.62;
    const band = pitch * 0.42;
    const dx = ((t / 1000) * step * 0.13) % pitch;
    const dy = ((t / 1000) * step * 0.09) % pitch;
    ctx.fillStyle = 'rgba(255, 255, 255, .1)';
    ctx.fillRect(screen.x, screen.y, screen.size, screen.size);
    ctx.fillStyle = 'rgba(250, 255, 252, .82)';
    ctx.shadowColor = 'rgba(255, 255, 255, .7)';
    ctx.shadowBlur = step * 0.08;
    ctx.beginPath();
    for (let at = -pitch; at < screen.size + pitch; at += pitch) {
      ctx.rect(screen.x + at + dx, screen.y - pitch, band, screen.size + pitch * 2);
      ctx.rect(screen.x - pitch, screen.y + at + dy, screen.size + pitch * 2, band);
    }
    ctx.fill();
  }

  const PAINT = { glitch, burnt, fade, stripes, leds, flare };

  // ---------- две палитры ----------

  /**
   * Обводит часть экрана со второй палитрой. Граница с рваным краем ходит
   * от края до края, поэтому каждый знак видно в обеих палитрах. Пустой
   * ответ — у уровня одна палитра.
   */
  function secondPalette(ctx, screen, step, level, t) {
    if (level.effect !== 'split') return null;
    const edge = screen.x + screen.size * (0.5 + 0.62 * Math.sin((t / SPLIT_CYCLE) * TAU));
    const rng = mulberry32(seedOf(level) + Math.floor(t / 130));
    const row = Math.max(2, step * 0.05);
    const right = screen.x + screen.size;
    ctx.beginPath();
    ctx.moveTo(right, screen.y);
    for (let y = 0; y < screen.size; y += row) {
      const x = clamp(edge + (rng() ** 3) * step * 0.45, screen.x, right);
      ctx.lineTo(x, screen.y + y);
      ctx.lineTo(x, screen.y + Math.min(screen.size, y + row));
    }
    ctx.lineTo(right, screen.y + screen.size);
    ctx.closePath();
    return SECOND_PALETTE;
  }

  // ---------- сдвинутая и повёрнутая картинка ----------

  /**
   * Как показана картинка: точка доски focus стоит в центре экрана, вокруг
   * неё всё повёрнуто на angle и увеличено в zoom раз. То, что ушло за один
   * край, видно у другого. null — картинка на месте.
   */
  function viewAt(level, t, focus) {
    if (level.effect === 'scroll') return { focus, angle: 0, zoom: 1 };
    if (level.effect !== 'tilt') return null;
    // Повёрнутая картинка чуть меньше, чтобы панель была видна целиком.
    const side = seedOf(level) % 2 ? 1 : -1;
    return { focus, angle: side * (0.34 + 0.06 * Math.sin(t / 2600)), zoom: 0.78 };
  }

  /** Смещение на экране → смещение на доске. */
  function turnBack(view, dx, dy) {
    const cos = Math.cos(view.angle) / view.zoom;
    const sin = Math.sin(view.angle) / view.zoom;
    return [dx * cos + dy * sin, dy * cos - dx * sin];
  }

  /** Точка на экране → точка доски под ней. */
  function toBoard(view, screen, point) {
    const middle = screen.x + screen.size / 2;
    const [dx, dy] = turnBack(view, point.x - middle, point.y - middle);
    const wrap = (value) => screen.x + ((((value - screen.x) % screen.size) + screen.size) % screen.size);
    return { x: wrap(view.focus[0] + dx), y: wrap(view.focus[1] + dy) };
  }

  /** Перерисовывает готовый экран так, как задаёт view. */
  function applyView(ctx, screen, view) {
    const source = snapshot(ctx);
    const scale = source.width / screen.full;
    const { x, y, size } = screen;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, size, size);
    ctx.clip();
    ctx.translate(x + size / 2, y + size / 2);
    ctx.rotate(view.angle);
    ctx.scale(view.zoom, view.zoom);
    ctx.translate(-view.focus[0], -view.focus[1]);
    for (let row = -2; row <= 2; row++) {
      for (let column = -2; column <= 2; column++) {
        // Копии чуть перекрываются, чтобы на стыке не было щели.
        ctx.drawImage(
          source,
          x * scale, y * scale, size * scale, size * scale,
          x + column * size, y + row * size, size + 0.7, size + 0.7
        );
      }
    }
    ctx.restore();
  }

  /** Рисует помехи уровня поверх экрана панели. */
  function apply(ctx, screen, step, level, t) {
    const paint = PAINT[level.effect];
    if (!paint) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(screen.x, screen.y, screen.size, screen.size);
    ctx.clip();
    paint(ctx, screen, step, level, t);
    ctx.restore();
  }

  LG.effects = { apply, colorsAt, secondPalette, viewAt, turnBack, toBoard, applyView };
})(window.LineGarden);
