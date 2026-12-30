'use strict';

// Обратный отсчёт режима «Испытание». Паузы независимы: таймер идёт,
// только когда не осталось ни одной причины стоять.
(function (LG) {
  const { pad2 } = LG.core;
  const { dom } = LG;

  const URGENT_SECONDS = 15;

  const pauses = new Set();
  let remaining = 0; // секунды
  let deadline = 0; // Date.now() окончания или 0, если таймер стоит
  let handle = 0;
  let active = false;
  let onExpire = null;

  function render() {
    const total = Math.max(0, Math.ceil(remaining));
    dom.timer.textContent = `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
    dom.timer.classList.toggle('is-urgent', total <= URGENT_SECONDS);
  }

  function halt() {
    clearInterval(handle);
    if (deadline) remaining = Math.max(0, (deadline - Date.now()) / 1000);
    deadline = 0;
  }

  function run() {
    if (!active || deadline || pauses.size) return;
    deadline = Date.now() + remaining * 1000;
    handle = setInterval(tick, 250);
  }

  function tick() {
    remaining = Math.max(0, (deadline - Date.now()) / 1000);
    render();
    if (remaining > 0) return;
    stop();
    onExpire();
  }

  function start(seconds, callback) {
    stop();
    active = true;
    remaining = seconds;
    onExpire = callback;
    dom.timer.hidden = false;
    render();
    run();
  }

  /** Останавливает отсчёт; оставшееся время остаётся на экране. */
  function stop() {
    halt();
    active = false;
  }

  function hide() {
    stop();
    dom.timer.hidden = true;
  }

  /** Добавляет секунды к идущему или стоящему отсчёту. */
  function add(seconds) {
    halt();
    remaining += seconds;
    render();
    run();
  }

  function setPaused(reason, paused) {
    if (paused) {
      pauses.add(reason);
      halt();
    } else {
      pauses.delete(reason);
      run();
    }
  }

  LG.timer = { start, stop, hide, add, setPaused, remaining: () => remaining };
})(window.LineGarden);
