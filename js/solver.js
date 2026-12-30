'use strict';

// Решатель: ищет самую короткую верную линию. Поиск идёт в глубину с
// растущим пределом длины и отсекает ветку, как только
//   — выход стал недостижим,
//   — область уже нельзя изменить, а её знаки нарушены.
// Поиск можно выполнять порциями, поэтому страница не замирает.
(function (LG) {
  const { DIRS, edgeKey } = LG.core;
  const { breakSet, signEntries, checkRegion, stepOpen, mirrorPoint, lineColors } = LG.rules;

  const SLICE_MS = 12;

  /**
   * Возвращает объект с методом run(until): 'solved', 'none' (решения
   * точно нет) или 'pending' (время порции вышло). Линия — в path().
   */
  function createSearch(level, options) {
    const maxNodes = (options && options.maxNodes) || level.n * level.n;
    const n = level.n;
    const m = n - 1;
    const total = n * n;
    const nodeId = ([x, y]) => y * n + x;
    const nodePoint = (id) => [id % n, Math.floor(id / n)];
    const start = nodeId(level.start);
    const end = nodeId(level.end);

    // Соседи узла по направлениям DIRS; -1 — хода нет.
    const breaks = breakSet(level);
    const next = new Int16Array(total * 4).fill(-1);
    for (let id = 0; id < total; id++) {
      const point = nodePoint(id);
      DIRS.forEach(([dx, dy], dir) => {
        const target = [point[0] + dx, point[1] + dy];
        if (!stepOpen(level, breaks, point, target)) return;
        next[id * 4 + dir] = nodeId(target);
      });
    }

    // Узел отражения или -1. Сама линия на половину отражения не заходит.
    const twin = new Int16Array(total).fill(-1);
    if (level.mirror) for (let id = 0; id < total; id++) twin[id] = nodeId(mirrorPoint(level, nodePoint(id)));

    // Кратчайшее расстояние до выхода без учёта линии — нижняя оценка.
    const distance = new Int16Array(total).fill(-1);
    distance[end] = 0;
    for (let queue = [end], i = 0; i < queue.length; i++) {
      for (let dir = 0; dir < 4; dir++) {
        const to = next[queue[i] * 4 + dir];
        if (to < 0 || distance[to] >= 0) continue;
        distance[to] = distance[queue[i]] + 1;
        queue.push(to);
      }
    }

    // Знаки по клеткам.
    const signsAt = new Map();
    const erasersAt = new Map();
    const cellId = ([x, y]) => y * m + x;
    for (const sign of signEntries(level)) {
      const id = cellId(sign.cell);
      signsAt.set(id, (signsAt.get(id) || []).concat(sign));
    }
    for (const eraser of level.erasers || []) {
      const id = cellId(eraser.cell);
      erasersAt.set(id, (erasersAt.get(id) || 0) + 1);
    }
    const hasSigns = signsAt.size > 0 || erasersAt.size > 0;

    // Рёбра хранятся у левого/верхнего узла: h — вправо, v — вниз.
    const usedH = new Uint8Array(total);
    const usedV = new Uint8Array(total);
    const visited = new Uint8Array(total);
    const reach = new Uint8Array(total);
    const stack = new Int16Array(total);
    const region = new Int16Array(m * m);
    const queue = new Int16Array(m * m);

    function markEdge(a, b, value) {
      const low = Math.min(a, b);
      if (Math.abs(a - b) === 1) usedH[low] = value;
      else usedV[low] = value;
    }

    function setEdge(a, b, value) {
      markEdge(a, b, value);
      if (level.mirror) markEdge(twin[a], twin[b], value);
    }

    const openH = (id) => next[id * 4] >= 0;
    const openV = (id) => next[id * 4 + 2] >= 0;
    // Ребро ещё может войти в линию или отражение, только если достижимы
    // оба его узла.
    const liveH = (id) => openH(id) && !usedH[id] && reach[id] && reach[id + 1];
    const liveV = (id) => openV(id) && !usedV[id] && reach[id] && reach[id + n];

    const sides = ([x, y]) => {
      const id = y * n + x;
      return usedH[id] + usedH[id + n] + usedV[id] + usedV[id + 1];
    };

    // Точка color пройдена, если на ней линия или отражение нужного цвета.
    const [ownColor, twinColor] = lineColors(level);
    const half = Math.floor(n / 2);
    const passes = ([x, y], color) => {
      const id = nodeId([Math.floor(x), Math.floor(y)]);
      if (level.mirror && color) {
        const own = x < half === start % n < half;
        if (color !== (own ? ownColor : twinColor)) return false;
      }
      if (!Number.isInteger(x)) return usedH[id] === 1;
      if (!Number.isInteger(y)) return usedV[id] === 1;
      return visited[id] === 1 || (level.mirror && visited[twin[id]] === 1);
    };
    const lineInfo = { m, sides, passes };

    /** Помечает узлы, куда ещё может дойти линия. false — выход отрезан. */
    function flood(head) {
      reach.fill(0);
      reach[head] = 1;
      if (head === end) return spread(true);
      let size = 0;
      stack[size++] = head;
      while (size) {
        const id = stack[--size];
        for (let dir = 0; dir < 4; dir++) {
          const to = next[id * 4 + dir];
          if (to < 0 || visited[to] || reach[to]) continue;
          reach[to] = 1;
          if (to !== end) stack[size++] = to;
        }
      }
      return spread(reach[end] === 1);
    }

    /** Отражение достаёт до узлов, симметричных узлам линии. */
    function spread(alive) {
      if (level.mirror) for (let id = 0; id < total; id++) if (reach[id] === 1 && !reach[twin[id]]) reach[twin[id]] = 2;
      return alive;
    }

    /** Проверяет области, которые линия уже не сможет изменить. */
    function closedRegionsOk() {
      region.fill(-1);
      for (let first = 0; first < region.length; first++) {
        if (region[first] >= 0) continue;
        const cells = [];
        let signs = [];
        let erasers = 0;
        let live = false;
        let size = 0;
        queue[size++] = first;
        region[first] = first;
        while (size) {
          const id = queue[--size];
          const x = id % m;
          const y = (id - x) / m;
          const node = y * n + x;
          cells.push([x, y]);
          if (signsAt.has(id)) signs = signs.concat(signsAt.get(id));
          erasers += erasersAt.get(id) || 0;
          if (liveH(node) || liveH(node + n) || liveV(node) || liveV(node + 1)) live = true;
          const visit = (to) => {
            if (region[to] >= 0) return;
            region[to] = first;
            queue[size++] = to;
          };
          if (x < m - 1 && !usedV[node + 1]) visit(id + 1);
          if (x > 0 && !usedV[node]) visit(id - 1);
          if (y < m - 1 && !usedH[node + n]) visit(id + m);
          if (y > 0 && !usedH[node]) visit(id - m);
        }
        if (live || (!signs.length && !erasers)) continue;
        if (checkRegion(signs, erasers, cells, lineInfo).length) return false;
      }
      return true;
    }

    const line = new Int16Array(total);
    const turn = new Uint8Array(total + 1);
    let depth = 0;
    let steps = 0;
    let limit = distance[start];
    let cut = false;
    let state = limit < 0 ? 'none' : 'pending';

    function begin() {
      visited.fill(0);
      usedH.fill(0);
      usedV.fill(0);
      line[0] = start;
      visited[start] = 1;
      turn[0] = 0;
      depth = 0;
      cut = false;
    }

    function back() {
      visited[line[depth]] = 0;
      if (depth > 0) setEdge(line[depth - 1], line[depth], 0);
      depth--;
    }

    function step() {
      steps++;
      const head = line[depth];
      if (turn[depth] === 0) {
        const alive = flood(head) && (!hasSigns || closedRegionsOk());
        if (head === end) {
          if (alive) {
            state = 'solved';
            return;
          }
          back();
          return;
        }
        if (!alive) {
          back();
          return;
        }
      }
      while (turn[depth] < 4) {
        const to = next[head * 4 + turn[depth]++];
        if (to < 0 || visited[to] || distance[to] < 0) continue;
        if (depth + 1 + distance[to] > limit) {
          cut = true;
          continue;
        }
        setEdge(head, to, 1);
        depth++;
        line[depth] = to;
        visited[to] = 1;
        turn[depth] = 0;
        return;
      }
      back();
    }

    begin();
    return {
      run(until) {
        let ticks = 0;
        while (state === 'pending') {
          if ((++ticks & 127) === 0 && performance.now() > until) return state;
          if (depth >= 0) step();
          else if (!cut || limit + 2 >= maxNodes) state = 'none';
          else {
            // Чётность длины не меняется, поэтому предел растёт на два.
            limit += 2;
            begin();
          }
        }
        return state;
      },
      /** Сколько ходов перебрал поиск: мера сложности уровня. */
      steps: () => steps,
      path() {
        return state === 'solved' ? Array.from(line.subarray(0, depth + 1), nodePoint) : null;
      },
    };
  }

  const result = (status, search) => ({
    status: status === 'pending' ? 'timeout' : status,
    path: search.path(),
    steps: search.steps(),
  });

  /** Поиск за один раз. status: 'solved' | 'none' | 'timeout'. */
  function solve(level, options) {
    const search = createSearch(level, options);
    const budget = (options && options.budgetMs) || 2500;
    return result(search.run(performance.now() + budget), search);
  }

  /** Поиск порциями. options.isCancelled() прерывает его досрочно. */
  function solveAsync(level, options) {
    const search = createSearch(level, options);
    const deadline = performance.now() + options.budgetMs;
    return new Promise((resolve) => {
      const slice = () => {
        if (options.isCancelled && options.isCancelled()) {
          resolve({ status: 'cancelled', path: null });
          return;
        }
        const now = performance.now();
        const status = search.run(Math.min(deadline, now + SLICE_MS));
        if (status === 'pending' && performance.now() < deadline) setTimeout(slice, 0);
        else resolve(result(status, search));
      };
      slice();
    });
  }

  LG.solver = { solve, solveAsync };
})(window.LineGarden);
