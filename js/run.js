'use strict';

// Забег по случайным панелям: общее время, очки за каждую решённую панель и
// три пропуска. Заканчивается, когда выходит время или игрок уходит в меню.
(function (LG) {
  const { state, dom, store, timer, sound } = LG;
  const { generateRandom, pointsOf } = LG.generator;

  const SKIPS = 3;
  const NEXT_MS = 1300; // решённая панель остаётся на виду

  // time — секунды на забег, bonus — секунды за решённую панель.
  const DIFFICULTIES = {
    novice: { name: 'Начинающий', time: 10 * 60, bonus: 10 },
    classic: { name: 'Классика', time: 15 * 60, bonus: 30 },
    advanced: { name: 'Продвинутый', time: 20 * 60, bonus: 60 },
    master: { name: 'Мастер', time: 25 * 60, bonus: 60 },
  };

  let run = null; // { difficulty, score, solved, skips, points, variant, best }
  let nextHandle = 0;

  /** «1 очко», «2 очка», «5 очков». */
  function plural(count, [one, few, many]) {
    const tens = count % 100;
    const units = count % 10;
    if (tens > 10 && tens < 20) return `${count} ${many}`;
    if (units === 1) return `${count} ${one}`;
    return `${count} ${units >= 2 && units <= 4 ? few : many}`;
  }
  const points = (count) => plural(count, ['очко', 'очка', 'очков']);
  const panels = (count) => plural(count, ['панель', 'панели', 'панелей']);

  function render() {
    dom.runScore.textContent = points(run.score);
    dom.skipBtn.textContent = run.skips ? `Пропустить, осталось ${run.skips}` : 'Пропусков не осталось';
    dom.skipBtn.disabled = !run.skips || Boolean(state.outcome);
  }

  function next() {
    clearTimeout(nextHandle);
    const level = generateRandom(run.difficulty, Date.now(), run.variant);
    if (!level) {
      // Такого не бывает на практике, но забег не должен зависнуть.
      nextHandle = setTimeout(next, 50);
      return;
    }
    run.variant = level.variant;
    run.points = pointsOf(level);
    level.name = `Панель ${run.solved + SKIPS - run.skips + 1}`;
    level.tip = `Даёт ${points(run.points)}`;
    LG.play.open(level);
    render();
    timer.setPaused('next', false);
  }

  function start(difficulty) {
    stop();
    const { time } = DIFFICULTIES[difficulty];
    run = { difficulty, score: 0, solved: 0, skips: SKIPS, variant: -1, best: store.record(difficulty).score };
    timer.setPaused('next', true);
    timer.start(time, finish);
    next();
    dom.runScore.hidden = false;
    dom.skipBtn.hidden = false;
  }

  /** Панель решена: очки, время и следующая панель. Отсчёт пока стоит. */
  function solved() {
    const { bonus } = DIFFICULTIES[run.difficulty];
    timer.setPaused('next', true);
    timer.add(bonus);
    run.score += run.points;
    run.solved++;
    store.saveRecord(run.difficulty, run.score, run.solved);
    render();
    nextHandle = setTimeout(next, NEXT_MS);
    return `+${points(run.points)}, +${bonus === 60 ? '1 минута' : `${bonus} секунд`}`;
  }

  function skip() {
    if (!run || !run.skips || state.outcome) return;
    run.skips--;
    timer.setPaused('next', true);
    sound.click();
    next();
  }

  function finish() {
    LG.play.expire();
    const { score, solved: count, best, difficulty } = run;
    const isRecord = score > best;
    dom.runTitle.textContent = 'Время вышло';
    dom.runTotal.textContent = points(score);
    dom.runDetails.textContent = `${DIFFICULTIES[difficulty].name}, решено: ${panels(count)}`;
    dom.runBest.textContent = isRecord ? 'Это новый рекорд' : best ? `Рекорд: ${points(best)}` : '';
    render();
    dom.runOverlay.hidden = false;
    dom.runAgain.focus();
  }

  /** Убирает всё, что относится к забегу. Рекорд уже записан. */
  function stop() {
    clearTimeout(nextHandle);
    timer.setPaused('next', false);
    if (!run) return;
    run = null;
    timer.hide();
    dom.runScore.hidden = true;
    dom.skipBtn.hidden = true;
    dom.runOverlay.hidden = true;
  }

  /** Спрашивает, прежде чем бросить начатый забег. */
  function canLeave() {
    if (!run || !run.solved || !dom.runOverlay.hidden) return true;
    timer.setPaused('ask', true);
    const leave = window.confirm(`Закончить забег? Сейчас у тебя ${points(run.score)}.`);
    timer.setPaused('ask', false);
    return leave;
  }

  /** Рекорды в окне выбора сложности. */
  function renderRecords() {
    document.querySelectorAll('.random-option').forEach((button) => {
      const { score } = store.record(button.dataset.difficulty);
      button.querySelector('.random-best').textContent = score ? `Рекорд: ${points(score)}` : '';
    });
  }

  LG.run = { DIFFICULTIES, start, solved, skip, stop, canLeave, renderRecords, again: () => start(run.difficulty), active: () => Boolean(run) };
})(window.LineGarden);
