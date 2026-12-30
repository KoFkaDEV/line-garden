'use strict';

// Общее состояние, ссылки на DOM и сохранённые данные игрока.
(function (LG) {
  const { SIGN_KINDS, EFFECTS } = LG.core;
  const { evaluateLevel } = LG.rules;
  const { storage } = LG;
  const { KEYS } = storage;

  const state = {
    view: 'menu', // menu | game | editor
    mode: 'calm', // calm | challenge
    theme: 'dark',
    progress: { calm: [], challenge: [] },
    lines: {}, // линии игрока: id уровня → путь, для миниатюр в меню
    level: null,
    levelIndex: -1, // номер в кампании или -1
    path: [],
    drawing: false,
    outcome: null, // null | 'won' | 'timeout'
  };

  const $ = (id) => document.getElementById(id);
  const IDS = [
    'menuView', 'gameView', 'editorView', 'campaign', 'sectionTabs', 'saveNote', 'modeNote',
    'brandBtn', 'helpBtn', 'themeBtn', 'continueBtn', 'randomBtn', 'soundBtn', 'editorBtn',
    'resetProgressBtn', 'versionBtn', 'changesOverlay', 'changesVersions', 'changesClose', 'changesList', 'menuBtn',
    'levelName', 'timer', 'board', 'hint', 'rulesLine',
    'helpOverlay', 'helpClose', 'randomOverlay', 'randomClose',
    'result', 'resultNext', 'resultRetry', 'resultMenu',
    'editorCanvas', 'editorHint', 'editorSize', 'editorMirror', 'editorDark', 'editorEffect', 'editorName', 'editorTest', 'editorSave', 'editorShare', 'editorClear',
    'shareOverlay', 'shareTitle', 'shareClose', 'shareNote', 'shareBody', 'shareLink', 'shareCopy', 'shareSend',
    'editorBackBtn', 'savedLevels', 'savedCount', 'toolRow', 'toast', 'routeMark',
    'runScore', 'skipBtn', 'runOverlay', 'runTitle', 'runTotal', 'runDetails', 'runBest', 'runAgain', 'runMenu',
  ];
  const dom = Object.fromEntries(IDS.map((id) => [id, $(id)]));

  let toastHandle = 0;

  function toast(message) {
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    clearTimeout(toastHandle);
    toastHandle = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2400);
  }

  // ---------- прогресс и настройки ----------

  function load() {
    const saved = storage.readJSON(KEYS.progress, null) || {};
    for (const mode of ['calm', 'challenge']) {
      state.progress[mode] = Array.isArray(saved[mode]) ? saved[mode] : [];
    }
    const lines = storage.readJSON(KEYS.lines, null);
    state.lines = lines && typeof lines === 'object' ? lines : {};
    state.mode = storage.read(KEYS.mode) === 'challenge' ? 'challenge' : 'calm';
    // Тему до первой отрисовки уже выбрал скрипт в <head>.
    state.theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    LG.sound.enabled = storage.read(KEYS.sound) !== 'off';
  }

  const saveProgress = () => storage.writeJSON(KEYS.progress, state.progress);

  /** Запоминает линию, которой игрок прошёл уровень кампании. */
  function saveLine(id, path) {
    state.lines[id] = path;
    storage.writeJSON(KEYS.lines, state.lines);
  }

  /** Лучший забег на этой сложности. */
  function record(difficulty) {
    const saved = (storage.readJSON(KEYS.records, null) || {})[difficulty];
    return saved && saved.score > 0 ? saved : { score: 0, solved: 0 };
  }

  function saveRecord(difficulty, score, solved) {
    if (score <= record(difficulty).score) return;
    storage.writeJSON(KEYS.records, { ...storage.readJSON(KEYS.records, null), [difficulty]: { score, solved } });
  }

  function resetProgress() {
    state.progress = { calm: [], challenge: [] };
    state.lines = {};
    storage.writeJSON(KEYS.lines, state.lines);
    return saveProgress();
  }

  // ---------- свои секторы ----------

  const isPoint = (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isInteger);

  /**
   * Приводит сохранённый сектор к текущему формату. Возвращает null,
   * если запись повреждена и открыть её нельзя.
   */
  function normalizeCustom(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!Number.isInteger(raw.n) || raw.n < 2 || raw.n > 9) return null;
    if (!isPoint(raw.start) || !isPoint(raw.end)) return null;
    const { cells, negations, ...level } = raw;
    level.breaks = Array.isArray(level.breaks) ? level.breaks : [];
    for (const kind of SIGN_KINDS) {
      level[kind] = (Array.isArray(level[kind]) ? level[kind] : []).filter((sign) => sign && isPoint(sign.cell));
    }
    level.shapes = level.shapes.filter(
      (shape) => Array.isArray(shape.cells) && shape.cells.length && shape.cells.every(isPoint)
    );
    // Раньше любую фигуру можно было вращать. Теперь для этого есть наклон.
    if (!Array.isArray(level.hexes)) for (const shape of level.shapes) shape.tilt = true;
    const isPlace = (at) =>
      Array.isArray(at) &&
      at.length === 2 &&
      at.every((v) => v >= 0 && v <= level.n - 1 && Number.isInteger(v * 2)) &&
      at.some(Number.isInteger);
    level.hexes = (level.hexes || []).filter((hex) => hex && isPlace(hex.at));
    level.mirror = level.mirror === true;
    level.dark = level.dark === true;
    if (!Object.hasOwn(EFFECTS, level.effect)) delete level.effect;
    // Самые старые секторы хранили маску клеток вместо разрывов…
    if (Array.isArray(cells) && !level.breaks.length) {
      level.breaks = LG.generator.maskBoundaryBreaks(cells.filter(isPoint), level.n);
    }
    // …и знак отрицания, которого больше нет: снимаем отменённый им квадрат.
    if (Array.isArray(negations)) {
      const negated = new Set(negations.map(String));
      level.dots = level.dots.filter((dot) => !negated.has(String(dot.cell)));
    }
    // Правила могли измениться — старое решение перепроверяем.
    if (!evaluateLevel(level, level.solution).valid) level.solution = [];
    return level;
  }

  function readCustom() {
    const raw = storage.readJSON(KEYS.custom, []);
    return Array.isArray(raw) ? raw.map(normalizeCustom).filter(Boolean) : [];
  }

  const writeCustom = (levels) => storage.writeJSON(KEYS.custom, levels);

  LG.state = state;
  LG.dom = dom;
  LG.toast = toast;
  LG.store = { load, saveProgress, saveLine, record, saveRecord, resetProgress, readCustom, writeCustom };
})(window.LineGarden);
