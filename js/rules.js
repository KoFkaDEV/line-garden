'use strict';

// Правила панели: проверка линии, деление на области и знаки.
// Модуль не знает ни о DOM, ни о состоянии игры.
(function (LG) {
  const { DIRS, key, same, adjacent, edgeKey } = LG.core;

  // ---------- сетка ----------

  /** Разрывы уровня в виде множества ключей рёбер. */
  function breakSet(level) {
    const set = new Set();
    for (const item of level.breaks || []) {
      if (!Array.isArray(item) || item.length !== 4) continue;
      set.add(edgeKey([item[0], item[1]], [item[2], item[3]]));
    }
    return set;
  }

  const inGrid = (level, point) =>
    point[0] >= 0 && point[1] >= 0 && point[0] < level.n && point[1] < level.n;

  /** Рёбра линии в виде множества ключей. */
  function pathEdgeSet(path) {
    const set = new Set();
    for (let i = 1; i < path.length; i++) set.add(edgeKey(path[i - 1], path[i]));
    return set;
  }

  // ---------- отражение ----------

  // На зеркальной панели (level.mirror) вторая линия повторяет линию игрока
  // слева направо. Через ось линии не переходят, поэтому не встречаются.

  const mirrorPoint = (level, point) => [level.n - 1 - point[0], point[1]];

  /** Есть ли между соседними узлами проход для линии (и её отражения). */
  function stepOpen(level, breaks, from, to) {
    if (!inGrid(level, to) || breaks.has(edgeKey(from, to))) return false;
    if (!level.mirror) return true;
    const mirrored = mirrorPoint(level, to);
    if (same(mirrored, to) || same(mirrored, from)) return false;
    return !breaks.has(edgeKey(mirrorPoint(level, from), mirrored));
  }

  /** Тот же уровень глазами второй линии: её вход, выход и решение. */
  function twinLevel(level) {
    const turn = (point) => point && mirrorPoint(level, point);
    return {
      ...level,
      start: turn(level.start),
      end: turn(level.end),
      solution: (level.solution || []).map(turn),
      flipped: !level.flipped,
    };
  }

  /** Рёбра всех линий панели: линии игрока и её отражения. */
  function lineEdges(level, path) {
    const set = pathEdgeSet(path);
    if (!level.mirror) return set;
    for (const edge of pathEdgeSet(path.map((point) => mirrorPoint(level, point)))) set.add(edge);
    return set;
  }

  // Цвет линии игрока и её отражения — для цветных точек.
  const lineColors = (level) => (level.flipped ? ['yellow', 'blue'] : ['blue', 'yellow']);

  /** Клетка рядом с точкой. Пока точка не пройдена, все соседние — в одной области. */
  const hexCell = (level, [x, y]) => [
    Math.min(level.n - 2, Math.floor(x)),
    Math.min(level.n - 2, Math.floor(y)),
  ];

  /** Четыре стороны клетки: ключ ребра и направление к соседней клетке. */
  function cellSides([x, y]) {
    return [
      { edge: edgeKey([x + 1, y], [x + 1, y + 1]), dir: DIRS[0] },
      { edge: edgeKey([x, y], [x, y + 1]), dir: DIRS[1] },
      { edge: edgeKey([x, y + 1], [x + 1, y + 1]), dir: DIRS[2] },
      { edge: edgeKey([x, y], [x + 1, y]), dir: DIRS[3] },
    ];
  }

  const cellSidesUsed = (pathEdges, cell) =>
    cellSides(cell).filter((side) => pathEdges.has(side.edge)).length;

  /**
   * Делит клетки на области. Стена — только линия: разрыв не пускает
   * линию, но клетки по обе стороны от него остаются в одной области.
   * Возвращает список областей и номер области для каждой клетки.
   */
  function computeRegions(level, path) {
    const m = level.n - 1;
    const walls = lineEdges(level, path);
    const ids = new Map();
    const components = [];
    for (let y = 0; y < m; y++) {
      for (let x = 0; x < m; x++) {
        if (ids.has(key([x, y]))) continue;
        const id = components.length;
        const component = [];
        const queue = [[x, y]];
        ids.set(key([x, y]), id);
        while (queue.length) {
          const cell = queue.pop();
          component.push(cell);
          for (const { edge, dir } of cellSides(cell)) {
            const next = [cell[0] + dir[0], cell[1] + dir[1]];
            if (next[0] < 0 || next[1] < 0 || next[0] >= m || next[1] >= m) continue;
            if (ids.has(key(next)) || walls.has(edge)) continue;
            ids.set(key(next), id);
            queue.push(next);
          }
        }
        components.push(component);
      }
    }
    return { ids, components };
  }

  function regionOf(info, cell) {
    const id = info.ids.get(key(cell));
    return id === undefined ? -1 : id;
  }

  // ---------- фигуры ----------

  function normalizeCells(cells) {
    const minX = Math.min(...cells.map((cell) => cell[0]));
    const minY = Math.min(...cells.map((cell) => cell[1]));
    return cells
      .map(([x, y]) => [x - minX, y - minY])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }

  const cellsSignature = (cells) => normalizeCells(cells).map(key).join(';');

  /** Совпадает ли область с фигурой. Повороты разрешены, отражения — нет. */
  function shapeMatches(regionCells, shapeCells) {
    if (regionCells.length !== shapeCells.length) return false;
    const signature = cellsSignature(regionCells);
    let current = shapeCells;
    for (let i = 0; i < 4; i++) {
      if (cellsSignature(current) === signature) return true;
      current = current.map(([x, y]) => [y, -x]);
    }
    return false;
  }

  /** Все различные повороты фигуры. */
  function rotations(cells) {
    const found = new Map();
    let current = cells;
    for (let i = 0; i < 4; i++) {
      found.set(cellsSignature(current), normalizeCells(current));
      current = current.map(([x, y]) => [y, -x]);
    }
    return [...found.values()];
  }

  /**
   * Складываются ли фигуры ровно в эту область: без наложений и пустых
   * клеток. shapes — список { cells, tilt, hollow }. Прямую фигуру вращать
   * нельзя, наклонённую (tilt) можно, отражать нельзя никакую. Пустая фигура
   * (hollow) вычитает свои клетки: обычные могут выступать за область или
   * перекрываться там, где лежит пустая. m — сторона панели в клетках.
   */
  function shapesFill(regionCells, shapes, m) {
    const solid = shapes.filter((shape) => !shape.hollow);
    const hollow = shapes.filter((shape) => shape.hollow);
    const area = (list) => list.reduce((sum, shape) => sum + shape.cells.length, 0);
    const rest = area(solid) - area(hollow);
    // Если фигуры полностью гасят друг друга, область может быть любой.
    if (rest !== 0 && rest !== regionCells.length) return false;

    // Сколько фигур ещё должно накрыть каждую клетку панели.
    const need = new Map();
    for (let x = 0; x < m; x++) for (let y = 0; y < m; y++) need.set(key([x, y]), 0);
    if (rest) for (const cell of regionCells) need.set(key(cell), 1);
    const order = [...need.keys()].map((id) => id.split(',').map(Number));
    const turns = (shape) => (shape.tilt ? rotations(shape.cells) : [normalizeCells(shape.cells)]);
    const variants = solid.map(turns);
    const used = solid.map(() => false);
    const at = (cells, dx, dy) => cells.map(([x, y]) => key([x + dx, y + dy]));
    const add = (ids, amount) => ids.forEach((id) => need.set(id, need.get(id) + amount));

    const fill = () => {
      // Первую непокрытую клетку обязана закрыть первая клетка какой-то
      // фигуры: порядок обхода у панели и у фигур одинаковый.
      const target = order.find((cell) => need.get(key(cell)) > 0);
      if (!target) return true;
      for (let i = 0; i < variants.length; i++) {
        if (used[i]) continue;
        for (const cells of variants[i]) {
          const ids = at(cells, target[0] - cells[0][0], target[1] - cells[0][1]);
          if (!ids.every((id) => need.get(id) > 0)) continue;
          add(ids, -1);
          used[i] = true;
          if (fill()) return true;
          used[i] = false;
          add(ids, 1);
        }
      }
      return false;
    };
    const subtract = (index) => {
      if (index === hollow.length) return fill();
      for (const cells of turns(hollow[index])) {
        for (const [dx, dy] of order) {
          const ids = at(cells, dx, dy);
          if (!ids.every((id) => need.has(id))) continue;
          add(ids, 1);
          if (subtract(index + 1)) return true;
          add(ids, -1);
        }
      }
      return false;
    };
    return subtract(0);
  }

  // ---------- знаки ----------

  /** Все знаки уровня, кроме удалителей, одним списком. */
  function signEntries(level) {
    const entries = [];
    for (const dot of level.dots || []) entries.push({ kind: 'dot', cell: dot.cell, color: dot.color });
    for (const tri of level.triangles || []) {
      entries.push({ kind: 'triangle', cell: tri.cell, count: Math.max(1, Math.min(3, tri.count)) });
    }
    for (const shape of level.shapes || []) {
      entries.push({ kind: 'shape', cell: shape.cell, cells: shape.cells, tilt: shape.tilt, hollow: shape.hollow });
    }
    for (const star of level.stars || []) entries.push({ kind: 'star', cell: star.cell, color: star.color });
    for (const hex of level.hexes || []) {
      entries.push({ kind: 'hex', cell: hexCell(level, hex.at), at: hex.at, lineColor: hex.color });
    }
    return entries;
  }

  /** Сколько знаков каждого цвета в списке. */
  function colorCounts(signs) {
    const counts = {};
    for (const { color } of signs) if (color) counts[color] = (counts[color] || 0) + 1;
    return counts;
  }

  /**
   * Проверяет знаки одной области без учёта удалителей. line говорит, где
   * прошла линия: sides(cell) — сколько сторон клетки занято, passes(at,
   * color) — пройдена ли точка (линией нужного цвета), m — сторона панели.
   * Возвращает список нарушений; пустой список — всё верно.
   */
  function regionProblems(signs, regionCells, line) {
    const problems = [];
    const shapes = [];
    const dotColors = new Set();
    let missed = false;
    for (const sign of signs) {
      if (sign.kind === 'dot') {
        dotColors.add(sign.color);
      } else if (sign.kind === 'triangle') {
        const actual = line.sides(sign.cell);
        if (actual !== sign.count) problems.push({ rule: 'triangles', actual, need: sign.count });
      } else if (sign.kind === 'shape') {
        shapes.push(sign);
      } else if (sign.kind === 'hex') {
        if (!line.passes(sign.at, sign.lineColor)) missed = true;
      }
    }
    if (missed) problems.push({ rule: 'hexes' });
    if (dotColors.size > 1) problems.push({ rule: 'dots' });
    const counts = colorCounts(signs);
    if (signs.some((sign) => sign.kind === 'star' && counts[sign.color] !== 2)) problems.push({ rule: 'stars' });
    if (shapes.length && !shapesFill(regionCells, shapes, line.m)) problems.push({ rule: 'shapes' });
    return problems;
  }

  /** Можно ли убрать ровно count знаков так, чтобы нарушений не осталось. */
  function fixableByRemoving(signs, count, check) {
    if (count === 0) return check(signs).length === 0;
    if (count > signs.length) return false;
    const choose = (from, left, kept) => {
      if (left === 0) return check(kept.concat(signs.slice(from))).length === 0;
      for (let i = from; i <= signs.length - left; i++) {
        if (choose(i + 1, left - 1, kept.concat(signs.slice(from, i)))) return true;
      }
      return false;
    };
    return choose(0, count, []);
  }

  /**
   * Область с учётом удалителей. Каждый удалитель обязан снять знак,
   * который действительно мешает: если хватило бы меньшего числа
   * удалителей (или нарушений нет вовсе), область не принимается.
   */
  function checkRegion(signs, eraserCount, regionCells, line) {
    const check = (list) => regionProblems(list, regionCells, line);
    const problems = check(signs);
    if (!eraserCount) return problems;
    if (!problems.length) return [{ rule: 'erasers' }];
    for (let count = 1; count < eraserCount; count++) {
      if (fixableByRemoving(signs, count, check)) return [{ rule: 'erasers' }];
    }
    return fixableByRemoving(signs, eraserCount, check) ? [] : problems;
  }

  /** Знаки, из-за которых область нарушает правило rule. */
  function wrongSigns(rule, { signs, erasers }, line) {
    const ofKind = (kind) => signs.filter((sign) => sign.kind === kind);
    if (rule === 'erasers') return erasers;
    if (rule === 'shapes') return ofKind('shape');
    if (rule === 'hexes') return ofKind('hex').filter((sign) => !line.passes(sign.at, sign.lineColor));
    if (rule === 'triangles') return ofKind('triangle').filter((sign) => line.sides(sign.cell) !== sign.count);
    if (rule === 'stars') {
      const counts = colorCounts(signs);
      return ofKind('star').filter((sign) => counts[sign.color] !== 2);
    }
    // Лишними считаем квадраты всех цветов, кроме самого частого. Если
    // самых частых несколько, виноваты все.
    const dots = ofKind('dot');
    const counts = colorCounts(dots);
    const most = Math.max(...Object.values(counts));
    const leaders = Object.keys(counts).filter((color) => counts[color] === most);
    return leaders.length > 1 ? dots : dots.filter((sign) => sign.color !== leaders[0]);
  }

  /** Описание готовой линии для regionProblems. */
  function describeLine(level, path) {
    const edges = lineEdges(level, path);
    const [own, twin] = lineColors(level);
    const covers = (line, at) => {
      if (at.every(Number.isInteger)) return line.some((point) => same(point, at));
      const from = at.map(Math.floor);
      return pathEdgeSet(line).has(edgeKey(from, at.map(Math.ceil)));
    };
    const mirrored = level.mirror ? path.map((point) => mirrorPoint(level, point)) : [];
    return {
      m: level.n - 1,
      sides: (cell) => cellSidesUsed(edges, cell),
      passes: (at, color) =>
        (color !== twin && covers(path, at)) || (color !== own && covers(mirrored, at)),
    };
  }

  /**
   * Нарушения по всей панели для готовой линии. wrong — клетки знаков,
   * wrongHexes — места точек.
   */
  function signProblems(level, info, path) {
    const line = describeLine(level, path);
    const groups = info.components.map((cells) => ({ cells, signs: [], erasers: [] }));
    for (const sign of signEntries(level)) {
      const group = groups[regionOf(info, sign.cell)];
      if (group) group.signs.push(sign);
    }
    for (const eraser of level.erasers || []) {
      const group = groups[regionOf(info, eraser.cell)];
      if (group) group.erasers.push(eraser);
    }
    return groups.flatMap((group) =>
      checkRegion(group.signs, group.erasers.length, group.cells, line).map((problem) => {
        const signs = wrongSigns(problem.rule, group, line);
        const hexes = problem.rule === 'hexes';
        return {
          ...problem,
          wrong: hexes ? [] : signs.map((sign) => sign.cell),
          wrongHexes: hexes ? signs.map((sign) => sign.at) : [],
        };
      })
    );
  }

  // ---------- линия ----------

  const STRUCTURAL_REASONS = {
    start: 'Начни линию с круга',
    repeat: 'Линия проходит через саму себя',
    jump: 'Линия прервана',
    break: 'Линия проходит через разрыв',
    bounds: 'Линия вышла за панель',
  };

  /** Код ошибки в самой линии или пустая строка, если она корректна. */
  function structuralCheck(level, path) {
    if (!Array.isArray(path) || !path.length) return 'empty';
    if (!same(path[0], level.start)) return 'start';
    const breaks = breakSet(level);
    const seen = new Set();
    for (let i = 0; i < path.length; i++) {
      const point = path[i];
      if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isInteger)) return 'format';
      if (!inGrid(level, point)) return 'bounds';
      if (seen.has(key(point))) return 'repeat';
      seen.add(key(point));
      if (i > 0) {
        if (!adjacent(path[i - 1], point)) return 'jump';
        if (!stepOpen(level, breaks, path[i - 1], point)) return 'break';
      }
    }
    return '';
  }

  function problemText(problem) {
    if (problem.rule === 'hexes') return 'Линия прошла не через все точки';
    if (problem.rule === 'dots') return 'Квадраты разных цветов в одной области';
    if (problem.rule === 'triangles') return `У клетки с треугольниками линия прошла сторон: ${problem.actual}, а нужно ${problem.need}`;
    if (problem.rule === 'shapes') return 'Фигуры не складываются в свою область';
    if (problem.rule === 'stars') return 'Звезде нужен ровно один знак того же цвета';
    return 'Удалителю нечего отменять';
  }

  /** Полная проверка линии: { valid, structural, atEnd, regionCount, wrong, wrongHexes, reason }. */
  function evaluateLevel(level, path) {
    const structural = structuralCheck(level, path);
    if (structural) {
      return {
        valid: false,
        structural,
        atEnd: false,
        regionCount: 1,
        wrong: [],
        wrongHexes: [],
        reason: STRUCTURAL_REASONS[structural] || 'Линия не закончена',
      };
    }
    const info = computeRegions(level, path);
    const atEnd = same(path[path.length - 1], level.end);
    // По одной строке на правило, даже если нарушений несколько.
    const reasons = new Map();
    const wrong = new Map();
    const wrongHexes = [];
    for (const problem of signProblems(level, info, path)) {
      if (!reasons.has(problem.rule)) reasons.set(problem.rule, problemText(problem));
      for (const cell of problem.wrong) wrong.set(key(cell), cell);
      wrongHexes.push(...problem.wrongHexes);
    }
    if (!atEnd) reasons.set('end', 'Линия не дошла до выхода');
    return {
      valid: reasons.size === 0,
      structural: '',
      atEnd,
      regionCount: info.components.length,
      wrong: [...wrong.values()],
      wrongHexes,
      reason: [...reasons.values()].join('. '),
    };
  }

  LG.rules = {
    breakSet,
    inGrid,
    mirrorPoint,
    twinLevel,
    stepOpen,
    lineColors,
    pathEdgeSet,
    lineEdges,
    cellSidesUsed,
    computeRegions,
    regionOf,
    normalizeCells,
    cellsSignature,
    shapeMatches,
    shapesFill,
    signEntries,
    checkRegion,
    evaluateLevel,
  };
})(window.LineGarden);
