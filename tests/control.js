'use strict';

// Тесты управления: виртуальная мышь ведёт линию по решению каждого уровня
// кампании с разной скоростью. Время и кадры поддельные, браузер не нужен:
//   node tests/control.js             все тесты
//   node tests/control.js откат выход  только они
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const SIZE = 560; // ширина доски, px
const MOUSE_MS = 8;
const FRAME_MS = 16;

let now = 0;
let frames = [];
let settleMs = 0; // сколько шарик докатывался после последнего отпускания
const context = vm.createContext({
  performance: { now: () => now },
  requestAnimationFrame: (callback) => frames.push(callback),
  cancelAnimationFrame: () => {
    frames = [];
  },
});
context.window = context;
const load = (file) =>
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
['levels.js', 'js/core.js', 'js/rules.js', 'js/render.js'].forEach(load);
const LG = context.LineGarden;
LG.state = { level: null, path: [], drawing: false };
LG.dom = { board: { getBoundingClientRect: () => ({ left: 0, top: 0, width: SIZE }) } };
load('js/ball.js');
const { LEVELS } = context.LINE_GARDEN;
const { state, ball, core } = LG;

function advance(ms) {
  for (let i = 0; i < ms; i++) {
    now++;
    if (now % FRAME_MS) continue;
    const due = frames;
    frames = [];
    due.forEach((callback) => callback(now));
  }
}

/** Ведёт мышь по точкам (в клетках) и отпускает. Возвращает линию. */
function drag(level, points, speed, jitter = 0, onFrame = () => {}) {
  const rng = core.mulberry32(5);
  const g = LG.render.geometry(SIZE, level.n);
  const at = ([x, y]) => {
    const [px, py] = g.px([x + (rng() - 0.5) * jitter, y + (rng() - 0.5) * jitter]);
    return { x: px, y: py };
  };
  Object.assign(state, { level, path: [level.start], drawing: true });
  ball.start(at(points[0]), onFrame);
  const total = points.length - 1;
  for (let done = 0; done < total; ) {
    advance(MOUSE_MS);
    done = Math.min(total, done + (speed * MOUSE_MS) / 1000);
    const i = Math.min(total - 1, Math.floor(done));
    const [a, b] = [points[i], points[i + 1]];
    ball.steerTo(at([a[0] + (b[0] - a[0]) * (done - i), a[1] + (b[1] - a[1]) * (done - i)]));
  }
  let finished = false;
  const released = now;
  ball.release(() => {
    finished = true;
    settleMs = now - released;
  });
  advance(3000);
  assert(finished, 'шарик не остановился после отпускания');
  state.drawing = false;
  ball.stop();
  return state.path;
}

const text = (line) => line.map(core.key).join(' ');

const tests = {};
for (const speed of [2, 5, 7, 10, 15, 25]) {
  for (const jitter of [0, 0.06, 0.3]) {
    tests[`все уровни: ${speed} клеток/с, дрожание ${jitter}`] = () => {
      const lost = LEVELS.filter((level) => text(drag(level, level.solution, speed, jitter)) !== text(level.solution));
      assert(!lost.length, `линия потеряна на уровнях: ${lost.map((level) => level.id).join(', ')}`);
    };
  }
}

/** Скорость шарика в каждом кадре на прямой в 8 клеток, клеток/с. */
function straightSpeeds(speed) {
  const level = { n: 9, start: [0, 4], end: [8, 4], breaks: [], solution: [] };
  const { step } = LG.render.geometry(SIZE, 9);
  const xs = [];
  drag(level, [0, 1, 2, 3, 4, 5, 6, 7, 8].map((x) => [x, 4]), speed, 0, () => xs.push(ball.position()[0] / step));
  return xs.slice(1).map((x, i) => ((x - xs[i]) * 1000) / FRAME_MS);
}

for (const speed of [3, 6, 10, 15, 25]) {
  tests[`плавность: ${speed} клеток/с`] = () => {
    const speeds = straightSpeeds(speed);
    const top = Math.max(...speeds);
    const jerk = Math.max(...speeds.slice(1, -3).map((v, i) => Math.abs(v - speeds[i])));
    // Середина пути: шарик не должен притормаживать на узлах.
    const middle = speeds.slice(Math.floor(speeds.length * 0.3), Math.floor(speeds.length * 0.7));
    const dip = Math.min(...middle) / Math.max(...middle);
    const report = `скорость до ${top.toFixed(1)}, скачок ${jerk.toFixed(1)}, провал ${dip.toFixed(2)}, докат ${settleMs} мс`;
    assert(top <= 12.1 && jerk <= 3 && dip >= 0.6 && settleMs <= 500, report);
    if (process.argv.includes('-v')) console.log('  ' + report);
  };
}

