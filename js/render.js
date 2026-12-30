'use strict';

// Геометрия панели и отрисовка на canvas. Состояние игры сюда не
// попадает: всё нужное приходит параметрами drawBoard().
(function (LG) {
  const { clamp, key, edgeKey, onBorder, SIGN_COLORS } = LG.core;
  const { breakSet, normalizeCells, twinLevel, mirrorPoint, lineColors } = LG.rules;

  const TAU = Math.PI * 2;
  const DEFAULT_COLOR = '#23b5d3';
  const SCREEN_INK = '#f8f4e9';
  const SCREEN_DOT = '#15161a';
  const SCREEN_BEZEL = 'rgba(12, 12, 15, .82)';
  const ERROR_RED = '#e2483d';
  const DARK_BASE = '#101217'; // к чему темнеет цвет тёмной панели
  const HOLLOW_INK = '#8fd3ff';
  const TILT = -Math.PI / 11; // наклон фигуры, которую можно вращать
  // Линии зеркальной панели, если на ней есть цветные точки.
  const LINE_COLORS = { blue: '#3d97ff', yellow: '#ffc72e' };

  // ---------- геометрия ----------

  function geometry(size, n) {
    // Панель держится у края холста, а сетка отступает от экрана,
    // чтобы вокруг линий было примерно вдвое больше воздуха.
    const frameInset = size * 0.045;
    const bezelRatio = 0.14;
    const gapRatio = 0.52;
    const step =
      (size - frameInset * 2) / (n - 1 + (bezelRatio + gapRatio) * 2);
    const pad = frameInset + (bezelRatio + gapRatio) * step;
    const inner = step * (n - 1);
    const track = Math.max(3, step * 0.28);
    const px = (point) => [pad + point[0] * step, pad + point[1] * step];
    return {
      size,
      pad,
      inner,
      step,
      px,
      frameInset,
      // Рамка и её углы одинаковы у панелей любого размера.
      bezel: Math.max(3, size * 0.02), // тёмная рамка экрана
      radius: size * 0.042, // внешний угол рамки
      // Линия ложится ровно на дорожку, а шарик — ровно на линию.
      track,
      line: track,
      ball: track / 2, // радиус шарика
      start: Math.max(6, step * 0.33), // радиус круга входа
    };
  }

  /** Геометрия панели n × n на конкретном canvas. */
  const boardGeometry = (canvas, n) => geometry(canvas.getBoundingClientRect().width, n);

  /** Положение указателя внутри canvas в пикселях. */
  function canvasPoint(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /** Положение указателя в клетках сетки. */
  function gridPoint(event, canvas, n) {
    const g = boardGeometry(canvas, n);
    const point = canvasPoint(event, canvas);
    return { x: (point.x - g.pad) / g.step, y: (point.y - g.pad) / g.step };
  }

  /** Узел под указателем или null. */
  function nodeAt(event, canvas, n) {
    const { x, y } = gridPoint(event, canvas, n);
    const node = [Math.round(x), Math.round(y)];
    if (node[0] < 0 || node[1] < 0 || node[0] >= n || node[1] >= n) return null;
    return Math.hypot(x - node[0], y - node[1]) > 0.58 ? null : node;
  }

  /** Клетка под указателем или null. */
  function cellAt(event, canvas, n) {
    const { x, y } = gridPoint(event, canvas, n);
    if (x < 0 || y < 0 || x >= n - 1 || y >= n - 1) return null;
    return [Math.floor(x), Math.floor(y)];
  }

  /** Ребро под указателем в виде [x1, y1, x2, y2] или null. */
  function edgeAt(event, canvas, n) {
    const cell = cellAt(event, canvas, n);
    if (!cell) return null;
    const { x, y } = gridPoint(event, canvas, n);
    const [cx, cy] = cell;
    const sides = [
      { gap: x - cx, edge: [cx, cy, cx, cy + 1] },
      { gap: cx + 1 - x, edge: [cx + 1, cy, cx + 1, cy + 1] },
      { gap: y - cy, edge: [cx, cy, cx + 1, cy] },
      { gap: cy + 1 - y, edge: [cx, cy + 1, cx + 1, cy + 1] },
    ].sort((a, b) => a.gap - b.gap);
    return sides[0].gap > 0.42 ? null : sides[0].edge;
  }

  /** Место точки под указателем: узел или середина ребра. */
  function hexAt(event, canvas, n) {
    const { x, y } = gridPoint(event, canvas, n);
    let at = [Math.round(x * 2) / 2, Math.round(y * 2) / 2];
    // Середина клетки не годится: берём ближайшее ребро.
    if (at.every((v) => !Number.isInteger(v))) {
      const nearX = Math.abs(x - Math.round(x));
      const nearY = Math.abs(y - Math.round(y));
      at = nearX < nearY ? [Math.round(x), at[1]] : [at[0], Math.round(y)];
    }
    return at.every((v) => v >= 0 && v <= n - 1) ? at : null;
  }

  function panelFrame(g) {
    const x = g.frameInset;
    const y = g.frameInset;
    const size = g.size - x * 2;
    return { x, y, size, radius: g.radius };
  }

  /** Светящаяся часть панели без рамки. full — ширина всего холста. */
  function screenArea(g) {
    const frame = panelFrame(g);
    return { x: frame.x + g.bezel, y: frame.y + g.bezel, size: frame.size - g.bezel * 2, pad: g.pad, full: g.size };
  }

  function endDirection(level) {
    const n = level.n;
    const [ex, ey] = level.end;
    // Направление подхода к выходу фиксировано решением уровня. Выход —
    // монолитная часть терминала: он не должен поворачиваться вслед за
    // тем, как игрок ведёт линию.
    let incoming = null;
    if (level.solution && level.solution.length >= 2) {
      const a = level.solution[level.solution.length - 2];
      const b = level.solution[level.solution.length - 1];
      incoming = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    }
    // Выход всегда смотрит наружу от терминала. В углу наружу ведут две
    // стороны — выбираем ту, с которой линия подходит к выходу, иначе
    // полоса окажется сбоку и шарик покатится не туда.
    const outward = [];
    if (ex === 0) outward.push([-1, 0]);
    if (ex === n - 1) outward.push([1, 0]);
    if (ey === 0) outward.push([0, -1]);
    if (ey === n - 1) outward.push([0, 1]);
    if (outward.length) {
      if (incoming) {
        for (const dir of outward) {
          if (dir[0] === incoming[0] && dir[1] === incoming[1]) return dir;
        }
        const horizontal = outward.find((dir) => dir[1] === 0);
        const vertical = outward.find((dir) => dir[0] === 0);
        if (incoming[0] !== 0 && horizontal) return horizontal;
        if (incoming[1] !== 0 && vertical) return vertical;
      }
      return outward[0];
    }
    if (incoming) return incoming;
    return [0, 1];
  }

  function exitGeometry(g, level) {
    const [dx, dy] = endDirection(level);
    const [x, y] = g.px(level.end);
    // Выход — обычная белая дорожка: та же толщина, что у сетки.
    const width = g.track;
    let length = g.step * 0.4;
    if (onBorder(level.end, level.n)) {
      // Дорожка доходит до края экрана, но не заходит в безель терминала.
      const frame = panelFrame(g);
      const reach = g.pad - (frame.x + g.bezel);
      length = Math.max(length, reach - g.step * 0.03);
    }
    return {
      x,
      y,
      dx,
      dy,
      width,
      length,
      segment: Math.max(1, length - width / 2),
    };
  }

  /** Конец линии внутри выхода, в пикселях холста. */
  function exitTip(canvas, level) {
    const bar = exitGeometry(boardGeometry(canvas, level.n), level);
    return [bar.x + bar.dx * bar.segment, bar.y + bar.dy * bar.segment];
  }

  // ---------- цвет ----------

  function parseHex(hex) {
    const value = parseInt(String(hex).slice(1), 16);
    return [value >> 16, (value >> 8) & 255, value & 255];
  }

  const hexToRgba = (hex, alpha) => `rgba(${parseHex(hex).join(', ')}, ${alpha})`;

  function mixHex(from, to, amount) {
    const a = parseHex(from);
    const b = parseHex(to);
    const t = clamp(amount, 0, 1);
    return `rgb(${a.map((channel, i) => Math.round(channel * (1 - t) + b[i] * t)).join(', ')})`;
  }

  /**
   * Тёмная ли панель: на ней линия белая, а дорожки приглушены. Так всегда
   * выглядят панели с цветными линиями, иначе жёлтая терялась бы на светлой
   * дорожке. Матрица показывает негатив, поэтому ей нужна светлая.
   */
  function isDark(level) {
    if (level.effect === 'leds') return false;
    const coloredLines = level.mirror && (level.hexes || []).some((hex) => hex.color);
    return Boolean(level.dark || coloredLines || level.effect === 'split');
  }

  /** Цвета панели: экран, дорожки, клетки, линия и шарик. */
  function tones(level) {
    const color = level.color || DEFAULT_COLOR;
    if (isDark(level)) {
      return {
        screen: mixHex(color, DARK_BASE, 0.72),
        track: mixHex(color, DARK_BASE, 0.4),
        tile: 'rgba(8, 9, 13, .62)',
        line: SCREEN_INK,
        ball: 'rgba(21, 22, 26, .4)',
      };
    }
    return {
      screen: color,
      track: mixHex(SCREEN_INK, color, 0.1),
      tile: 'rgba(10, 11, 15, .42)',
      line: SCREEN_DOT,
      ball: 'rgba(255, 255, 255, .5)',
    };
  }

  // ---------- панель ----------

  function canvasContext(canvas) {
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, rect.width || canvas.clientWidth || 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const pixelSize = Math.max(1, Math.round(cssWidth * dpr));
    if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
      canvas.width = pixelSize;
      canvas.height = pixelSize;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssWidth);
    return { ctx, size: cssWidth };
  }

  function roundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  // seamless — экран без скруглений и кромки: его края стыкуются друг с другом.
  function drawPanel(ctx, g, level, seamless) {
    const color = level.color || DEFAULT_COLOR;
    const tone = tones(level);
    const frame = panelFrame(g);
    const bezel = g.bezel;

    // Внешнее свечение и тёмный безель вокруг экрана.
    ctx.save();
    ctx.shadowColor = hexToRgba(color, 0.5);
    // Свечение гаснет до края холста, иначе оно обрезается квадратом.
    ctx.shadowBlur = Math.min(g.step * 0.9, g.frameInset);
    roundedRectPath(ctx, frame.x, frame.y, frame.size, frame.size, frame.radius);
    ctx.fillStyle = SCREEN_BEZEL;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, frame.x, frame.y, frame.size, frame.size, frame.radius);
    ctx.fillStyle = SCREEN_BEZEL;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, .08)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // Сам экран — цельный прямоугольник с четырьмя закруглёнными углами.
    const inset = bezel;
    const screenX = frame.x + inset;
    const screenY = frame.y + inset;
    const screenSize = frame.size - inset * 2;
    const screenRadius = seamless ? 0 : Math.max(2, frame.radius - inset);
    roundedRectPath(ctx, screenX, screenY, screenSize, screenSize, screenRadius);
    ctx.fillStyle = tone.screen;
    ctx.fill();

    ctx.save();
    roundedRectPath(ctx, screenX, screenY, screenSize, screenSize, screenRadius);
    ctx.clip();

    const [cx, cy] = g.px([(level.n - 1) / 2, (level.n - 1) / 2]);
    const glow = ctx.createRadialGradient(
      cx - g.inner * 0.18,
      cy - g.inner * 0.18,
      g.step * 0.25,
      cx,
      cy,
      g.inner * 0.82
    );
    glow.addColorStop(0, 'rgba(255, 255, 255, .05)');
    glow.addColorStop(0.45, 'rgba(255, 255, 255, .01)');
    glow.addColorStop(0.8, 'rgba(0, 0, 0, .08)');
    glow.addColorStop(1, 'rgba(0, 0, 0, .24)');
    ctx.fillStyle = glow;
    ctx.fillRect(screenX, screenY, screenSize, screenSize);

    // Сетка: белые полосы-дорожки с лёгким оттенком цвета панели.
    // Плитки и тёмные разрывы рисуются первыми, а белые полосы перекрывают
    // их края — так не остаётся щелей на стыках.
    const breaks = breakSet(level);
    const edges = [];
    for (let y = 1; y < level.n - 1; y++) {
      for (let x = 0; x < level.n - 1; x++) {
        edges.push([[x, y], [x + 1, y]]);
      }
    }
    for (let x = 1; x < level.n - 1; x++) {
      for (let y = 0; y < level.n - 1; y++) {
        edges.push([[x, y], [x, y + 1]]);
      }
    }
    const isBroken = (a, b) => breaks.has(edgeKey(a, b));

    // Тёмный слой: плитки и зазоры разрывов — одна фигура и одна заливка.
    // Так на стыке плитки с разрывом нет ни светлой щели, ни более тёмной
    // полосы от второго полупрозрачного слоя.
    const tileInset = g.step * 0.12;
    const tileSize = g.step - tileInset * 2;
    const seamOverlap = 0.5;
    ctx.save();
    ctx.fillStyle = tone.tile;
    ctx.beginPath();
    for (let y = 0; y < level.n - 1; y++) {
      for (let x = 0; x < level.n - 1; x++) {
        const [px, py] = g.px([x, y]);
        ctx.rect(px + tileInset, py + tileInset, tileSize, tileSize);
      }
    }
    for (const [a, b] of edges) {
      if (!isBroken(a, b)) continue;
      const [ax, ay] = g.px(a);
      const [bx, by] = g.px(b);
      if (ay === by) {
        ctx.rect(
          Math.min(ax, bx),
          ay - tileInset - seamOverlap,
          Math.abs(bx - ax),
          tileInset * 2 + seamOverlap * 2
        );
      } else {
        ctx.rect(
          ax - tileInset - seamOverlap,
          Math.min(ay, by),
          tileInset * 2 + seamOverlap * 2,
          Math.abs(by - ay)
        );
      }
    }
    ctx.fill();
    ctx.restore();

    // Все дорожки с внешним контуром — одна фигура. Углы и концы у неё
    // скруглены так же, как у линии игрока, поэтому линия ложится ровно.
    const last = level.n - 1;
    ctx.save();
    ctx.strokeStyle = tone.track;
    ctx.lineWidth = g.track;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    [[0, 0], [last, 0], [last, last], [0, last]].forEach((corner) => ctx.lineTo(...g.px(corner)));
    ctx.closePath();
    for (const [a, b] of edges) {
      if (isBroken(a, b)) continue;
      ctx.moveTo(...g.px(a));
      ctx.lineTo(...g.px(b));
    }
    ctx.stroke();
    ctx.restore();

    // Внутренняя световая рамка.
    const rim = g.size * 0.007;
    roundedRectPath(
      ctx,
      screenX + rim,
      screenY + rim,
      screenSize - rim * 2,
      screenSize - rim * 2,
      Math.max(1, screenRadius - rim)
    );
    ctx.strokeStyle = 'rgba(255, 255, 255, .08)';
    ctx.lineWidth = Math.max(1, g.step * 0.02);
    if (!seamless) ctx.stroke();

    ctx.restore();
  }

  // ---------- линия и шарик ----------

  function strokePath(ctx, g, path, color, width, tip) {
    const points = path.map((node) => g.px(node));
    if (tip) points.push(tip);
    if (points.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  /** Линия игрока. glow от 0 до 1 — сила красной вспышки при ошибке. */
  function drawPath(ctx, g, path, glow, tip, ink) {
    ctx.save();
    if (glow > 0) {
      ctx.shadowColor = hexToRgba(ERROR_RED, 0.2 + 0.45 * glow);
      ctx.shadowBlur = g.step * (0.12 + 0.2 * glow);
    }
    const color = glow > 0 ? mixHex(ink, ERROR_RED, glow) : ink;
    strokePath(ctx, g, path, color, g.line, tip);
    // Круг входа — часть линии: он закрашивается вместе с ней.
    if (path.length) fillCircle(ctx, g.px(path[0]), g.start, color);
    ctx.restore();
  }

  function fillCircle(ctx, [x, y], radius, ink) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fillStyle = ink;
    ctx.fill();
  }

  /** Полупрозрачный шарик на конце линии — без обводки и тени. */
  const drawBall = (ctx, g, point, color) => fillCircle(ctx, point, g.ball, color);

  function drawExit(ctx, g, level) {
    if (!level.end) return;
    const bar = exitGeometry(g, level);
    ctx.save();
    // Тот же цвет и толщина, что у белых дорожек сетки.
    ctx.strokeStyle = tones(level).track;
    ctx.lineWidth = bar.width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bar.x, bar.y);
    ctx.lineTo(bar.x + bar.dx * bar.segment, bar.y + bar.dy * bar.segment);
    ctx.stroke();
    ctx.restore();
  }

  /** Вход — большой круг того же цвета, что дорожки. */
  function drawStart(ctx, g, level) {
    if (level.start) fillCircle(ctx, g.px(level.start), g.start, tones(level).track);
  }

  // ---------- знаки ----------

  /** Шестиугольные точки на дорожках. */
  function drawHexes(ctx, g, hexes) {
    const radius = g.track * 0.47;
    for (const hex of hexes || []) {
      const [x, y] = g.px(hex.at);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) ctx.lineTo(x + Math.cos((i * TAU) / 6) * radius, y + Math.sin((i * TAU) / 6) * radius);
      ctx.closePath();
      ctx.fillStyle = LINE_COLORS[hex.color] || SCREEN_DOT;
      ctx.fill();
      if (!hex.color) continue;
      ctx.strokeStyle = SCREEN_DOT;
      ctx.lineWidth = Math.max(1, g.step * 0.025);
      ctx.stroke();
    }
  }

  function drawDots(ctx, g, level, colors) {
    const size = g.step * 0.3;
    // Квадраты знака «КВАДРАТЫ» скруглены, чтобы не путаться с клетками.
    const radius = Math.max(1.5, size * 0.26);
    for (const dot of level.dots || []) {
      const [x, y] = g.px([dot.cell[0] + 0.5, dot.cell[1] + 0.5]);
      const left = x - size / 2;
      const top = y - size / 2;
      roundedRectPath(ctx, left, top, size, size, radius);
      if (dot.color !== 'black') {
        ctx.fillStyle = colors[dot.color] || SCREEN_INK;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, .35)';
        ctx.lineWidth = Math.max(1, g.step * 0.03);
        ctx.stroke();
      } else {
        ctx.fillStyle = SCREEN_DOT;
        ctx.fill();
        ctx.strokeStyle = 'rgba(248, 244, 233, .8)';
        ctx.lineWidth = Math.max(1.5, g.step * 0.035);
        ctx.stroke();
      }
    }
  }

  function drawTriangles(ctx, g, level) {
    for (const triangle of level.triangles || []) {
      const count = clamp(triangle.count, 1, 3);
      const [cx, cy] = g.px([triangle.cell[0] + 0.5, triangle.cell[1] + 0.5]);
      const size = g.step * 0.18;
      const gap = g.step * 0.06;
      const total = count * size + (count - 1) * gap;
      ctx.fillStyle = SCREEN_INK;
      for (let i = 0; i < count; i++) {
        const left = cx - total / 2 + i * (size + gap);
        ctx.beginPath();
        ctx.moveTo(left + size / 2, cy - size * 0.62);
        ctx.lineTo(left + size, cy + size * 0.55);
        ctx.lineTo(left, cy + size * 0.55);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  function drawShapes(ctx, g, level) {
    for (const shape of level.shapes || []) {
      const cells = normalizeCells(shape.cells || []);
      if (!cells.length) continue;
      const width = Math.max(...cells.map((cell) => cell[0])) + 1;
      const height = Math.max(...cells.map((cell) => cell[1])) + 1;
      const span = g.step * 0.58;
      const unit = span / Math.max(width, height, 2);
      const [cx, cy] = g.px([shape.cell[0] + 0.5, shape.cell[1] + 0.5]);
      const left = -(width * unit) / 2;
      const top = -(height * unit) / 2;
      ctx.save();
      ctx.translate(cx, cy);
      if (shape.tilt) ctx.rotate(TILT);
      ctx.fillStyle = SCREEN_INK;
      ctx.strokeStyle = HOLLOW_INK;
      const gap = Math.max(1, unit * 0.14);
      // Пустая фигура — контуры клеток, обычная — сплошные клетки.
      const rim = unit * 0.2;
      ctx.lineWidth = rim;
      for (const [x, y] of cells) {
        const cell = [left + x * unit + gap / 2, top + y * unit + gap / 2, unit - gap];
        if (shape.hollow) ctx.strokeRect(cell[0] + rim / 2, cell[1] + rim / 2, cell[2] - rim, cell[2] - rim);
        else ctx.fillRect(cell[0], cell[1], cell[2], cell[2]);
      }
      ctx.restore();
    }
  }

  function starPath(ctx, cx, cy, outer, inner, points) {
    const count = points || 5;
    ctx.beginPath();
    for (let i = 0; i < count * 2; i++) {
      const radius = i % 2 === 0 ? outer : inner;
      const angle = -Math.PI / 2 + (i * Math.PI) / count;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawStars(ctx, g, level, colors) {
    const outer = g.step * 0.2;
    const inner = outer * 0.46;
    for (const star of level.stars || []) {
      const [cx, cy] = g.px([star.cell[0] + 0.5, star.cell[1] + 0.5]);
      starPath(ctx, cx, cy, outer, inner, 5);
      ctx.fillStyle = colors[star.color] || colors.blue;
      ctx.fill();
      ctx.strokeStyle = 'rgba(10, 11, 15, .6)';
      ctx.lineWidth = Math.max(1, g.step * 0.028);
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }

  function drawErasers(ctx, g, level) {
    const arm = g.step * 0.2;
    const under = Math.max(4, g.step * 0.16);
    const width = Math.max(2, g.step * 0.09);
    for (const eraser of level.erasers || []) {
      const [cx, cy] = g.px([eraser.cell[0] + 0.5, eraser.cell[1] + 0.5]);
      const y = cy - arm * 0.08;
      const path = () => {
        ctx.beginPath();
        ctx.moveTo(cx - arm * 0.72, cy - arm * 0.72);
        ctx.lineTo(cx, y);
        ctx.lineTo(cx + arm * 0.72, cy - arm * 0.72);
        ctx.moveTo(cx, y);
        ctx.lineTo(cx, cy + arm * 0.86);
      };
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      path();
      ctx.strokeStyle = 'rgba(10, 11, 15, .7)';
      ctx.lineWidth = under;
      ctx.stroke();
      path();
      ctx.strokeStyle = SCREEN_INK;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawSigns(ctx, g, level, colors = SIGN_COLORS) {
    drawShapes(ctx, g, level);
    drawDots(ctx, g, level, colors);
    drawTriangles(ctx, g, level);
    drawStars(ctx, g, level, colors);
    drawErasers(ctx, g, level);
  }

  let flashCanvas = null;

  /**
   * Нарушенные знаки (клетки wrong) и точки (hexes) вспыхивают вместе с линией. Их силуэты
   * рисуются на отдельном холсте, красятся в красный и ложатся поверх.
   */
  function drawWrongSigns(ctx, g, level, wrong, hexes, glow) {
    const cells = new Set(wrong.map((cell) => cell.join()));
    const only = {};
    for (const kind of LG.core.SIGN_KINDS) {
      only[kind] = (level[kind] || []).filter((sign) => cells.has(sign.cell.join()));
    }
    const { width, height } = ctx.canvas;
    if (!flashCanvas) flashCanvas = document.createElement('canvas');
    flashCanvas.width = width;
    flashCanvas.height = height;
    const layer = flashCanvas.getContext('2d');
    layer.setTransform(ctx.getTransform());
    drawSigns(layer, g, only);
    drawHexes(layer, g, hexes.map((at) => ({ at })));
    layer.setTransform(1, 0, 0, 1, 0, 0);
    layer.globalCompositeOperation = 'source-in';
    layer.fillStyle = ERROR_RED;
    layer.fillRect(0, 0, width, height);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = glow;
    ctx.shadowColor = ERROR_RED;
    ctx.shadowBlur = (width / g.size) * g.step * 0.18;
    ctx.drawImage(flashCanvas, 0, 0);
    ctx.restore();
  }

  // ---------- вся доска ----------

  /**
   * Панель с линиями и знаками. palette — { panel, line, signs }: цвет
   * экрана, линии и знаков, если они отличаются от обычных.
   */
  function drawContent(ctx, g, level, opts, palette) {
    const shown = palette.panel ? { ...level, color: palette.panel } : level;
    drawPanel(ctx, g, shown, opts.time !== undefined && Boolean(LG.effects.viewAt(level, opts.time, [0, 0])));
    // У зеркальной панели всё, что связано с линией, рисуется дважды.
    const flipPath = (path) => path.map((point) => mirrorPoint(level, point));
    const twin = level.mirror ? twinLevel(shown) : null;
    const colored = Boolean(twin) && (level.hexes || []).some((hex) => hex.color);
    const [ownColor, twinColor] = colored
      ? lineColors(level).map((name) => LINE_COLORS[name])
      : [palette.line || tones(shown).line, palette.line || tones(shown).line];

    // Выход и вход рисуются под линией: она закрашивает их собой.
    drawExit(ctx, g, shown);
    drawStart(ctx, g, shown);
    if (twin) {
      drawExit(ctx, g, twin);
      drawStart(ctx, g, twin);
    }
    drawHexes(ctx, g, level.hexes);

    if (opts.path) {
      const error = opts.error || 0;
      if (twin) drawPath(ctx, g, flipPath(opts.path), error, flipPixel(g, opts.tip), twinColor);
      drawPath(ctx, g, opts.path, error, opts.tip, ownColor);
    }
    drawSigns(ctx, g, level, palette.signs);
  }

  const flipPixel = (g, point) => point && [g.size - point[0], point[1]];

  /**
   * options: path, tip, error (0…1), wrong (клетки знаков), wrongHexes
   * (места точек), ball, time (мс) — включает помехи уровня,
   * focus — точка, за которой следит сдвинутая картинка (иначе вход).
   */
  function drawBoard(canvas, level, options) {
    if (!canvas || !level) return;
    const opts = options || {};
    const { ctx, size } = canvasContext(canvas);
    const g = geometry(size, level.n);
    const damaged = opts.time !== undefined && Boolean(level.effect);
    const screen = screenArea(g);

    drawContent(ctx, g, level, opts, { signs: damaged ? LG.effects.colorsAt(level, opts.time) : SIGN_COLORS });
    if (damaged) {
      ctx.save();
      const second = LG.effects.secondPalette(ctx, screen, g.step, level, opts.time);
      if (second) {
        ctx.clip();
        drawContent(ctx, g, level, opts, second);
      }
      ctx.restore();
      LG.effects.apply(ctx, screen, g.step, level, opts.time);
    }
    // Ошибка и шарик видны и сквозь помехи.
    const wrong = opts.wrong || [];
    const wrongHexes = opts.wrongHexes || [];
    if (opts.error && wrong.length + wrongHexes.length) drawWrongSigns(ctx, g, level, wrong, wrongHexes, opts.error);
    // Шарик рисуется последним — он всегда поверх линии и узлов.
    if (opts.ball) drawBall(ctx, g, opts.ball, tones(level).ball);
    if (opts.ball && level.mirror) drawBall(ctx, g, flipPixel(g, opts.ball), tones(level).ball);
    const view = damaged && LG.effects.viewAt(level, opts.time, opts.focus || g.px(level.start));
    if (view) LG.effects.applyView(ctx, screen, view);
  }

  LG.render = {
    geometry,
    boardGeometry,
    canvasPoint,
    nodeAt,
    cellAt,
    edgeAt,
    hexAt,
    panelFrame,
    screenArea,
    exitGeometry,
    exitTip,
    drawBoard,
  };
})(window.LineGarden);
