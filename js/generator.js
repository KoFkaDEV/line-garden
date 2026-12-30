'use strict';

// Генератор случайных уровней: строит маршрут, вокруг него — разрывы
// и знаки, а затем проверяет результат теми же правилами, что и игра.
(function (LG) {
  const { DIRS, SHAPES, PANEL_COLORS, key, same, adjacent, clone, onBorder, edgeKey, mulberry32, shuffle, pick } =
    LG.core;
  const { breakSet, stepOpen, mirrorPoint, computeRegions, regionOf, lineEdges, cellSidesUsed, normalizeCells, shapeMatches, evaluateLevel } =
    LG.rules;

  const TIME_LIMIT_MS = 2400;
  const MAX_ATTEMPTS = 2000;
  const LUCK_PROBES = 60; // сколько случайных линий пробуем на готовой панели
  const SOLVE_LIMIT_MS = 60;
  const MIN_DETOUR = 1.4; // во сколько раз решение длиннее прямого пути

  // Виды панелей каждой сложности, забег выбирает из них случайно.
  // length — доля узлов в маршруте, mask — доля клеток внутри панели,
  // остальные поля — сколько знаков каждого вида поставить. colors — цвета
  // квадратов, mirror — панель со второй линией.
  const COLORED = ['blue', 'pink', 'yellow'];
  const PROFILES = {
    novice: [
      { n: 4, length: 0.5, mask: 0.8, dots: 1 },
      { n: 4, length: 0.5, mask: 0.8, hexes: 2 },
      { n: 4, length: 0.5, mask: 0.8, triangles: 2 },
      { n: 5, length: 0.45, mask: 0.75, dots: 2 },
      { n: 5, length: 0.45, mask: 0.75, hexes: 3 },
      { n: 5, length: 0.45, mask: 0.75, dots: 1, triangles: 1 },
    ],
    classic: [
      { n: 5, length: 0.45, mask: 0.8, dots: 2, triangles: 1 },
      { n: 5, length: 0.45, mask: 0.8, stars: 1, triangles: 1 },
      { n: 5, length: 0.45, mask: 0.8, shapes: 1, hexes: 1 },
      { n: 6, length: 0.4, mask: 0.7, dots: 2, hexes: 1 },
      { n: 6, length: 0.42, mask: 0.75, stars: 1, dots: 1 },
      { n: 6, length: 0.42, mask: 0.75, triangles: 3, hexes: 1 },
    ],
    advanced: [
      { n: 6, length: 0.45, mask: 0.85, pairs: 1, triangles: 1 },
      { n: 6, length: 0.42, mask: 0.8, dots: 1, hexes: 2, stars: 1, colors: COLORED },
      { n: 6, length: 0.45, mask: 0.85, dots: 1, erasers: 1, triangles: 2 },
      { n: 7, length: 0.46, mask: 0.72, dots: 2, triangles: 1, stars: 1 },
      { n: 7, length: 0.45, mask: 0.8, shapes: 1, dots: 2, hexes: 2 },
      { n: 7, length: 0.24, mask: 0.85, dots: 1, hexes: 3, twinHexes: 2, mirror: true },
    ],
    master: [
      { n: 7, length: 0.45, mask: 0.85, pairs: 1, dots: 2, stars: 1 },
      { n: 7, length: 0.45, mask: 0.85, hollow: 1, triangles: 2, dots: 1 },
      { n: 7, length: 0.26, mask: 0.9, dots: 2, hexes: 4, twinHexes: 2, triangles: 1, mirror: true },
      { n: 7, length: 0.45, mask: 0.85, dots: 1, hexes: 3, stars: 1, triangles: 2, colors: COLORED },
      { n: 8, length: 0.5, mask: 0.8, dots: 2, triangles: 2, shapes: 1, stars: 1, erasers: 1 },
      { n: 8, length: 0.45, mask: 0.8, pairs: 1, triangles: 2, hexes: 3 },
    ],
  };

  // Как часто панель повреждена помехами.
  const EFFECT_CHANCE = { novice: 0, classic: 0.15, advanced: 0.4, master: 0.75 };
  // На одноцветной матрице цвета знаков не различить.
  const COLOR_SAFE = Object.keys(LG.core.EFFECTS).filter((name) => name !== 'leds');

  // ---------- маршрут и разрывы ----------

  function borderNodes(n) {
    const border = [];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (onBorder([x, y], n)) border.push([x, y]);
      }
    }
    return border;
  }

  // width — сколько столбцов доступно линии: у зеркальной панели половина.
  function randomWalkPath(n, width, start, end, minLen, rng, budget) {
    const visited = new Set([key(start)]);
    const path = [start];
    let steps = 0;
    let stopped = false;

    function onward(node) {
      let count = 0;
      for (const [dx, dy] of DIRS) {
        const nx = node[0] + dx;
        const ny = node[1] + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= n) continue;
        const k = `${nx},${ny}`;
        if (!visited.has(k)) count++;
      }
      return count;
    }

    function dfs() {
      if (stopped) return false;
      if (++steps > budget) {
        stopped = true;
        return false;
      }
      const current = path[path.length - 1];
      if (path.length >= minLen && adjacent(current, end) && !visited.has(key(end))) {
        path.push(end);
        return true;
      }
      const moves = [];
      for (const [dx, dy] of DIRS) {
        const nx = current[0] + dx;
        const ny = current[1] + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= n) continue;
        const node = [nx, ny];
        const k = key(node);
        if (visited.has(k)) continue;
        if (same(node, end) && path.length < minLen) continue;
        moves.push(node);
      }
      shuffle(moves, rng);
      moves.sort((a, b) => onward(a) - onward(b) + (rng() - 0.5) * 0.6);
      for (const move of moves) {
        visited.add(key(move));
        path.push(move);
        if (dfs()) return true;
        path.pop();
        visited.delete(key(move));
      }
      return false;
    }

    return dfs() ? path.slice() : null;
  }

  function pathAdjacentCells(n, path) {
    const m = n - 1;
    const set = new Set();
    const add = (x, y) => {
      if (x >= 0 && y >= 0 && x < m && y < m) set.add(`${x},${y}`);
    };
    for (let i = 0; i < path.length - 1; i++) {
      const [x1, y1] = path[i];
      const [x2, y2] = path[i + 1];
      if (y1 === y2) {
        const x = Math.min(x1, x2);
        add(x, y1 - 1);
        add(x, y1);
      } else {
        const y = Math.min(y1, y2);
        add(x1 - 1, y);
        add(x1, y);
      }
    }
    return set;
  }

  function growPanel(set, n, target, rng) {
    const m = n - 1;
    while (set.size < target) {
      const frontier = [];
      for (const k of set) {
        const [x, y] = k.split(',').map(Number);
        for (const [dx, dy] of DIRS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= m || ny >= m) continue;
          const nk = `${nx},${ny}`;
          if (!set.has(nk)) frontier.push(nk);
        }
      }
      if (!frontier.length) break;
      shuffle(frontier, rng);
      set.add(frontier[0]);
    }
  }

  function makePanelMask(n, path, ratio, mirror, rng) {
    const set = pathAdjacentCells(n, path);
    const m = n - 1;
    const target = Math.max(set.size, Math.round(m * m * ratio));
    growPanel(set, n, target, rng);
    if (mirror) for (const cell of [...set].map((k) => k.split(',').map(Number))) set.add(key([m - 1 - cell[0], cell[1]]));
    return [...set]
      .map((k) => k.split(',').map(Number))
      .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  }

  function maskBoundaryBreaks(maskCells, n) {
    const mask = new Set(maskCells.map((cell) => key(cell)));
    const breaks = [];
    const seen = new Set();
    const add = (a, b) => {
      if (onBorder(a, n) && onBorder(b, n)) return;
      const edge = edgeKey(a, b);
      if (seen.has(edge)) return;
      seen.add(edge);
      breaks.push([a[0], a[1], b[0], b[1]]);
    };
    for (const cell of maskCells) {
      const [x, y] = cell;
      if (!mask.has(`${x},${y - 1}`)) add([x, y], [x + 1, y]);
      if (!mask.has(`${x},${y + 1}`)) add([x, y + 1], [x + 1, y + 1]);
      if (!mask.has(`${x - 1},${y}`)) add([x, y], [x, y + 1]);
      if (!mask.has(`${x + 1},${y}`)) add([x + 1, y], [x + 1, y + 1]);
    }
    return breaks;
  }

  // ---------- знаки ----------

  function freeCells(level, cells) {
    const used = new Set();
    for (const kind of LG.core.SIGN_KINDS) {
      for (const sign of level[kind]) used.add(key(sign.cell));
    }
    return cells.filter((cell) => !used.has(key(cell)));
  }

  /** Фигура в области, которая точно с ней совпадает. */
  function placeShape(level, info, rng) {
    const options = [];
    for (const cells of info.components) {
      const free = freeCells(level, cells);
      const shape = SHAPES.find((item) => shapeMatches(cells, item.cells));
      if (shape && free.length) options.push({ shape, free });
    }
    if (!options.length) return false;
    const { shape, free } = pick(options, rng);
    const cells = info.components[regionOf(info, free[0])];
    // Наклонённую фигуру можно вращать, прямая стоит так же, как область.
    const tilt = rng() < 0.5;
    level.shapes.push({
      cell: pick(free, rng),
      cells: tilt ? clone(shape.cells) : normalizeCells(cells),
      ...(tilt && { tilt }),
    });
    return true;
  }

  /** Две фигуры, которые вместе складываются в одну область. */
  function placeShapePair(level, info, rng) {
    const options = info.components.filter(
      (cells) => cells.length >= 4 && cells.length <= 8 && freeCells(level, cells).length >= 2
    );
    if (!options.length) return false;
    const region = pick(options, rng);
    // Первая часть растёт из случайной клетки, вторая — всё остальное.
    const size = 2 + Math.floor(rng() * (Math.min(4, region.length - 2) - 1));
    const connected = (cells, limit) => {
      const inside = new Set(cells.map(key));
      const part = [pick(cells, rng)];
      const taken = new Set(part.map(key));
      while (part.length < limit) {
        const next = part
          .flatMap(([x, y]) => DIRS.map(([dx, dy]) => [x + dx, y + dy]))
          .filter((cell) => inside.has(key(cell)) && !taken.has(key(cell)));
        if (!next.length) return null;
        part.push(pick(next, rng));
        taken.add(key(part[part.length - 1]));
      }
      return part;
    };
    const first = connected(region, size);
    const rest = region.filter((cell) => !first.some((other) => same(cell, other)));
    if (rest.length > 5 || !connected(rest, rest.length)) return false;
    const places = shuffle(freeCells(level, region), rng);
    [first, rest].forEach((cells, i) => {
      level.shapes.push({ cell: places[i], cells: normalizeCells(cells), ...(rng() < 0.4 && { tilt: true }) });
    });
    return true;
  }

  /** Фигура больше своей области и пустая, которая вычитает лишнее. */
  function placeHollow(level, info, rng) {
    const options = info.components.filter(
      (cells) => cells.length >= 2 && cells.length <= 4 && freeCells(level, cells).length >= 2
    );
    if (!options.length) return false;
    const region = pick(options, rng);
    const taken = new Set(region.map(key));
    const extra = [];
    const size = rng() < 0.5 ? 1 : 2;
    while (extra.length < size) {
      // Первая лишняя клетка касается области, вторая — первой.
      const around = (extra.length ? extra : region)
        .flatMap(([x, y]) => DIRS.map(([dx, dy]) => [x + dx, y + dy]))
        .filter((cell) => cell.every((v) => v >= 0 && v < level.n - 1) && !taken.has(key(cell)));
      if (!around.length) return false;
      const cell = pick(around, rng);
      taken.add(key(cell));
      extra.push(cell);
    }
    const [solidCell, hollowCell] = shuffle(freeCells(level, region), rng);
    level.shapes.push(
      { cell: solidCell, cells: normalizeCells([...region, ...extra]) },
      { cell: hollowCell, cells: normalizeCells(extra), hollow: true }
    );
    return true;
  }

  /** Точки на самой линии: на узлах и на рёбрах. twin — столько на отражении. */
  function placeHexes(level, rng, count, twin) {
    const line = level.solution;
    const places = [];
    for (let i = 1; i < line.length; i++) {
      places.push([(line[i - 1][0] + line[i][0]) / 2, (line[i - 1][1] + line[i][1]) / 2]);
      if (i < line.length - 1) places.push(line[i]);
    }
    const chosen = [];
    for (const at of shuffle(places, rng)) {
      if (chosen.length === count) break;
      if (chosen.every((other) => Math.abs(other[0] - at[0]) + Math.abs(other[1] - at[1]) > 1)) chosen.push(at);
    }
    chosen.forEach((at, i) => {
      if (!twin) level.hexes.push({ at });
      else if (i < twin) level.hexes.push({ at: mirrorPoint(level, at), color: 'yellow' });
      else level.hexes.push({ at, color: 'blue' });
    });
    return chosen.length === count;
  }

  /** Квадраты разных цветов, каждый цвет в своей области из самых больших. */
  function placeDots(level, info, rng, perSide, colors = ['black', 'white']) {
    if (info.components.length < colors.length) return false;
    const largest = info.components.slice().sort((a, b) => b.length - a.length);
    colors.forEach((color, side) => {
      const pool = shuffle(freeCells(level, largest[side]), rng);
      const take = perSide + (rng() > 0.55 ? 1 : 0);
      for (const cell of pool.slice(0, take)) level.dots.push({ cell, color });
    });
    return level.dots.length >= perSide * colors.length;
  }

  function placeTriangles(level, info, rng, count) {
    const pathEdges = lineEdges(level, level.solution);
    const candidates = freeCells(level, info.components.flat())
      .map((cell) => ({ cell, count: cellSidesUsed(pathEdges, cell) }))
      .filter((item) => item.count >= 1 && item.count <= 3);
    shuffle(candidates, rng);
    level.triangles.push(...candidates.slice(0, count));
    return candidates.length >= count;
  }

  function placeStars(level, info, rng, pairs) {
    for (let pair = 0; pair < pairs; pair++) {
      const options = info.components.map((cells) => freeCells(level, cells)).filter((free) => free.length >= 2);
      if (!options.length) return false;
      const color = pick(['blue', 'pink'], rng);
      for (const cell of shuffle(pick(options, rng), rng).slice(0, 2)) level.stars.push({ cell, color });
    }
    return true;
  }

  /** Звезда, которой в пару достаётся одинокий квадрат того же цвета. */
  function placeStarWithDot(level, info, rng) {
    const options = [];
    for (const dot of level.dots) {
      const cells = info.components[regionOf(info, dot.cell)];
      const mates = level.dots.filter((other) => cells.some((cell) => same(cell, other.cell)));
      const free = freeCells(level, cells);
      if (mates.length === 1 && free.length) options.push({ free, color: dot.color });
    }
    if (!options.length) return false;
    const { free, color } = pick(options, rng);
    level.stars.push({ cell: pick(free, rng), color });
    return true;
  }

  /**
   * Удалитель вместе с лишним квадратом, который он снимает. Без лишнего
   * знака удалителю нечего исправлять, и правила его не примут.
   */
  function placeEraser(level, info, rng) {
    const options = [];
    for (const dot of level.dots) {
      const free = freeCells(level, info.components[regionOf(info, dot.cell)]);
      if (free.length >= 2) options.push({ dot, free });
    }
    if (!options.length) return false;
    const { dot, free } = pick(options, rng);
    const [wrongCell, eraserCell] = shuffle(free, rng);
    level.dots.push({ cell: wrongCell, color: dot.color === 'black' ? 'white' : 'black' });
    level.erasers.push({ cell: eraserCell });
    return true;
  }

  function placeSigns(level, profile, rng) {
    const info = computeRegions(level, level.solution);
    if (profile.shapes && !placeShape(level, info, rng)) return false;
    for (let i = 0; i < (profile.pairs || 0); i++) if (!placeShapePair(level, info, rng)) return false;
    if (profile.hollow && !placeHollow(level, info, rng)) return false;
    if (profile.dots && !placeDots(level, info, rng, profile.dots, profile.colors)) return false;
    if (profile.erasers && !placeEraser(level, info, rng)) return false;
    if (profile.triangles && !placeTriangles(level, info, rng, profile.triangles)) return false;
    if (profile.stars) {
      const placed = profile.colors ? placeStarWithDot(level, info, rng) : placeStars(level, info, rng, profile.stars);
      if (!placed) return false;
    }
    if (profile.hexes && !placeHexes(level, rng, profile.hexes, profile.twinHexes)) return false;
    return true;
  }

  // ---------- отбор ----------

  /** Случайная линия до выхода или null, если она зашла в тупик. */
  function wander(level, breaks, rng) {
    const line = [level.start];
    const seen = new Set([key(level.start)]);
    while (!same(line[line.length - 1], level.end)) {
      const head = line[line.length - 1];
      const moves = DIRS.map(([dx, dy]) => [head[0] + dx, head[1] + dy]).filter(
        (next) => !seen.has(key(next)) && stepOpen(level, breaks, head, next)
      );
      if (!moves.length) return null;
      const next = pick(moves, rng);
      seen.add(key(next));
      line.push(next);
    }
    return line;
  }

  /**
   * Нужно ли над панелью думать: кратчайший путь без оглядки на знаки не
   * должен подходить, а случайная линия — почти никогда.
   */
  function isPuzzle(level, rng) {
    if (!LG.core.countSigns(level)) return true;
    const { path: direct } = LG.solver.solve({ ...level, ...LG.core.cloneSigns({}) });
    if (!direct || evaluateLevel(level, direct).valid) return false;
    const breaks = breakSet(level);
    let lucky = 0;
    for (let i = 0; i < LUCK_PROBES; i++) {
      const line = wander(level, breaks, rng);
      if (line && evaluateLevel(level, line).valid && ++lucky > 1) return false;
    }
    const best = LG.solver.solve(level, { budgetMs: SOLVE_LIMIT_MS });
    return !best.path || best.path.length >= direct.length * MIN_DETOUR;
  }

  // ---------- уровень целиком ----------

  function buildPath(profile, rng) {
    const { n } = profile;
    // На зеркальной панели линия живёт в левой половине.
    const width = profile.mirror ? Math.floor(n / 2) : n;
    const border = borderNodes(n).filter(([x]) => x < width);
    for (let attempt = 0; attempt < 10; attempt++) {
      const start = pick(border, rng);
      const end = pick(border, rng);
      if (Math.abs(start[0] - end[0]) + Math.abs(start[1] - end[1]) < width) continue;
      const path = randomWalkPath(n, width, start, end, Math.floor(n * n * profile.length), rng, 60000);
      if (path) return path;
    }
    return null;
  }

  /**
   * Случайная панель сложности или null, если собрать не удалось. Вид avoid
   * не повторяется, чтобы две панели подряд были разными.
   */
  function generateRandom(difficulty, seed, avoid) {
    const rng = mulberry32(seed ^ 0x5bd1e995);
    const variants = PROFILES[difficulty].filter((profile, index) => index !== avoid);
    for (const profile of shuffle(variants, rng)) {
      const level = buildLevel(profile, seed);
      if (!level) continue;
      level.variant = PROFILES[difficulty].indexOf(profile);
      if (rng() < EFFECT_CHANCE[difficulty]) {
        const colored = level.stars.length || level.dots.length || level.mirror;
        level.effect = pick(colored ? COLOR_SAFE : Object.keys(LG.core.EFFECTS), rng);
      }
      return level;
    }
    return null;
  }

  /**
   * Очки за панель: по одному за клетку, по десять за каждый знак, двадцать
   * за вторую линию и тридцать за помехи.
   */
  const pointsOf = (level) =>
    (level.n - 1) ** 2 + LG.core.countSigns(level) * 10 + (level.mirror ? 20 : 0) + (level.effect ? 30 : 0);

  function buildLevel(profile, seed) {
    const { n } = profile;
    const rng = mulberry32(seed);
    const deadline = performance.now() + TIME_LIMIT_MS;

    for (let attempt = 0; attempt < MAX_ATTEMPTS && performance.now() < deadline; attempt++) {
      const path = buildPath(profile, rng);
      if (!path) continue;
      const level = {
        id: `random-${seed}-${attempt}`,
        kind: 'random',
        name: 'Случайный уровень',
        tip: '',
        n,
        start: path[0],
        end: path[path.length - 1],
        breaks: maskBoundaryBreaks(makePanelMask(n, path, profile.mask, profile.mirror, rng), n),
        dots: [],
        triangles: [],
        shapes: [],
        stars: [],
        erasers: [],
        hexes: [],
        ...(profile.mirror && { mirror: true }),
        color: pick(PANEL_COLORS, rng),
        dark: rng() < 0.35,
        solution: path,
      };
      if (placeSigns(level, profile, rng) && evaluateLevel(level, path).valid && isPuzzle(level, rng)) return level;
    }
    return null;
  }

  LG.generator = { PROFILES, buildLevel, generateRandom, pointsOf, maskBoundaryBreaks };
})(window.LineGarden);