const open = { n: 5, start: [0, 2], end: [4, 0], breaks: [], solution: [] };
tests['упор в стену не копит движение'] = () => {
  // Долго давим влево в край панели, затем идём вверх на две клетки.
  const push = [[0, 2], [-1, 2], [-2, 2], [-3, 2], [-3, 1], [-3, 0]];
  assert.equal(text(drag(open, push, 10)), '0,2 0,1 0,0');
};
tests['откат убирает линию'] = () => {
  assert.equal(text(drag(open, [[0, 2], [1, 2], [2, 2], [1, 2], [0, 2]], 12)), '0,2');
};
tests['шарик не проходит через разрыв'] = () => {
  const line = drag({ ...open, breaks: [[1, 2, 2, 2]] }, [[0, 2], [1, 2], [2, 2], [3, 2]], 20);
  assert(!text(line).includes('1,2 2,2'), text(line));
};
tests['срезанный угол у стены: шарик доходит до поворота'] = () => {
  const level = { ...open, breaks: [[1, 2, 1, 3]], start: [1, 3] };
  // Вправо почти на клетку, затем вверх; вверх из (1,3) хода нет.
  assert.equal(text(drag(level, [[1, 3], [1.4, 3], [1.4, 2], [1.4, 1]], 8)), '1,3 2,3 2,2 2,1');
};
tests['в свою линию шарик не въезжает'] = () => {
  const loop = [[0, 2], [1, 2], [2, 2], [2, 1], [1, 1], [1, 2]];
  assert.equal(text(drag(open, loop, 10)), '0,2 1,2 2,2 2,1 1,1');
};
tests['из выхода можно вернуться'] = () => {
  const level = { ...open, end: [2, 0], start: [2, 2] };
  assert.equal(text(drag(level, [[2, 2], [2, 1], [2, 0], [2, -0.3], [2, 0], [2, 1]], 8)), '2,2 2,1');
};

tests['случайные жесты: линия всегда верна, шарик всегда останавливается'] = () => {
  const rng = core.mulberry32(11);
  for (let i = 0; i < 400; i++) {
    const level = LEVELS[i % LEVELS.length];
    const points = [level.start];
    for (let k = 0; k < 12; k++) {
      const [x, y] = points[k];
      points.push([x + (rng() - 0.5) * 4, y + (rng() - 0.5) * 4]);
    }
    const line = drag(level, points, 2 + rng() * 10);
    assert.equal(LG.rules.evaluateLevel(level, line).structural, '', `жест ${i}`);
  }
};

tests['долгий размашистый жест: шарик не отстаёт надолго'] = () => {
  // Быстро водим мышью туда и обратно вдоль прямой и отпускаем.
  const level = { n: 9, start: [0, 4], end: [8, 4], breaks: [], solution: [] };
  for (const speed of [15, 30, 60]) {
    const points = [];
    for (let i = 0; i <= speed * 3; i++) points.push([8 - Math.abs(8 - (i % 16)), 4]);
    drag(level, points, speed);
    if (process.argv.includes('-v')) console.log(`  ${speed} клеток/с: докат ${settleMs} мс`);
    assert(settleMs <= 600, `${speed} клеток/с: докат ${settleMs} мс`);
  }
};

/** Доля кадров, где шарик почти стоит, хотя мышь едет ровно со скоростью speed. */
function stuckShare(level, points, speed, from, to) {
  const g = LG.render.geometry(SIZE, level.n);
  const track = [];
  drag(level, points, speed, 0, () => track.push({ at: ball.position(), now }));
  const begin = track[0].now;
  const part = track.filter((item) => ((item.now - begin) * speed) / 1000 >= from && ((item.now - begin) * speed) / 1000 <= to);
  const slow = part.slice(1).filter((item, i) => {
    const moved = Math.hypot(item.at[0] - part[i].at[0], item.at[1] - part[i].at[1]) / g.step;
    return moved < (0.25 * speed * FRAME_MS) / 1000;
  });
  return slow.length / (part.length - 1);
}

