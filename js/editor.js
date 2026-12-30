'use strict';

// Редактор своих секторов.
(function (LG) {
  const { SHAPES, PANEL_COLORS, SIGN_KINDS, same, clone, clonePoint, cloneSigns, countSigns, onBorder, edgeKey, EFFECTS } =
    LG.core;
  const { cellsSignature, normalizeCells, mirrorPoint } = LG.rules;
  const { nodeAt, cellAt, edgeAt, hexAt, exitTip, drawBoard } = LG.render;
  const { state, dom, store, sound, toast } = LG;

  const SOLVE_BUDGET_MS = 10000;
  const DEFAULT_SIZE = 6;
  const TIP = '';

  let editor = null; // редактируемый уровень
  let tool = 'start';
  let editingId = null; // id сохранённого уровня или null для нового
  let revision = 0; // растёт с каждой правкой и отменяет идущую проверку
  let checking = false;
  let dirty = false; // есть несохранённые правки

  function createEditor(n) {
    return {
      n,
      start: null,
      end: null,
      breaks: [],
      ...cloneSigns({}),
      mirror: false,
      dark: false,
      effect: '',
      solution: null,
    };
  }

  function toLevel() {
    return {
      id: editingId || 'editor',
      kind: 'custom',
      name: dom.editorName.value.trim() || 'Свой уровень',
      tip: TIP,
      n: editor.n,
      start: clonePoint(editor.start),
      end: clonePoint(editor.end),
      breaks: clone(editor.breaks),
      ...cloneSigns(editor),
      mirror: editor.mirror,
      dark: editor.dark,
      ...(editor.effect && { effect: editor.effect }),
      time: 240,
      color: PANEL_COLORS[editor.n % PANEL_COLORS.length],
      solution: clone(editor.solution || []),
    };
  }

  // ---------- отрисовка ----------

  function draw() {
    if (state.view !== 'editor') return;
    drawBoard(dom.editorCanvas, toLevel(), { path: editor.solution, tip: editor.solution && exitTip(dom.editorCanvas, editor) });
  }

  function renderHint() {
    dom.editorHint.textContent =
      editor.start && editor.end
        ? 'Расставь знаки и разрывы. Повторное нажатие меняет или убирает знак.'
        : editor.start
          ? 'Теперь отметь выход.'
          : 'Отметь на поле вход и выход.';
  }

  function renderCheckButton() {
    dom.editorTest.disabled = checking;
    dom.editorTest.textContent = checking ? 'Ищу…' : 'Найти решение';
  }

  /** Поле изменилось: прежнее решение и идущая проверка неактуальны. */
  function changed() {
    revision++;
    editor.solution = null;
    draw();
    renderHint();
  }

  function setTool(name) {
    tool = name;
    dom.toolRow.querySelectorAll('.tool-btn').forEach((button) => {
      const active = button.dataset.tool === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  // ---------- инструменты ----------

  /**
   * Вход и выход не могут стоять в одном узле: новый вытесняет старый. На
   * зеркальной панели то же касается отражений, а ось для них закрыта.
   */
  function placeNode(node, field) {
    const mirrored = mirrorPoint(editor, node);
    if (editor.mirror && same(node, mirrored)) {
      toast('На оси отражения вход и выход ставить нельзя');
      return;
    }
    const other = field === 'start' ? 'end' : 'start';
    editor[field] = clonePoint(node);
    if (same(node, editor[other]) || (editor.mirror && same(mirrored, editor[other]))) editor[other] = null;
  }

  function eraseNode(node) {
    const field = ['start', 'end'].find((name) => same(node, editor[name]));
    if (field) editor[field] = null;
    return Boolean(field);
  }

  function toggleBreak(edge) {
    const a = [edge[0], edge[1]];
    const b = [edge[2], edge[3]];
    // Внешний контур панели всегда цельный.
    if (onBorder(a, editor.n) && onBorder(b, editor.n)) return false;
    const idOf = (item) => edgeKey([item[0], item[1]], [item[2], item[3]]);
    // Разрыв мешает обеим линиям, поэтому на зеркальной панели он парный.
    const edges = [edge];
    if (editor.mirror) edges.push([...mirrorPoint(editor, a), ...mirrorPoint(editor, b)]);
    const ids = new Set(edges.map(idOf));
    const kept = editor.breaks.filter((item) => !ids.has(idOf(item)));
    const had = kept.length < editor.breaks.length;
    editor.breaks = kept;
    if (!had) editor.breaks.push(...(ids.size > 1 ? edges : [edge]));
    return true;
  }

  /** Точка по кругу: обычная, на зеркальной панели ещё синяя и жёлтая. */
  function toggleHex(at) {
    const old = editor.hexes.find((hex) => same(hex.at, at));
    editor.hexes = editor.hexes.filter((hex) => hex !== old);
    const order = editor.mirror ? [undefined, 'blue', 'yellow'] : [undefined];
    const index = old ? order.indexOf(old.color) + 1 : 0;
    if (index < order.length && !(old && !index)) editor.hexes.push({ at, ...(order[index] && { color: order[index] }) });
  }

  /** Поворачивает фигуру в клетке на четверть оборота. */
  function rotateShape(cell) {
    const shape = editor.shapes.find((item) => same(item.cell, cell));
    if (!shape) return false;
    shape.cells = normalizeCells(shape.cells.map(([x, y]) => [-y, x]));
    return true;
  }

  // Знаки ставятся по кругу: каждая функция получает прежний знак этого
  // вида в клетке и возвращает следующий или null, если его пора убрать.
  const toggleColor = (color) => (old) => (old && old.color === color ? null : { color });
  const cycleColor = (colors) => (old) => {
    const color = colors[old ? colors.indexOf(old.color) + 1 : 0];
    return color ? { color } : null;
  };
  // Повёрнутая фигура узнаётся в любом положении.
  const sameShape = (a, b) => {
    let turned = a;
    for (let i = 0; i < 4; i++) {
      if (cellsSignature(turned) === cellsSignature(b)) return true;
      turned = turned.map(([x, y]) => [-y, x]);
    }
    return false;
  };
  const cycleShape = (flags) => (old) => {
    const isSame = old && Boolean(old.tilt) === Boolean(flags.tilt) && Boolean(old.hollow) === Boolean(flags.hollow);
    // Чужой вид фигуры сначала меняется на текущий с той же формой.
    if (old && !isSame) return { cells: clone(old.cells), ...flags };
    const index = old ? SHAPES.findIndex((shape) => sameShape(old.cells, shape.cells)) + 1 : 0;
    return SHAPES[index] && !(old && !index) ? { cells: clone(SHAPES[index].cells), ...flags } : null;
  };
  const SIGN_TOOLS = {
    black: { kind: 'dots', next: toggleColor('black') },
    white: { kind: 'dots', next: toggleColor('white') },
    color: { kind: 'dots', next: cycleColor(['blue', 'pink', 'yellow']) },
    star: { kind: 'stars', next: cycleColor(['blue', 'pink', 'yellow', 'white', 'black']) },
    eraser: { kind: 'erasers', next: (old) => (old ? null : {}) },
    triangle: {
      kind: 'triangles',
      next: (old) => (old && old.count >= 3 ? null : { count: old ? old.count + 1 : 1 }),
    },
    shape: { kind: 'shapes', next: cycleShape({}) },
    tilted: { kind: 'shapes', next: cycleShape({ tilt: true }) },
    hollow: { kind: 'shapes', next: cycleShape({ hollow: true }) },
  };

  function eraseCell(cell) {
    for (const kind of SIGN_KINDS) {
      editor[kind] = editor[kind].filter((sign) => !same(sign.cell, cell));
    }
  }

  function placeSign(cell, { kind, next }) {
    const sign = next(editor[kind].find((item) => same(item.cell, cell)));
    eraseCell(cell);
    if (sign) editor[kind].push({ cell: clonePoint(cell), ...sign });
  }

  /** Применяет текущий инструмент. Возвращает true, если поле изменилось. */
  function applyTool(event) {
    const canvas = dom.editorCanvas;
    if (tool === 'start' || tool === 'end') {
      const node = nodeAt(event, canvas, editor.n);
      if (node) placeNode(node, tool);
      return Boolean(node);
    }
    if (tool === 'break') {
      const edge = edgeAt(event, canvas, editor.n);
      return Boolean(edge) && toggleBreak(edge);
    }
    const hex = hexAt(event, canvas, editor.n);
    if (tool === 'hex') {
      if (hex) toggleHex(hex);
      return Boolean(hex);
    }
    const cell = cellAt(event, canvas, editor.n);
    if (tool === 'rotate') return Boolean(cell) && rotateShape(cell);
    if (tool === 'erase') {
      const left = editor.hexes.filter((item) => !same(item.at, hex));
      if (left.length < editor.hexes.length) {
        editor.hexes = left;
        return true;
      }
      const node = nodeAt(event, canvas, editor.n);
      if (node && eraseNode(node)) return true;
      if (cell) eraseCell(cell);
      return Boolean(cell);
    }
    if (cell) placeSign(cell, SIGN_TOOLS[tool]);
    return Boolean(cell);
  }

  function onPointerDown(event) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    if (!applyTool(event)) return;
    sound.click();
    dirty = true;
    changed();
  }

  // ---------- проверка и сохранение ----------

  function isReady() {
    if (editor.start && editor.end) return true;
    toast('Сначала отметь вход и выход');
    return false;
  }

  async function check() {
    if (checking || !isReady()) return;
    const started = revision;
    checking = true;
    renderCheckButton();
    const { status, path } = await LG.solver.solveAsync(toLevel(), {
      budgetMs: SOLVE_BUDGET_MS,
      isCancelled: () => revision !== started || state.view !== 'editor',
    });
    checking = false;
    renderCheckButton();
    if (status === 'cancelled') return;
    editor.solution = path;
    draw();
    if (status === 'solved') toast('Решение найдено');
    else if (status === 'none') toast('У этого уровня нет решения');
    else toast('За 10 секунд решение не нашлось, но оно может быть');
  }

  function save() {
    if (!isReady()) return;
    const custom = store.readCustom();
    const level = toLevel();
    level.name = dom.editorName.value.trim() || `Мой уровень ${custom.length + 1}`;
    const index = custom.findIndex((item) => item.id === editingId);
    if (index >= 0) {
      custom[index] = level;
    } else {
      level.id = `custom-${Date.now()}`;
      custom.push(level);
    }
    if (!store.writeCustom(custom)) {
      toast('Не сохранено: браузер запретил хранение данных');
      return;
    }
    editingId = level.id;
    dirty = false;
    renderSaved();
    toast('Уровень сохранён');
  }

  // ---------- ссылка на уровень ----------

  let shareTurn = 0; // растёт с каждым открытием и закрытием окна ссылки
  let shareOpener = null;

  /** Показывает ссылку, но сначала убеждается, что уровень проходится. */
  async function share(level) {
    const turn = ++shareTurn;
    shareOpener = document.activeElement;
    dom.shareTitle.textContent = level.name;
    dom.shareBody.hidden = true;
    dom.shareNote.textContent = 'Проверяю, что уровень можно пройти…';
    dom.shareOverlay.hidden = false;
    dom.shareClose.focus();
    let status = 'solved';
    if (!level.solution.length) {
      ({ status } = await LG.solver.solveAsync(level, {
        budgetMs: SOLVE_BUDGET_MS,
        isCancelled: () => turn !== shareTurn,
      }));
    }
    if (turn !== shareTurn) return;
    if (status === 'none') {
      dom.shareNote.textContent = 'У этого уровня нет решения. Измени его, и ссылка появится.';
      return;
    }
    let link = '';
    try {
      link = LG.share.link(level);
    } catch (error) {
      dom.shareNote.textContent = 'Этот уровень не получилось уместить в ссылку.';
      return;
    }
    dom.shareNote.textContent =
      status === 'solved'
        ? 'Любой, кто откроет ссылку, сразу попадёт в этот уровень.'
        : 'За 10 секунд решение не нашлось. Прежде чем отправлять, пройди уровень сам.';
    dom.shareLink.value = link;
    dom.shareSend.hidden = !navigator.share;
    dom.shareBody.hidden = false;
    dom.shareCopy.focus();
  }

  function closeShare() {
    shareTurn++;
    if (dom.shareOverlay.hidden) return;
    dom.shareOverlay.hidden = true;
    if (shareOpener) shareOpener.focus();
  }

  async function copyLink() {
    let copied = false;
    try {
      await navigator.clipboard.writeText(dom.shareLink.value);
      copied = true;
    } catch (error) {
      // Открыто файлом или браузер не дал доступ к буферу.
      dom.shareLink.select();
      copied = document.execCommand('copy');
    }
    toast(copied ? 'Ссылка скопирована' : 'Не скопировалось: выдели ссылку и скопируй сам');
  }

  function sendLink() {
    const title = dom.shareTitle.textContent;
    navigator.share({ title: `Сад линий: ${title}`, url: dom.shareLink.value }).catch(() => {}); // передумал
  }

  function shareCurrent() {
    if (isReady()) share(toLevel());
  }

  // ---------- мои секторы ----------

  function savedItem(level, index) {
    const item = document.createElement('div');
    item.className = 'saved-item';
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'saved-name';
    name.textContent = level.name || 'Свой уровень';
    const meta = document.createElement('div');
    meta.className = 'saved-meta';
    meta.textContent =
      `${level.n - 1} × ${level.n - 1}` + (level.solution.length ? '' : ', решение не найдено');
    info.append(name, meta);
    const actions = document.createElement('div');
    actions.className = 'saved-actions';
    for (const [action, label] of [['play', 'Играть'], ['share', 'Поделиться'], ['edit', 'Изменить'], ['delete', 'Удалить']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action === 'delete' ? 'saved-btn is-danger' : 'saved-btn';
      button.dataset.action = action;
      button.dataset.index = String(index);
      button.textContent = label;
      actions.append(button);
    }
    item.append(info, actions);
    return item;
  }

  function renderSaved() {
    const custom = store.readCustom();
    dom.savedCount.textContent = String(custom.length);
    if (custom.length) {
      dom.savedLevels.replaceChildren(...custom.map(savedItem));
      return;
    }
    const empty = document.createElement('p');
    empty.className = 'saved-empty';
    empty.textContent = 'Здесь появятся сохранённые уровни.';
    dom.savedLevels.replaceChildren(empty);
  }

  /** Спрашивает, прежде чем стереть несохранённую работу. */
  const canDiscard = () => !dirty || window.confirm('Несохранённые изменения пропадут. Продолжить?');

  function edit(level) {
    if (!canDiscard()) return;
    dirty = false;
    editor = {
      n: level.n,
      start: clonePoint(level.start),
      end: clonePoint(level.end),
      breaks: clone(level.breaks),
      ...cloneSigns(level),
      mirror: Boolean(level.mirror),
      dark: Boolean(level.dark),
      effect: level.effect || '',
      solution: null,
    };
    editingId = level.id;
    renderOptions();
    dom.editorSize.value = String(level.n);
    dom.editorName.value = level.name || '';
    setTool('start');
    changed();
    editor.solution = level.solution.length ? clone(level.solution) : null;
    draw();
  }

  function remove(index) {
    const custom = store.readCustom();
    const [level] = custom.splice(index, 1);
    if (!level || !window.confirm(`Удалить «${level.name}»?`)) return;
    if (!store.writeCustom(custom)) {
      toast('Не удалено: браузер запретил хранение данных');
      return;
    }
    if (editingId === level.id) editingId = null;
    renderSaved();
    toast('Уровень удалён');
  }

  function onSavedClick(event) {
    const button = event.target.closest('.saved-btn');
    if (!button) return;
    const index = Number(button.dataset.index);
    const level = store.readCustom()[index];
    if (!level) return;
    if (button.dataset.action === 'play') LG.play.open(level);
    else if (button.dataset.action === 'share') share(level);
    else if (button.dataset.action === 'edit') edit(level);
    else remove(index);
  }

  // ---------- экран ----------

  function renderOptions() {
    dom.editorMirror.checked = editor.mirror;
    dom.editorDark.checked = editor.dark;
    dom.editorEffect.value = editor.effect;
  }

  function onMirrorChange() {
    editor.mirror = dom.editorMirror.checked;
    if (editor.mirror) {
      // Разрывы становятся парными, а вход и выход уходят с оси.
      const pairs = new Map();
      for (const [ax, ay, bx, by] of editor.breaks) {
        for (const [a, b] of [[[ax, ay], [bx, by]], [mirrorPoint(editor, [ax, ay]), mirrorPoint(editor, [bx, by])]]) {
          pairs.set(edgeKey(a, b), [...a, ...b]);
        }
      }
      editor.breaks = [...pairs.values()];
      for (const field of ['start', 'end']) {
        if (editor[field] && same(editor[field], mirrorPoint(editor, editor[field]))) editor[field] = null;
      }
      if (editor.start && editor.end && same(editor.start, mirrorPoint(editor, editor.end))) editor.end = null;
    } else {
      for (const hex of editor.hexes) delete hex.color;
    }
    dirty = true;
    changed();
  }

  function reset(n) {
    editor = createEditor(n);
    renderOptions();
    editingId = null;
    dirty = false;
    setTool('start');
    changed();
  }

  function onSizeChange() {
    const n = Number(dom.editorSize.value);
    const hasContent = editor.start || editor.end || editor.breaks.length || countSigns(editor);
    if (hasContent && !window.confirm('При смене размера поле очистится. Продолжить?')) {
      dom.editorSize.value = String(editor.n);
      return;
    }
    reset(n);
  }

  function open() {
    LG.app.setView('editor');
    dom.editorSize.value = String(editor.n);
    draw();
    renderHint();
    renderSaved();
  }

  function bind() {
    editor = createEditor(DEFAULT_SIZE);
    dom.editorCanvas.addEventListener('pointerdown', onPointerDown);
    dom.toolRow.addEventListener('click', (event) => {
      const button = event.target.closest('.tool-btn');
      if (!button) return;
      setTool(button.dataset.tool);
      sound.click();
    });
    for (const [value, label] of [['', 'Нет'], ...Object.entries(EFFECTS)]) {
      dom.editorEffect.append(new Option(label, value));
    }
    dom.editorMirror.addEventListener('change', onMirrorChange);
    dom.editorDark.addEventListener('change', () => {
      editor.dark = dom.editorDark.checked;
      dirty = true;
      draw();
    });
    dom.editorEffect.addEventListener('change', () => {
      editor.effect = dom.editorEffect.value;
      dirty = true;
    });
    dom.editorSize.addEventListener('change', onSizeChange);
    dom.editorName.addEventListener('input', () => {
      dirty = true;
    });
    dom.editorTest.addEventListener('click', check);
    dom.editorSave.addEventListener('click', save);
    dom.editorShare.addEventListener('click', shareCurrent);
    dom.shareClose.addEventListener('click', closeShare);
    dom.shareOverlay.addEventListener('click', (event) => {
      if (event.target === dom.shareOverlay) closeShare();
    });
    dom.shareCopy.addEventListener('click', copyLink);
    dom.shareSend.addEventListener('click', sendLink);
    dom.shareLink.addEventListener('focus', () => dom.shareLink.select());
    dom.editorClear.addEventListener('click', () => {
      if (!canDiscard()) return;
      reset(editor.n);
      dom.editorName.value = '';
    });
    dom.savedLevels.addEventListener('click', onSavedClick);
  }

  LG.editor = { bind, open, draw, edit, toLevel, closeShare };
})(window.LineGarden);
