'use strict';

// Общие константы, утилиты и безопасная работа с localStorage.
// Все модули складываются в window.LineGarden: игра открывается двойным
// кликом по index.html, а ES-модули по file:// браузер не загружает.
(function (root) {
  // Версия игры х.хх.хх: глобальная переработка, обычное обновление, мелкие
  // исправления. Когда растёт старшая часть, младшие обнуляются.
  const VERSION = '1.00.00';

  const LG = (root.LineGarden = root.LineGarden || {});

  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  const SHAPES = [
    { label: 'ДОМИНО', cells: [[0, 0], [1, 0]] },
    { label: 'УГОЛ', cells: [[0, 0], [0, 1], [1, 0]] },
    { label: 'КВАДРАТ', cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
    { label: 'ПОЛОСА', cells: [[0, 0], [1, 0], [2, 0]] },
    { label: 'Т-ФИГУРА', cells: [[0, 0], [1, 0], [2, 0], [1, 1]] },
    { label: 'L-ФИГУРА', cells: [[0, 0], [0, 1], [0, 2], [1, 2]] },
    { label: 'J-ФИГУРА', cells: [[1, 0], [1, 1], [1, 2], [0, 2]] },
    { label: 'S-ФИГУРА', cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
    { label: 'Z-ФИГУРА', cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
    { label: 'КЛЕТКА', cells: [[0, 0]] },
  ];

  const PANEL_COLORS = [
    '#23b5d3',
    '#f2705b',
    '#57c99a',
    '#9a7fe0',
    '#e8a93f',
    '#e97fa8',
    '#5aa9e6',
    '#a8cc55',
  ];

  // Цвета квадратов и звёзд.
  const SIGN_COLORS = {
    black: '#15161a',
    white: '#f8f4e9',
    blue: '#5fb8ff',
    pink: '#ff8fc0',
    yellow: '#ffd75e',
  };

  // Помехи повреждённых панелей. Сами помехи рисует js/effects.js.
  const EFFECTS = {
    glitch: 'Глючный монитор',
    shuffle: 'Перемешка цветов',
    burnt: 'Выгоревшая панель',
    fade: 'Гаснущий экран',
    stripes: 'Бегущие полосы',
    split: 'Две палитры',
    leds: 'Тусклая матрица',
    flare: 'Засвеченный экран',
    scroll: 'Сбитая развёртка',
    tilt: 'Повёрнутый экран',
  };

  // Списки знаков, стоящих в клетках. Точки (hexes) лежат на дорожках и
  // хранятся отдельно: { at: [x, y] }, где половина — середина ребра.
  const SIGN_KINDS = ['dots', 'triangles', 'shapes', 'stars', 'erasers'];

  // ---------- точки и рёбра ----------

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const key = (point) => point[0] + ',' + point[1];
  const same = (a, b) => Boolean(a && b) && a[0] === b[0] && a[1] === b[1];
  const adjacent = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1;
  const clonePoint = (point) => (point ? [point[0], point[1]] : null);
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const pad2 = (value) => String(value).padStart(2, '0');
  const onBorder = (point, n) =>
    point[0] === 0 || point[1] === 0 || point[0] === n - 1 || point[1] === n - 1;

  /** Ключ ребра, не зависящий от направления. */
  function edgeKey(a, b) {
    const ka = key(a);
    const kb = key(b);
    return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
  }

  /** Копия всех знаков уровня; отсутствующие списки становятся пустыми. */
  function cloneSigns(level) {
    const copy = {};
    for (const kind of SIGN_KINDS) copy[kind] = clone(level[kind] || []);
    copy.hexes = clone(level.hexes || []);
    return copy;
  }

  function countSigns(level) {
    return SIGN_KINDS.reduce((sum, kind) => sum + (level[kind] || []).length, (level.hexes || []).length);
  }

  // ---------- случайность ----------

  function mulberry32(seed) {
    let value = seed >>> 0;
    return function () {
      value = (value + 0x6D2B79F5) | 0;
      let t = Math.imul(value ^ (value >>> 15), 1 | value);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(list, rng) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  const pick = (list, rng) => list[Math.floor(rng() * list.length)];

  // ---------- хранилище ----------

  // Доступ к localStorage может бросить исключение (приватный режим,
  // запрет cookies, переполнение). Чтение тогда возвращает запасное
  // значение, а запись — false, чтобы вызывающий мог предупредить игрока.
  const storage = {
    KEYS: {
      // v4: уровни собраны заново, поэтому прежний прогресс к ним не подходит.
      progress: 'line-garden-v4-progress',
      mode: 'line-garden-v3-mode',
      theme: 'line-garden-v3-theme',
      sound: 'line-garden-v3-sound',
      custom: 'line-garden-v3-custom',
      lines: 'line-garden-v4-lines',
    },
    read(name) {
      try {
        return root.localStorage.getItem(name);
      } catch (error) {
        return null;
      }
    },
    write(name, value) {
      try {
        root.localStorage.setItem(name, value);
        return true;
      } catch (error) {
        return false;
      }
    },
    readJSON(name, fallback) {
      try {
        const raw = storage.read(name);
        return raw ? JSON.parse(raw) : fallback;
      } catch (error) {
        return fallback;
      }
    },
    writeJSON(name, value) {
      return storage.write(name, JSON.stringify(value));
    },
  };

  LG.core = {
    VERSION,
    DIRS,
    SHAPES,
    PANEL_COLORS,
    SIGN_COLORS,
    EFFECTS,
    SIGN_KINDS,
    clamp,
    key,
    same,
    adjacent,
    clonePoint,
    clone,
    pad2,
    onBorder,
    edgeKey,
    cloneSigns,
    countSigns,
    mulberry32,
    shuffle,
    pick,
  };
  LG.storage = storage;
})(window);