for (const speed of [2, 4, 8]) {
  tests[`откат: ${speed} клеток/с, на перекрёстках шарик не встаёт`] = () => {
    const level = { n: 7, start: [0, 3], end: [6, 0], breaks: [], solution: [] };
    const line = [[0, 3], [1, 3], [2, 3], [3, 3], [4, 3], [5, 3]];
    // Прямой откат и откат через два поворота. Разворот не считается.
    const straight = stuckShare(level, [...line, ...line.slice(0, -1).reverse()], speed, 5.5, 9.5);
    const bent = [[0, 3], [1, 3], [2, 3], [2, 2], [2, 1], [3, 1], [4, 1]];
    const corners = stuckShare(level, [...bent, ...bent.slice(0, -1).reverse()], speed, 6.5, 11.5);
    assert(straight <= 0.02 && corners <= 0.12, `стоит: по прямой ${straight.toFixed(2)}, с поворотами ${corners.toFixed(2)}`);
  };
}
tests['откат с середины ребра: перекрёсток не держит'] = () => {
  const level = { n: 7, start: [0, 3], end: [6, 0], breaks: [], solution: [] };
  const share = stuckShare(level, [[0, 3], [1, 3], [2, 3], [3, 3], [3.6, 3], [2.6, 3], [1.6, 3], [0.6, 3]], 4, 4.4, 6.8);
  assert(share <= 0.02, `стоит ${share.toFixed(2)}`);
};

// Насколько шарик закатился в выход: 1 — полностью.
function exitShare(level) {
  const g = LG.render.geometry(SIZE, level.n);
  const bar = LG.render.exitGeometry(g, level);
  const [x, y] = g.px(level.end);
  const at = ball.position();
  return ((at[0] - x) * bar.dx + (at[1] - y) * bar.dy) / bar.segment;
}
tests['выход: у самого конца линия сама закатывается в него'] = () => {
  // Мышь остановилась чуть раньше узла выхода и кнопку не отпускает.
  for (const end of [[2, 0], [4, 2]]) {
    const level = { n: 5, start: [2, 2], end, breaks: [], solution: [] };
    const g = LG.render.geometry(SIZE, 5);
    const at = (k) => {
      const [x, y] = g.px([2 + ((end[0] - 2) / 2) * k, 2 + ((end[1] - 2) / 2) * k]);
      return { x, y };
    };
    Object.assign(state, { level, path: [level.start], drawing: true });
    ball.start(at(0), () => {});
    for (let k = 0.05; k <= 1.8; k += 0.05) {
      ball.steerTo(at(k));
      advance(MOUSE_MS);
    }
    advance(400);
    assert(exitShare(level) > 0.99, `шарик в выходе на ${exitShare(level).toFixed(2)}`);
    // Обратно он трогается почти сразу.
    for (let k = 1.8; k >= 1.2; k -= 0.05) {
      ball.steerTo(at(k));
      advance(MOUSE_MS);
    }
    advance(200);
    assert(exitShare(level) < 0, 'из выхода не вернуться');
    state.drawing = false;
    ball.stop();
  }
};
tests['выход: отпустили у конца — линия засчитывается, когда вошла целиком'] = () => {
  const level = { n: 5, start: [2, 2], end: [2, 0], breaks: [], solution: [] };
  let share = 0;
  const line = drag(level, [[2, 2], [2, 1], [2, 0.3]], 6, 0, () => {
    share = exitShare(level);
  });
  assert.equal(text(line), '2,2 2,1 2,0');
  assert(share > 0.99, `шарик в выходе на ${share.toFixed(2)}`);
};

/**
 * Живая рука: курсор скрыт, поэтому она смотрит только на шарик. Ведёт с
 * перекосом до slant (радианы) и дрожанием, а поворачивает, когда шарик
 * подходит к нужному узлу. Возвращает, совпала ли линия с решением, число
 * остановок на прямых перекрёстках и наибольшую скорость шарика.
 */
