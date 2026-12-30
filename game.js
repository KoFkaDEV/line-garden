'use strict';

// Точка входа: переключает экраны, вешает общие события и запускает игру.
// Сами модули лежат в js/ и подключаются в index.html по порядку.
(function (LG) {
  const { storage, state, dom, store, timer, menu, play, editor, sound, toast } = LG;
  const { KEYS } = storage;

  // ---------- экраны ----------

  const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /**
   * Плавно меняет экран: панель from вырастает в ту, что вернёт to(). Без
   * поддержки браузера и при спокойной анимации экран меняется сразу.
   */
  function morph(change, from, to = () => dom.board) {
    if (!document.startViewTransition || calmMotion.matches || document.hidden) {
      change();
      return;
    }
    const mark = (canvas, name) => {
      if (canvas) canvas.style.viewTransitionName = name;
    };
    let target = null;
    mark(from, 'panel');
    const transition = document.startViewTransition(() => {
      mark(from, '');
      change();
      target = to();
      mark(target, 'panel');
    });
    transition.ready.catch(() => {}); // переход прервал следующий
    transition.finished.finally(() => mark(target, ''));
  }

  /** Из игры в меню: панель возвращается на своё место в ряду. */
  function backToMenu() {
    const index = state.levelIndex;
    const inGame = state.view === 'game';
    morph(showMenu, inGame ? dom.board : null, () => (inGame ? menu.cardCanvas(index) : null));
  }

  function setView(view) {
    closeOverlays();
    if (view !== 'game') play.leave();
    state.view = view;
    document.body.dataset.view = view;
    if (view !== 'menu') document.body.classList.add('is-returning');
    dom.menuView.hidden = view !== 'menu';
    dom.gameView.hidden = view !== 'game';
    dom.editorView.hidden = view !== 'editor';
    window.scrollTo(0, 0);
  }

  function showMenu() {
    // Вышли из чужого уровня: после обновления страницы он не должен вернуться.
    if (LG.share.isLink(window.location.hash)) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setView('menu');
    menu.render();
  }

  /** Открывает уровень из адреса страницы. Возвращает false, если его там нет. */
  function openShared() {
    if (!LG.share.isLink(window.location.hash)) return false;
    const level = LG.share.fromHash(window.location.hash);
    if (level) play.open(level);
    else toast('Ссылка на уровень повреждена, попроси прислать её ещё раз');
    return Boolean(level);
  }

  // ---------- окна ----------

  /** Пока открыта справка, время в «Испытании» стоит. */
  function toggleHelp(open) {
    dom.helpOverlay.hidden = !open;
    timer.setPaused('help', open);
  }

  function toggleRandom(open) {
    dom.randomOverlay.hidden = !open;
  }

  function toggleChanges(open) {
    dom.changesOverlay.hidden = !open;
    if (open) {
      showChange(0);
      dom.changesVersions.scrollTo(0, 0);
      dom.changesClose.focus();
    } else if (dom.changesOverlay.contains(document.activeElement)) {
      dom.versionBtn.focus();
    }
  }

  /** Показывает справа, что изменилось в выбранной версии. */
  function showChange(index) {
    const { version, items } = window.LINE_GARDEN_CHANGES[index];
    [...dom.changesVersions.children].forEach((button, i) => {
      button.setAttribute('aria-current', String(i === index));
    });
    const heading = document.createElement('h3');
    heading.textContent = `Версия ${version}`;
    const list = document.createElement('ul');
    for (const text of items) {
      const item = document.createElement('li');
      item.textContent = text;
      list.append(item);
    }
    dom.changesList.replaceChildren(heading, list);
    dom.changesList.scrollTop = 0;
  }

  function renderChanges() {
    dom.versionBtn.textContent = `Версия ${window.LINE_GARDEN_CHANGES[0].version}`;
    window.LINE_GARDEN_CHANGES.forEach(({ version }, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = version;
      button.addEventListener('click', () => {
        showChange(index);
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
      dom.changesVersions.append(button);
    });
  }

  function closeOverlays() {
    toggleChanges(false);
    toggleHelp(false);
    toggleRandom(false);
    editor.closeShare();
  }

  let lastProfile = 'flow';

  function openRandom(profile) {
    lastProfile = profile;
    const level = LG.generator.generateRandom(profile, Date.now());
    if (level) play.open(level);
    else toast('Не получилось собрать уровень, попробуй ещё раз');
  }

  // ---------- настройки ----------

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    const label = theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему';
    dom.themeBtn.setAttribute('aria-label', label);
    dom.themeBtn.title = label;
  }

  // Тему запоминаем только по выбору игрока, иначе берём системную.
  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    storage.write(KEYS.theme, state.theme);
  }

  function setMode(mode) {
    state.mode = mode;
    storage.write(KEYS.mode, mode);
    menu.render();
  }

  function renderSound() {
    const label = sound.enabled ? 'Выключить звук' : 'Включить звук';
    dom.soundBtn.classList.toggle('is-off', !sound.enabled);
    dom.soundBtn.setAttribute('aria-label', label);
    dom.soundBtn.title = label;
  }

  function toggleSound() {
    sound.enabled = !sound.enabled;
    storage.write(KEYS.sound, sound.enabled ? 'on' : 'off');
    sound.click();
    sound.syncHum();
    renderSound();
  }

  function resetProgress() {
    if (!window.confirm('Стереть все пройденные уровни в обоих режимах? Вернуть их нельзя.')) return;
    const saved = store.resetProgress();
    menu.render();
    toast(saved ? 'Прогресс сброшен' : 'Не сброшено: браузер запретил хранение данных');
  }

  // ---------- события ----------

  const onClick = (element, handler) => element.addEventListener('click', () => handler());

  function closeOnBackdrop(overlay, close) {
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
  }

  function bind() {
    onClick(dom.brandBtn, backToMenu);
    onClick(dom.menuBtn, backToMenu);
    onClick(dom.editorBackBtn, backToMenu);
    onClick(dom.resultMenu, backToMenu);
    onClick(dom.continueBtn, () => {
      const index = menu.continueIndex();
      morph(() => play.openCampaign(index), menu.cardCanvas(index));
    });
    onClick(dom.editorBtn, () => morph(() => editor.open(), null, () => null));
    onClick(dom.themeBtn, () => morph(toggleTheme, null, () => null));
    onClick(dom.soundBtn, toggleSound);
    onClick(dom.resetProgressBtn, resetProgress);
    document.querySelectorAll('.mode-btn').forEach((button) => {
      onClick(button, () => setMode(button.dataset.mode));
    });

    onClick(dom.helpBtn, () => toggleHelp(true));
    onClick(dom.helpClose, () => toggleHelp(false));
    closeOnBackdrop(dom.helpOverlay, () => toggleHelp(false));
    onClick(dom.versionBtn, () => toggleChanges(true));
    onClick(dom.changesClose, () => toggleChanges(false));
    closeOnBackdrop(dom.changesOverlay, () => toggleChanges(false));
    onClick(dom.randomBtn, () => toggleRandom(true));
    onClick(dom.randomClose, () => toggleRandom(false));
    closeOnBackdrop(dom.randomOverlay, () => toggleRandom(false));
    document.querySelectorAll('.random-option').forEach((button) => {
      onClick(button, () => morph(() => openRandom(button.dataset.profile), null));
    });

    dom.campaign.addEventListener('click', (event) => {
      const row = event.target.closest('.level');
      if (!row) return;
      if (row.dataset.custom === undefined) {
        morph(() => play.openCampaign(Number(row.dataset.level)), row.querySelector('canvas'));
        return;
      }
      const level = store.readCustom()[Number(row.dataset.custom)];
      if (level) morph(() => play.open(level), row.querySelector('canvas'));
    });

    window.addEventListener('resize', () => {
      menu.draw();
      play.draw();
      editor.draw();
    });
    window.addEventListener('hashchange', openShared);
    document.addEventListener('visibilitychange', () => {
      timer.setPaused('hidden', document.hidden);
      sound.syncHum();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!dom.changesOverlay.hidden) toggleChanges(false);
      else if (!dom.helpOverlay.hidden) toggleHelp(false);
      else if (!dom.shareOverlay.hidden) editor.closeShare();
      else toggleRandom(false);
    });

    menu.bind();
    play.bind();
    editor.bind();
  }

  // ---------- запуск ----------

  LG.app = { setView, morph, closeOverlays, showMenu, nextRandom: () => openRandom(lastProfile) };

  store.load();
  renderChanges();
  applyTheme(state.theme);
  renderSound();
  bind();
  if (!openShared()) showMenu();

  // Модули видны снаружи только с ?debug в адресе.
  if (!new URLSearchParams(window.location.search).has('debug')) delete window.LineGarden;
})(window.LineGarden);
