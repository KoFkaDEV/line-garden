'use strict';

// Тесты правил, решателя, генератора и уровней. Зависимостей нет:
//   node tests/run.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const context = vm.createContext({ performance, setTimeout, btoa, atob, TextEncoder, TextDecoder });
context.window = context;
for (const file of ['levels.js', 'js/core.js', 'js/rules.js', 'js/share.js', 'js/solver.js', 'js/generator.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
}
const { core, rules, share, solver, generator } = context.LineGarden;
const { LEVELS, SECTIONS } = context.LINE_GARDEN;

const level = (extra) => ({ n: 3, start: [0, 2], end: [2, 0], breaks: [], ...core.cloneSigns({}), ...extra });
// Линия по диагонали-лесенке делит поле 2 × 2 на области из одной и трёх клеток.
const STAIRS = [[0, 2], [0, 1], [1, 1], [1, 0], [2, 0]];
const accepts = (extra, line = STAIRS) => rules.evaluateLevel(level(extra), line).valid;
const dot = (x, y, color) => ({ cell: [x, y], color });

const tests = {
  'ссылка: уровень возвращается таким же'() {
    const fields = ['n', 'start', 'end', 'mirror', 'dark', 'effect', 'breaks', 'hexes', ...core.SIGN_KINDS];
    // Порядок разрывов и клеток фигуры правилам безразличен.
    const plain = (item) => JSON.stringify(fields.map((field) => {
      if (field === 'breaks') return item.breaks.map(([a, b, c, d]) => core.edgeKey([a, b], [c, d]));
      if (field === 'shapes') return item.shapes.map((sign) => [sign.cell, rules.cellsSignature(sign.cells), !!sign.tilt, !!sign.hollow]);
      if (field === 'mirror' || field === 'dark') return !!item[field];
      return item[field] || null;
    }));
    for (const source of LEVELS) {
      const item = { ...source, ...core.cloneSigns(source), breaks: source.breaks || [] };
      const text = share.encode(item);
      assert(/^[\w.-]+A$/.test(text) && !text.includes('_'), `знаки ссылки: ${source.name}`);
      const back = share.decode(text);
      assert(back, `не читается: ${source.name}`);
      assert.strictEqual(plain(back), plain(item));
      assert.strictEqual(back.name, source.name);
      assert(rules.evaluateLevel(back, source.solution).valid, `решение: ${source.name}`);
    }
  },
  'ссылка: повреждённая не открывается и не ломает игру'() {
    const item = { ...LEVELS[30], ...core.cloneSigns(LEVELS[30]), breaks: LEVELS[30].breaks || [] };
    const text = share.encode(item);
    for (const bad of ['', 'A', 'привет', '%%%', text.slice(0, -5), text + 'AAAA']) assert.strictEqual(share.decode(bad), null, bad);
    const rng = core.mulberry32(7);
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-.';
    let opened = 0;
    for (let i = 0; i < 20000; i++) {
      const at = Math.floor(rng() * (text.length - 1));
      const broken = share.decode(text.slice(0, at) + abc[Math.floor(rng() * 64)] + text.slice(at + 1));
      if (broken) {
        opened++;
        assert(broken.n >= 2 && broken.n <= 9);
        rules.evaluateLevel(broken, item.solution);
      }
    }
    assert(opened < 20000 * 0.05, `открылось повреждённых: ${opened}`);
  },
  'версии: растёт одно число, младшие сбрасываются'() {
    vm.runInContext(fs.readFileSync(path.join(root, 'changelog.js'), 'utf8'), context);
    const releases = context.LINE_GARDEN_CHANGES;
    const numbers = releases.map(({ version, items }) => {
      assert(/^\d+\.\d\d\.\d\d$/.test(version), `номер ${version}`);
      assert(items.length && items.every((text) => text.trim()), `описание ${version}`);
      return version.split('.').map(Number);
    });
    for (let i = 1; i < numbers.length; i++) {
      const [major, minor, fix] = numbers[i];
      const next = [[major + 1, 0, 0], [major, minor + 1, 0], [major, minor, fix + 1]].map(String);
      assert(next.includes(String(numbers[i - 1])), `${releases[i - 1].version} после ${releases[i].version}`);
    }
  },
  'линия: разрывы, самопересечения и незаконченный путь'() {
    assert(accepts({}));
    assert(!accepts({ breaks: [[0, 1, 1, 1]] }));
    assert(!accepts({}, STAIRS.slice(0, 3)));
    assert(!accepts({}, [[0, 2], [0, 1], [0, 2], [1, 2], [2, 2], [2, 1], [2, 0]]));
    assert(!accepts({}, [[0, 2], [2, 0]]));
  },
  'квадраты: цвета не смешиваются в одной области'() {
    assert(accepts({ dots: [dot(0, 0, 'black'), dot(1, 1, 'white')] }));
    assert(!accepts({ dots: [dot(0, 1, 'black'), dot(1, 1, 'white')] }));
  },
  'треугольники: число сторон клетки'() {
    assert(accepts({ triangles: [{ cell: [0, 0], count: 2 }] }));
    assert(!accepts({ triangles: [{ cell: [0, 0], count: 1 }] }));
  },
  'фигуры: поворот можно, отражение нельзя'() {
    const L = [[0, 0], [0, 1], [0, 2], [1, 2]];
    assert(rules.shapeMatches([[0, 0], [1, 0], [2, 0], [0, 1]], L));
    assert(!rules.shapeMatches([[1, 0], [1, 1], [1, 2], [0, 2]], L));
    assert(accepts({ shapes: [{ cell: [1, 1], cells: [[0, 0], [0, 1], [1, 0]], tilt: true }] }));
    assert(!accepts({ shapes: [{ cell: [1, 1], cells: [[0, 0], [0, 1], [1, 0]] }] }), 'прямую фигуру вращать нельзя');
    assert(accepts({ shapes: [{ cell: [1, 1], cells: [[1, 0], [0, 1], [1, 1]] }] }), 'прямая фигура как нарисована');
  },
  'области: делит только линия, разрыв ничего не отгораживает'() {
    // Разрывы отрезают клетку [0, 0], но линия идёт по краю и не делит поле.
    const edge = [[0, 2], [1, 2], [2, 2], [2, 1], [2, 0]];
    const breaks = [[1, 0, 1, 1], [0, 1, 1, 1]];
    const dots = [dot(0, 0, 'black'), dot(1, 1, 'white')];
    assert(!accepts({ breaks, dots }, edge));
    const best = solver.solve(level({ breaks, dots }));
    assert(!best.path || rules.evaluateLevel(level({ breaks, dots }), best.path).valid);
  },
  'фигуры: несколько фигур складываются в одну область'() {
    const domino = [[0, 0], [1, 0]];
    const square = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const edge = [[0, 2], [1, 2], [2, 2], [2, 1], [2, 0]];
    const shape = (x, y, cells) => ({ cell: [x, y], cells });
    assert(accepts({ shapes: [shape(0, 0, domino), shape(1, 1, domino)] }, edge), 'два домино — квадрат');
    assert(!accepts({ shapes: [shape(0, 0, domino)] }, edge), 'не хватает клеток');
    assert(!accepts({ shapes: [shape(0, 0, square), shape(1, 1, domino)] }, edge), 'лишние клетки');
    const row = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]];
    assert(!rules.shapesFill(row, [{ cells: square }, { cells: domino, tilt: true }], 6), 'площадь та же, форма нет');
    assert(rules.shapesFill([...square, [2, 1], [3, 1]], [{ cells: square }, { cells: domino }], 6));
  },
  'фигуры: пустая вычитает свои клетки'() {
    const square = { cells: [[0, 0], [1, 0], [0, 1], [1, 1]] };
    const one = { cells: [[0, 0]], hollow: true };
    const domino = { cells: [[0, 0], [1, 0]] };
    const corner = [[1, 0], [0, 1], [1, 1]];
    assert(rules.shapesFill(corner, [square, one], 2), 'квадрат без клетки — угол');
    assert(!rules.shapesFill([[0, 0], [1, 0], [2, 0]], [square, one], 3), 'полоса из квадрата не выйдет');
    assert(rules.shapesFill([[0, 0], [1, 0], [2, 0]], [domino, domino, one], 3), 'перекрытие снимается');
    assert(rules.shapesFill(corner, [domino, { ...domino, hollow: true }], 2), 'фигуры погасили друг друга');
    assert(!rules.shapesFill(corner, [{ cells: [[0, 0], [1, 0]] }, { cells: [[0, 0], [0, 1]], hollow: true }], 2));
    const shapes = [{ cell: [0, 1], ...square }, { cell: [1, 1], ...one }];
    assert(accepts({ shapes }));
    assert(!accepts({ shapes: shapes.slice(0, 1) }));
  },
  'точки: линия обязана пройти все, на узлах и на рёбрах'() {
    assert(accepts({ hexes: [{ at: [1, 1] }, { at: [0.5, 1] }] }));
    assert(!accepts({ hexes: [{ at: [2, 2] }] }));
    assert(!accepts({ hexes: [{ at: [1, 1.5] }] }), 'узел пройден, ребро — нет');
    assert(accepts({ hexes: [{ at: [2, 2] }], erasers: [{ cell: [0, 1] }] }), 'удалитель снимает точку');
    assert(!accepts({ hexes: [{ at: [2, 2] }], erasers: [{ cell: [0, 0] }] }));
    const { wrong, wrongHexes } = rules.evaluateLevel(level({ hexes: [{ at: [1, 1] }, { at: [2, 1.5] }] }), STAIRS);
    assert.equal(JSON.stringify([wrong, wrongHexes]), '[[],[[2,1.5]]]');
  },
  'отражение: вторая линия делит поле, ось закрыта, цвет точек важен'() {
    const base = level({ n: 4, start: [0, 3], end: [0, 0], mirror: true });
    const ok = (extra, line) => rules.evaluateLevel({ ...base, ...extra }, line).valid;
    const side = [[0, 3], [0, 2], [0, 1], [0, 0]];
    const bulge = [[0, 3], [1, 3], [1, 2], [1, 1], [1, 0], [0, 0]];
    assert(ok({}, side));
    assert(!ok({}, [[0, 3], [1, 3], [2, 3], [2, 2], [2, 1], [2, 0], [1, 0], [0, 0]]), 'через ось нельзя');
    assert(!ok({ breaks: [[2, 1, 2, 2]] }, bulge), 'отражение упёрлось в разрыв');
    const dots = [dot(1, 1, 'black'), dot(2, 1, 'white')];
    assert(ok({ dots }, bulge) && !ok({ dots: [dot(1, 0, 'black'), dot(1, 1, 'white')] }, bulge));
    assert(ok({ hexes: [{ at: [1, 1], color: 'blue' }, { at: [2, 1], color: 'yellow' }] }, bulge));
    assert(!ok({ hexes: [{ at: [1, 1], color: 'yellow' }] }, bulge));
    const twin = rules.twinLevel({ ...base, hexes: [{ at: [1, 1], color: 'blue' }] });
    assert(rules.evaluateLevel(twin, bulge.map((point) => rules.mirrorPoint(base, point))).valid, 'за вторую линию');
  },
  'звёзды: ровно два знака своего цвета, считая квадраты'() {
    assert(accepts({ stars: [dot(0, 1, 'blue')], dots: [dot(1, 1, 'blue')] }));
    assert(!accepts({ stars: [dot(0, 1, 'blue'), dot(1, 0, 'blue')], dots: [dot(1, 1, 'blue')] }));
    assert(accepts({ stars: [dot(0, 1, 'blue'), dot(1, 1, 'blue')] }));
    assert(!accepts({ stars: [dot(0, 1, 'blue'), dot(1, 1, 'pink')] }));
  },
  'генератор: пара фигур складывается в область'() {
    const profile = { n: 6, length: 0.45, mask: 0.85, pairs: 1 };
    for (let seed = 1; seed <= 10; seed++) {
      const made = generator.buildLevel(profile, seed);
      assert.equal(made.shapes.length, 2);
      assert(rules.evaluateLevel(made, made.solution).valid);
    }
  },
  'удалитель: обязан исправлять нарушение'() {
    const erasers = [{ cell: [1, 0] }];
    const mixed = [dot(0, 1, 'black'), dot(1, 1, 'white')];
    assert(accepts({ dots: mixed, erasers }));
    assert(!accepts({ dots: [dot(0, 1, 'black')], erasers }), 'нарушений нет — удалитель лишний');
    assert(!accepts({ erasers }), 'пустая область');
    assert(!accepts({ dots: mixed, erasers: [{ cell: [0, 0] }] }), 'удалитель в чужой области');
    assert(!accepts({ dots: mixed, erasers: [...erasers, { cell: [1, 0] }] }), 'второй удалитель лишний');
  },
  'ошибка: называет клетки знаков, которые нарушены'() {
    const wrong = (extra, line = STAIRS) => rules.evaluateLevel(level(extra), line).wrong.map(core.key).sort().join(' ');
    assert.equal(wrong({ dots: [dot(0, 0, 'black'), dot(1, 1, 'white')] }), '');
    assert.equal(wrong({ triangles: [{ cell: [0, 0], count: 2 }, { cell: [1, 1], count: 3 }] }), '1,1');
    assert.equal(wrong({ stars: [dot(0, 0, 'blue'), dot(0, 1, 'pink'), dot(1, 1, 'pink')] }), '0,0');
    assert.equal(wrong({ dots: [dot(0, 1, 'black'), dot(1, 1, 'white')] }), '0,1 1,1', 'поровну — оба цвета');
    const dots = [dot(0, 1, 'black'), dot(1, 1, 'white'), dot(1, 0, 'white')];
    assert.equal(wrong({ dots }), '0,1', 'лишний тот, кого меньше');
    assert.equal(wrong({ shapes: [{ cell: [1, 1], cells: [[0, 0]] }, { cell: [0, 0], cells: [[0, 0]] }] }), '1,1');
    const three = [dot(0, 1, 'blue'), dot(1, 1, 'pink'), dot(1, 0, 'pink')];
    assert.equal(wrong({ dots: three }), '0,1');
    assert.equal(wrong({ erasers: [{ cell: [1, 0] }] }), '1,0');
  },
  'решатель: отличает «решения нет» от нехватки времени'() {
    const closed = level({ start: [1, 1], breaks: [[1, 1, 0, 1], [1, 1, 2, 1], [1, 1, 1, 0], [1, 1, 1, 2]] });
    assert.equal(solver.solve(closed).status, 'none');
    assert.equal(solver.solve(level({ stars: [dot(0, 0, 'blue')] })).status, 'none');
    const huge = level({ n: 9, start: [0, 0], end: [8, 8], stars: [dot(3, 3, 'blue')] });
    assert.equal(solver.solve(huge, { budgetMs: 50 }).status, 'timeout');
  },
  'решатель: совпадает с полным перебором'() {
    const rng = core.mulberry32(7);
    for (let i = 0; i < 300; i++) {
      const n = 4;
      const cells = core.shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8].map((id) => [id % 3, Math.floor(id / 3)]), rng);
      const color = () => core.pick(['black', 'white'], rng);
      const sample = level({
        n,
        start: [0, 3],
        mirror: i % 3 === 0,
        end: i % 3 === 0 ? [core.pick([0, 1], rng), 0] : [3, core.pick([0, 1, 2], rng)],
        breaks: [[1, 1, 2, 1]],
        dots: [0, 1, 2].map((k) => ({ cell: cells[k], color: color() })),
        triangles: [{ cell: cells[3], count: 1 + Math.floor(rng() * 3) }],
        shapes: rng() < 0.3 ? [{ cell: cells[4], cells: core.pick(core.SHAPES, rng).cells, tilt: rng() < 0.5 }] : [],
        hexes: rng() < 0.5 ? [{ at: core.pick([[1, 1], [0, 0.5], [1.5, 2], [2, 3], [3, 2]], rng), color: i % 3 ? undefined : core.pick([undefined, 'blue', 'yellow'], rng) }] : [],
        erasers: rng() < 0.5 ? [{ cell: cells[5] }] : [],
      });
      assert.equal((solver.solve(sample).path || []).length, bruteForce(sample), JSON.stringify(sample));
    }
  },
  'очки: растут с размером, знаками, второй линией и помехами'() {
    const base = level({ dots: [dot(0, 0, 'black')] });
    const { pointsOf } = generator;
    assert.equal(pointsOf(base), 4 + 10);
    assert.equal(pointsOf({ ...base, n: 5 }), 16 + 10);
    assert.equal(pointsOf({ ...base, hexes: [{ at: [0, 1] }] }), 4 + 20);
    assert.equal(pointsOf({ ...base, mirror: true }), 4 + 10 + 20);
    assert.equal(pointsOf({ ...base, effect: 'glitch' }), 4 + 10 + 30);
  },
  ...Object.fromEntries(Object.entries(generator.PROFILES).map(([name, variants]) => [
    `генератор ${name}: панели решаемы, случайная линия не подходит`,
    () => variants.forEach((profile, index) => {
      let accepted = 0;
      let tried = 0;
      for (let seed = 1; seed <= 15; seed++) {
        const made = generator.buildLevel(profile, seed * 7919);
        assert(made, `вид ${index}, зерно ${seed}: не собран`);
        assert(rules.evaluateLevel(made, made.solution).valid);
        const direct = solver.solve({ ...made, ...core.cloneSigns({}) }).path;
        assert(!rules.evaluateLevel(made, direct).valid, `вид ${index}, зерно ${seed}: подходит прямой путь`);
        if (profile.erasers) assert(!rules.evaluateLevel({ ...made, erasers: [] }, made.solution).valid);
        const rng = core.mulberry32(seed);
        for (let i = 0; i < 40; i++) {
          const line = wander(made, rng);
          if (!line) continue;
          tried++;
          if (rules.evaluateLevel(made, line).valid) accepted++;
        }
      }
      assert(tried > 100, `вид ${index}: мало проб`);
      assert(accepted / tried < 0.1, `вид ${index}: принято ${accepted} из ${tried}`);
    }),
  ])),
  'генератор: вид не повторяется, а сложность даёт больше очков'() {
    const average = Object.keys(generator.PROFILES).map((name) => {
      let variant = -1;
      let sum = 0;
      for (let seed = 1; seed <= 30; seed++) {
        const made = generator.generateRandom(name, seed * 104729, variant);
        assert(made && made.variant !== variant, `${name}/${seed}`);
        assert(name !== 'novice' || !made.effect);
        variant = made.variant;
        sum += generator.pointsOf(made);
      }
      return sum / 30;
    });
    for (let i = 1; i < average.length; i++) assert(average[i] > average[i - 1] * 1.2, average.map(Math.round).join(' '));
  },
  'кампания: в каждом разделе пять уровней'() {
    assert.equal(SECTIONS.reduce((sum, section) => sum + section.count, 0), LEVELS.length);
    SECTIONS.forEach((section, i) => {
      assert.equal(section.count, 5);
      assert.equal(section.start, i * 5);
    });
    LEVELS.forEach((item, index) => assert.equal(item.id, index + 1));
  },
};