function human(level, speed, slant, seed) {
  const rng = core.mulberry32(seed);
  const g = LG.render.geometry(SIZE, level.n);
  const goal = level.solution;
  const track = []; // пройденный путь шарика в каждом кадре, клеток
  let strayed = false;
  Object.assign(state, { level, path: [level.start], drawing: true });
  let [x, y] = g.px(level.start);
  const ballAt = () => ball.position().map((value) => (value - g.pad) / g.step);
  ball.start({ x, y }, () => {
    const [bx, by] = ballAt();
    const { path: line } = ball.frame();
    const head = line[line.length - 1];
    track.push({ node: line.length, along: Math.abs(bx - head[0]) + Math.abs(by - head[1]) });
    if (line.some((node, i) => !core.same(node, goal[i]))) strayed = true;
  });
  const dirAt = (i) => [goal[i + 1][0] - goal[i][0], goal[i + 1][1] - goal[i][1]];
  let leg = 0;
  let angle = (rng() - 0.5) * 2 * slant;
  const from = now;
  while (now - from < 40000) {
    let end = leg + 1;
    while (end < goal.length - 1 && core.same(dirAt(end), dirAt(leg))) end++;
    const [bx, by] = ballAt();
    const left = Math.abs(goal[end][0] - bx) + Math.abs(goal[end][1] - by);
    if (left < 0.3) {
      if (end === goal.length - 1) break;
      leg = end;
      angle = (rng() - 0.5) * 2 * slant;
    }
    const [dx, dy] = dirAt(leg);
    const wobble = angle + 0.15 * Math.sin(now / 70);
    const move = (speed * g.step * MOUSE_MS) / 1000;
    x += (dx * Math.cos(wobble) - dy * Math.sin(wobble)) * move;
    y += (dy * Math.cos(wobble) + dx * Math.sin(wobble)) * move;
    ball.steerTo({ x: Math.round(x + (rng() - 0.5) * 3), y: Math.round(y + (rng() - 0.5) * 3) });
    advance(MOUSE_MS);
    if (strayed) break;
  }
  ball.release(() => {});
  advance(3000);
  const done = !strayed && text(state.path) === text(goal);
  state.drawing = false;
  ball.stop();
  // Перекрёсток без поворота: кадры, где шарик рядом с узлом.
  let stops = 0;
  let crossings = 0;
  const total = track.map((frame) => frame.node + frame.along);
  for (let node = 2; node < goal.length - 1; node++) {
    if (!core.same(dirAt(node - 1), dirAt(node - 2))) continue;
    const at = total.findIndex((value) => value >= node);
    if (at < 2 || at + 2 >= total.length) continue;
    crossings++;
    // Два соседних кадра почти без движения — остановка.
    for (let i = at - 1; i <= at + 1; i++) {
      if (total[i + 1] - total[i] < (0.25 * speed * FRAME_MS) / 1000) {
        stops++;
        break;
      }
    }
  }
  const peak = Math.max(...total.slice(1).map((value, i) => ((value - total[i]) * 1000) / FRAME_MS));
  return { done, stops, crossings, peak };
}

for (const speed of [2, 4, 5.5]) {
  for (const slant of [0.1, 0.25]) {
    tests[`живая рука: ${speed} клеток/с, перекос ${slant}`] = () => {
      let lost = 0;
      let stops = 0;
      let crossings = 0;
      let runs = 0;
      const peaks = [];
      for (const level of LEVELS) {
        for (let seed = 1; seed <= 4; seed++) {
          const result = human(level, speed, slant, seed * 100 + level.id);
          runs++;
          lost += result.done ? 0 : 1;
          stops += result.stops;
          crossings += result.crossings;
          peaks.push(result.peak);
        }
      }
      const peak = peaks.sort((a, b) => a - b)[runs >> 1];
      const report =
        `сбилась ${lost} из ${runs}, остановок ${stops} на ${crossings} перекрёстках, ` +
        `обычный пик ${peak.toFixed(1)}`;
      if (process.argv.includes('-v')) console.log('  ' + report);
      assert(lost <= runs * 0.02 && stops <= crossings * 0.01 && peak <= 9.5, report);
    };
  }
}

// Аргументы — начала названий: можно запустить только часть тестов.
const only = process.argv.slice(2).filter((arg) => arg !== '-v');
let failed = 0;
for (const [name, test] of Object.entries(tests)) {
  if (only.length && !only.some((prefix) => name.startsWith(prefix))) continue;
  try {
    test();
    console.log(`✓ ${name}`);
  } catch (error) {
    failed++;
    console.error(`✗ ${name}\n  ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
