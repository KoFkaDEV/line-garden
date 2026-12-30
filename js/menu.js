'use strict';

// Главное меню: переключатель разделов и панели выбранного раздела. Панели
// соединены кабелем: он загорается за каждой решённой.
(function (LG) {
  const { state, dom, store } = LG;
  const { drawBoard, exitTip } = LG.render;
  const { LEVELS, SECTIONS } = window.LINE_GARDEN;

  const MODE_NOTES = {
    calm: '',
    challenge: 'На каждый уровень даётся несколько минут. Прогресс считается отдельно.',
  };

  const PREVIEW_TIME = 1200; // кадр помех для миниатюры
  const CUSTOM = 'custom'; // вкладка «Мои уровни»

  let section = null; // открытая вкладка: номер раздела или CUSTOM
  let shown = null; // раздел, панели которого уже включались
  let previews = []; // { canvas, level, path } — что перерисовать при resize

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const doneSet = () => new Set(state.progress[state.mode]);

  /** Уровень открыт, если пройден он сам или предыдущий. */
  const isUnlocked = (index, done) =>
    index === 0 || done.has(LEVELS[index].id) || done.has(LEVELS[index - 1].id);

  function draw() {
    if (state.view !== 'menu') return;
    placeMark();
    for (const { canvas, level, path } of previews) {
      const tip = path ? exitTip(canvas, level) : null;
      // Нерешённая повреждённая панель и в меню выглядит повреждённой.
      drawBoard(canvas, level, { path, tip, time: level.effect && !path ? PREVIEW_TIME : undefined });
    }
  }

  /** Круг на маршруте переезжает к открытому разделу. */
  function placeMark() {
    const tab = document.getElementById(`tab-${section}`);
    if (tab) dom.routeMark.style.translate = `${tab.offsetLeft}px ${tab.offsetTop}px`;
  }

  /** Миниатюра уровня: из неё вырастает игровая панель. */
  const cardCanvas = (index) => dom.campaign.querySelector(`[data-level="${index}"] canvas`);

  function levelCard({ level, label, data, locked, done, path }) {
    const card = element('button', 'level');
    card.type = 'button';
    card.disabled = Boolean(locked);
    card.classList.toggle('is-done', Boolean(done));
    Object.assign(card.dataset, data);
    const canvas = element('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    card.append(canvas, element('span', 'level-name', label));
    if (done || locked) card.append(element('span', 'sr-only', done ? ', решён' : ', откроется после предыдущего'));
    previews.push({ canvas, level, path });
    return card;
  }

  const sectionOf = (index) =>
    SECTIONS.findIndex((item) => index >= item.start && index < item.start + item.count);

  /** share — какая часть раздела пройдена, от 0 до 1. */
  function tabButton(id, title, count, share) {
    const active = id === section;
    const tab = element('button', 'tab');
    tab.type = 'button';
    tab.id = `tab-${id}`;
    tab.dataset.section = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(active));
    tab.setAttribute('aria-controls', 'campaign');
    tab.tabIndex = active ? 0 : -1;
    tab.style.setProperty('--done', share);
    tab.append(element('span', '', title), element('span', 'tab-count', count));
    return tab;
  }

  function campaignCard(index, done) {
    const level = LEVELS[index];
    const solved = done.has(level.id);
    return levelCard({
      level,
      label: `${index + 1}. ${level.name}`,
      data: { level: index },
      locked: !isUnlocked(index, done),
      done: solved,
      path: solved ? state.lines[level.id] : null,
    });
  }

  function render() {
    const done = doneSet();
    const custom = store.readCustom();
    const next = continueIndex();
    if (section === null || (section === CUSTOM && !custom.length)) section = sectionOf(next);

    const tabs = SECTIONS.map((item, id) => {
      const solved = LEVELS.slice(item.start, item.start + item.count).filter((level) => done.has(level.id)).length;
      return tabButton(id, item.title, `${solved}/${item.count}`, solved / item.count);
    });
    if (custom.length) tabs.push(tabButton(CUSTOM, 'Мои уровни', String(custom.length), 0));
    dom.sectionTabs.replaceChildren(...tabs);
    dom.campaign.setAttribute('aria-labelledby', `tab-${section}`);

    previews = [];
    const list = element('div', 'levels');
    if (section === CUSTOM) {
      list.append(
        ...custom.map((level, index) =>
          levelCard({ level, label: level.name || 'Без названия', data: { custom: index } })
        )
      );
      dom.campaign.replaceChildren(list);
    } else {
      const { start, count, note } = SECTIONS[section];
      list.classList.add('levels--wired');
      for (let index = start; index < start + count; index++) list.append(campaignCard(index, done));
      dom.campaign.replaceChildren(element('p', 'section-note', note), list);
    }

    // Панели включаются по очереди, только когда раздел открыли заново.
    if (shown !== section) {
      list.classList.add('levels--enter');
      [...list.children].forEach((card, i) => card.style.setProperty('--i', i));
    }
    shown = section;

    const completed = LEVELS.filter((level) => done.has(level.id)).length;
    dom.menuView.style.setProperty('--done', completed / LEVELS.length);
    dom.saveNote.textContent = `Решено ${completed} из ${LEVELS.length}`;
    dom.modeNote.textContent = MODE_NOTES[state.mode];
    if (completed >= LEVELS.length) dom.continueBtn.textContent = 'Начать сначала';
    else dom.continueBtn.textContent = completed ? `Продолжить с уровня ${next + 1}` : 'Начать игру';
    document.querySelectorAll('.mode-btn').forEach((button) => {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    draw();
  }

  /** Первый непройденный уровень; если пройдены все — первый. */
  function continueIndex() {
    const done = doneSet();
    return Math.max(0, LEVELS.findIndex((level) => !done.has(level.id)));
  }

  /** Возврат в меню откроет раздел, в котором игрок только что был. */
  function showSectionOf(index) {
    section = sectionOf(index);
  }

  function select(id) {
    section = id === CUSTOM ? CUSTOM : Number(id);
    render();
    document.getElementById(`tab-${section}`).focus({ preventScroll: true });
    LG.sound.click();
  }

  function bind() {
    dom.sectionTabs.addEventListener('click', (event) => {
      const tab = event.target.closest('.tab');
      if (tab) select(tab.dataset.section);
    });
    // Стрелки переключают вкладки, как принято для списка вкладок.
    dom.sectionTabs.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const tabs = [...dom.sectionTabs.children];
      const from = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
      select(tabs[(from + step + tabs.length) % tabs.length].dataset.section);
    });
  }

  LG.menu = { bind, render, draw, continueIndex, showSectionOf, cardCanvas };
})(window.LineGarden);