// Раздел проверяется вместе с последним уровнем предыдущего: сложность растёт
// и на стыке. Мера сложности — число ходов, которые перебрал решатель.
SECTIONS.forEach((section, number) => {
  tests[`раздел ${number + 1}: решения верны, обходов нет, каждый уровень труднее прежнего`] = () => {
    let before = 0;
    for (const item of LEVELS.slice(Math.max(0, section.start - 1), section.start + section.count)) {
      const label = `${item.id} «${item.name}»`;
      assert(rules.evaluateLevel(item, item.solution).valid, `${label}: решение неверно`);
      const best = solver.solve(item, { budgetMs: 60000 });
      assert.equal(best.path && best.path.length, item.solution.length, `${label}: есть обход короче`);
      assert(best.steps > before, `${label}: не труднее предыдущего (${best.steps} против ${before})`);
      before = best.steps;
      if (!core.countSigns(item)) continue;
      const direct = solver.solve({ ...item, ...core.cloneSigns({}) }).path.length;
      assert(item.solution.length >= direct * 1.8, `${label}: знаки почти не удлиняют путь`);
    }
  };
});

/** Случайная линия без самопересечений до выхода или null, если тупик. */
function wander(sample, rng) {
  const breaks = rules.breakSet(sample);
  const line = [sample.start];
  while (!core.same(line[line.length - 1], sample.end)) {
    const head = line[line.length - 1];
    const moves = core.DIRS.map(([dx, dy]) => [head[0] + dx, head[1] + dy]).filter(
      (next) =>
        rules.inGrid(sample, next) &&
        !breaks.has(core.edgeKey(head, next)) &&
        !line.some((point) => core.same(point, next))
    );
    if (!moves.length) return null;
    line.push(core.pick(moves, rng));
  }
  return line;
}

/** Длина кратчайшей верной линии честным перебором всех путей. */
function bruteForce(sample) {
  let best = 0;
  const line = [sample.start];
  const walk = () => {
    const head = line[line.length - 1];
    if (core.same(head, sample.end)) {
      if ((!best || line.length < best) && rules.evaluateLevel(sample, line).valid) best = line.length;
      return;
    }
    for (const [dx, dy] of core.DIRS) {
      const next = [head[0] + dx, head[1] + dy];
      if (!rules.inGrid(sample, next) || line.some((point) => core.same(point, next))) continue;
      line.push(next);
      walk();
      line.pop();
    }
  };
  walk();
  return best;
}

let failed = 0;
// Аргументы выбирают тесты по началу имени: node tests/run.js раздел
const only = process.argv.slice(2);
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
