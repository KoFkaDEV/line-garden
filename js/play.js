'use strict';

// Игровой экран: открытие уровня, ввод линии, проверка и результат.
(function (LG) {
  const { clone, clonePoint, same } = LG.core;
  const { evaluateLevel, mirrorPoint, twinLevel } = LG.rules;
  const { boardGeometry, canvasPoint, nodeAt, exitTip, screenArea, drawBoard } = LG.render;
  const { state, dom, store, ball, timer, sound } = LG;
  const LEVELS = window.LINE_GARDEN.LEVELS;

  const ERROR_PULSE_MS = 1500;
  const DEFAULT_TIME = 180;
  const START_TEXT = 'Нажми на круг и веди линию к выходу';
  const EFFECT_FRAME_MS = 33;
  const FOLLOW_MS = 140; // как быстро картинка догоняет шарик
  const STILL_TIME = 1200; // кадр помех, если система просит не анимировать
  const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Указатель, который ведёт линию. После отпускания null, хотя шарик ещё
  // может докатываться (state.drawing).
  let pointerId = null;
  let pulseStart = 0; // начало вспышки ошибки или 0
  let pulseFrame = 0;
  let wrongCells = []; // клетки нарушенных знаков, мигают вместе с линией
  let wrongHexes = []; // места пропущенных точек, мигают так же
  let focus = null; // точка доски, за которой следит сдвинутая картинка
  let focusTime = 0;
  let pointer = null; // указатель: { raw } на экране и { point } на доске
  let effectFrame = 0;
  let effectDrawn = 0; // когда помехи рисовались в последний раз
  let nextAction = null; // кнопка «Следующий уровень»

  // ---------- отрисовка ----------

  /** Сила красной вспышки от 0 до 1: две волны с затуханием в конце. */
  function errorGlow() {
    if (!pulseStart) return 0;
    const progress = (performance.now() - pulseStart) / ERROR_PULSE_MS;
    if (progress < 0 || progress >= 1) return 0;
    const wave = 0.5 - 0.5 * Math.cos(progress * Math.PI * 4);
    const fade = progress > 0.75 ? (1 - progress) / 0.25 : 1;
    return (0.12 + 0.88 * wave) * fade;
  }

  /** После проверки, верной или нет, линия остаётся внутри выхода. */
  const tipInExit = () => exitTip(dom.board, state.level);

  /** Помехи работают, пока панель не решена. */
  const effectOn = () => Boolean(state.view === 'game' && state.level && state.level.effect && !state.outcome);

  /** Время для помех или undefined, если рисовать их не нужно. */
  function effectTime() {
    if (!effectOn()) return undefined;
    return calmMotion.matches ? STILL_TIME : performance.now();
  }

  /** Картинка плавно догоняет шарик, а без линии возвращается ко входу. */
  function followBall() {
    if (!effectOn()) return;
    const g = boardGeometry(dom.board, state.level.n);
    const start = g.px(state.level.start);
    const now = performance.now();
    if (!focus || calmMotion.matches) {
      focus = start;
    } else {
      const last = state.path[state.path.length - 1];
      const target = ball.position() || (last ? g.px(last) : start);
      const part = 1 - Math.exp((focusTime - now) / FOLLOW_MS);
      focus = focus.map((value, i) => value + (target[i] - value) * part);
    }
    focusTime = now;
  }

  /** Как сейчас показана картинка или null, если она на месте. */
  function currentView() {
    const time = effectTime();
    return time === undefined || !focus ? null : LG.effects.viewAt(state.level, time, focus);
  }

  /** Узел под указателем с учётом сдвига и поворота картинки. */
  function pressedNode(event) {
    const view = currentView();
    if (!view) return nodeAt(event, dom.board, state.level.n);
    const g = boardGeometry(dom.board, state.level.n);
    const rect = dom.board.getBoundingClientRect();
    const { x, y } = LG.effects.toBoard(view, screenArea(g), canvasPoint(event, dom.board));
    return nodeAt({ clientX: x + rect.left, clientY: y + rect.top }, dom.board, state.level.n);
  }

  /**
   * Указатель в координатах доски. Шарику важны только смещения, поэтому на
   * повёрнутой картинке поворачиваем каждое: шарик идёт туда, куда рука.
   */
  function steer(event) {
    const raw = canvasPoint(event, dom.board);
    const view = currentView();
    let move = [raw.x - pointer.raw.x, raw.y - pointer.raw.y];
    if (view) move = LG.effects.turnBack(view, ...move);
    pointer = { raw, point: { x: pointer.point.x + move[0], y: pointer.point.y + move[1] } };
    ball.steerTo(pointer.point);
  }

  function effectStep(now) {
    if (!effectOn()) return;
    effectFrame = requestAnimationFrame(effectStep);
    if (now - effectDrawn < EFFECT_FRAME_MS) return;
    effectDrawn = now;
    draw();
  }

  function startEffect() {
    cancelAnimationFrame(effectFrame);
    if (effectOn() && !calmMotion.matches) effectFrame = requestAnimationFrame(effectStep);
  }

  function draw() {
    const drawing = state.view === 'game' && state.drawing;
    document.body.classList.toggle('is-drawing', drawing);
    if (state.view !== 'game' || !state.level) return;
    const { path, tip } = ball.frame();
    followBall();
    drawBoard(dom.board, state.level, {
      path,
      tip: state.outcome === 'won' || pulseStart ? tipInExit() : tip,
      error: errorGlow(),
      wrong: wrongCells,
      wrongHexes,
      time: effectTime(),
      focus,
      ball: ball.position(),
    });
  }

  // ---------- строка статуса ----------

  function setStatus(text, kind) {
    dom.rulesLine.textContent = text;
    dom.rulesLine.classList.toggle('is-ok', kind === 'ok');
    dom.rulesLine.classList.toggle('is-error', kind === 'error');
  }

  function showProgress() {
    const atEnd = ball.inExit();
    setStatus(atEnd ? 'Отпусти, чтобы проверить' : '');
    if (atEnd) sound.ready();
  }

  // ---------- проверка линии ----------

  function stopPulse() {
    cancelAnimationFrame(pulseFrame);
    pulseStart = 0;
    wrongCells = [];
    wrongHexes = [];
  }

  function pulseStep() {
    if (performance.now() - pulseStart >= ERROR_PULSE_MS) {
      retractLine();
      return;
    }
    draw();
    pulseFrame = requestAnimationFrame(pulseStep);
  }

  /** Прерывает жест, не трогая саму линию. */
  function endGesture() {
    state.drawing = false;
    pointerId = null;
    ball.stop();
    sound.hum('idle');
  }

  function clearLine() {
    endGesture();
    stopPulse();
    state.path = [];
  }

  /** Линия втягивается обратно; статус остаётся прежним. */
  function retractLine() {
    clearLine();
    draw();
    sound.whoosh();
  }

  /** Проверяет законченную линию: победа, ошибка или отмена. */
  function submitLine() {
    const result = evaluateLevel(state.level, state.path);
    if (result.valid) {
      win();
    } else if (result.atEnd) {
      setStatus(result.reason, 'error');
      wrongCells = result.wrong;
      wrongHexes = result.wrongHexes;
      pulseStart = performance.now();
      pulseFrame = requestAnimationFrame(pulseStep);
      sound.fail();
      sound.hum('down');
    } else {
      retractLine();
      setStatus(START_TEXT);
    }
  }

  // ---------- ввод ----------

  function onPointerDown(event) {
    if (state.view !== 'game' || !state.level || state.outcome) return;
    // Линию ведёт один указатель: левая кнопка мыши или первый палец.
    if (pointerId !== null || event.button !== 0 || !event.isPrimary) return;
    const node = pressedNode(event);
    // На зеркальной панели линию можно начать с любого из двух кругов.
    if (node && state.level.mirror && same(mirrorPoint(state.level, node), state.level.start)) {
      state.level = twinLevel(state.level);
    }
    if (!same(node, state.level.start)) return;
    event.preventDefault();
    try {
      dom.board.setPointerCapture(event.pointerId);
    } catch (error) {
      /* синтетические события */
    }
    // Новый жест всегда начинает линию заново, даже если прошлая ещё
    // мигает после ошибки.
    clearLine();
    state.path = [node];
    state.drawing = true;
    sound.start();
    sound.hum('live');
    pointerId = event.pointerId;
    const raw = canvasPoint(event, dom.board);
    pointer = { raw, point: raw };
    ball.start(raw, (nodeReached) => {
      if (nodeReached) showProgress();
      draw();
    });
    showProgress();
    draw();
  }

  function onPointerMove(event) {
    if (!state.drawing || event.pointerId !== pointerId) return;
    // Между кадрами браузер склеивает движения мыши: берём все, чтобы быстрый
    // поворот не превратился в срезанный угол.
    const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [];
    for (const item of events.length ? events : [event]) steer(item);
  }

  function onPointerUp(event) {
    if (!state.drawing || event.pointerId !== pointerId) return;
    // Быстрый жест обгоняет шарик: проверяем, когда он докатится.
    steer(event);
    pointerId = null;
    ball.release(() => {
      endGesture();
      submitLine();
      draw();
    });
  }

  /** Жест прервали (система или потеря окна): линия убирается. */
  function cancelGesture() {
    retractLine();
    setStatus(START_TEXT);
  }

  function onPointerCancel(event) {
    if (state.drawing && event.pointerId === pointerId) cancelGesture();
  }

  /**
   * Встроенный браузер Telegram закрывает сайт свайпом вправо или вниз, если
   * страница не покажет, что жест занят. На Android для этого нужна отмена
   * touchstart (отмены pointerdown мало), на iPhone — смена left, top или
   * transform у панели во время движения. Канва не позиционирована, поэтому
   * left её не сдвигает.
   */
  function guardSwipes() {
    const { board } = dom;
    const release = () => {
      board.style.left = '';
    };
    board.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
    board.addEventListener('touchmove', (event) => {
      if (event.cancelable) event.preventDefault();
      board.style.left = '1px';
    }, { passive: false });
    board.addEventListener('touchend', release);
    board.addEventListener('touchcancel', release);
  }

  // ---------- уровни ----------

  function restart() {
    if (!state.level) return;
    LG.app.closeOverlays();
    dom.result.hidden = true;
    clearLine();
    state.outcome = null;
    setStatus(START_TEXT);
    draw();
    startEffect();
    if (state.level.kind === 'random') return; // время забега общее, его ведёт js/run.js
    if (state.mode === 'challenge') timer.start(state.level.time || DEFAULT_TIME, onTimeout);
    else timer.hide();
  }

  /** index — номер в кампании; для остальных уровней не передаётся. */
  function open(level, index) {
    if (level.kind !== 'random') LG.run.stop();
    state.level = clone(level);
    focus = null;
    state.levelIndex = index === undefined ? -1 : index;
    const name = level.name || 'Без названия';
    dom.levelName.textContent = index === undefined ? name : `${index + 1}. ${name}`;
    dom.hint.textContent = level.tip || '';
    LG.app.setView('game');
    restart();
  }

  function openCampaign(index) {
    if (!LEVELS[index]) return;
    LG.menu.showSectionOf(index);
    open(LEVELS[index], index);
  }

  /** Уходим с экрана: останавливаем всё, что могло продолжаться. */
  function leave() {
    LG.run.stop();
    clearLine();
    sound.hum('off');
    timer.hide();
    state.level = null;
    state.levelIndex = -1;
    state.outcome = null;
    document.body.classList.remove('is-drawing');
  }

  // ---------- результат ----------

  /** Кнопки под панелью. Сама панель с решением остаётся на виду. */
  function showResult(next) {
    dom.resultNext.hidden = !next;
    dom.resultRetry.classList.toggle('btn--primary', !next);
    nextAction = next || null;
    dom.result.hidden = false;
    (next ? dom.resultNext : dom.resultRetry).focus({ preventScroll: true });
  }

  function win() {
    state.outcome = 'won';
    if (state.level.kind === 'random') {
      setStatus(LG.run.solved(), 'ok');
      draw();
      sound.ok();
      return;
    }
    timer.stop();
    setStatus(state.mode === 'challenge' ? `Решено, осталось ${dom.timer.textContent}` : 'Решено', 'ok');
    draw();
    sound.ok();
    const index = state.levelIndex;
    if (index >= 0) {
      const done = state.progress[state.mode];
      if (!done.includes(state.level.id)) {
        done.push(state.level.id);
        if (!store.saveProgress()) LG.toast('Прогресс не сохранён: браузер запретил хранение данных');
      }
      const line = state.level.flipped ? state.path.map((point) => mirrorPoint(state.level, point)) : state.path;
      store.saveLine(state.level.id, clone(line));
    }
    const hasNext = index >= 0 && index + 1 < LEVELS.length;
    showResult(hasNext ? () => openCampaign(index + 1) : null);
  }

  function onTimeout() {
    if (!state.level || state.outcome) return;
    clearLine();
    state.outcome = 'timeout';
    draw();
    sound.bad();
    sound.hum('down');
    setStatus('Время вышло', 'error');
    if (state.level.kind !== 'random') showResult(null);
  }

  function bind() {
    dom.board.addEventListener('pointerdown', onPointerDown);
    guardSwipes();
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    // Потеряли окно посреди линии — курсор и рисование не должны залипнуть.
    window.addEventListener('blur', () => {
      if (pointerId !== null) cancelGesture();
    });
    dom.resultRetry.addEventListener('click', restart);
    dom.resultNext.addEventListener('click', () => {
      if (nextAction) LG.app.morph(nextAction, dom.board);
    });
  }

  /** Для отладки и тестов: проверяет готовую линию, как после отпускания. */
  function playPath(path) {
    clearLine();
    state.outcome = null;
    state.path = path.map(clonePoint);
    submitLine();
    draw();
    return state.outcome === 'won';
  }

  LG.play = { bind, draw, open, openCampaign, restart, leave, playPath, expire: onTimeout };
})(window.LineGarden);
