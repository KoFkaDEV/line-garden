'use strict';

// Движение шарика. Мышь чертит в клетках невидимую траекторию, а шарик
// идёт за ней по дорожкам и тянет линию. Если он отстал, траектория ждёт в
// очереди: быстрый жест не теряется, а дрожание руки не копит ошибку.
(function (LG) {
  const { clamp, same, edgeKey } = LG.core;
  const { breakSet, stepOpen, pathEdgeSet } = LG.rules;
  const { boardGeometry, exitGeometry } = LG.render;
  const { state, dom } = LG;

  // Обычная скорость шарика в клетках за секунду. Каждая клетка отставания
  // от мыши добавляет ROLL_CATCH_UP, но быстрее ROLL_SPEED_MAX он не едет.
  const ROLL_SPEED = 6;
  const ROLL_CATCH_UP = 5;
  const ROLL_SPEED_MAX = 12;
  // Плавность разгона и торможения (клеток в секунду за секунду).
  const ROLL_ACCEL = 175;
  const ROLL_BRAKE = 170;
  // Скорость пропорциональна отставанию от мыши: шарик плавно догоняет её.
  // К узлу он подходит не медленнее ROLL_CREEP.
  const ROLL_GAIN = 21;
  const ROLL_CREEP = 2.5;
  // Ближе этого к мыши шарик считается догнавшим её (в клетках).
  const CLOSE = 0.002;
  // На сколько клеток мышь должна уйти от узла, чтобы шарик тронулся.
  const LEAVE = 0.3;
  // То же, если путь продолжается прямо: на узле шарик не задерживается.
  const LEAVE_AHEAD = 0.01;
  // Насколько мышь должна уйти вбок, чтобы это был поворот, а не дрожание.
  const TURN = 0.35;
  // Рука всегда уводит чуть вбок. На каждой клетке вперёд увод забывается с
  // такой силой, иначе он накопится и станет случайным поворотом.
  const DRIFT_DECAY = 2;
  // Дрожание назад вдоль ребра, на которое шарик не отвечает (в клетках).
  const SHAKE = 0.15;
  // То же для отката и для траектории, которая уже известна дальше.
  const LEAVE_SURE = 0.5;
  // С этой доли последнего ребра выход сам затягивает шарик.
  const EXIT_PULL = 0.65;
  // Уклон в сторону, с которым упёршийся шарик срезает угол.
  const SIDE_MIN = 0.1;
  // Траектория делится на куски такой длины (в клетках).
  const PIECE = 0.2;
  // Петля траектории: мышь вернулась в ту же точку (клеток) после пути не
  // короче LOOP_MIN. Такое движение ничего не меняет, и шарик его пропускает.
  const LOOP_CLOSE = 0.15;
  const LOOP_MIN = 1;
  // Самый длинный шаг анимации, мс: после паузы шарик не прыгает.
  const MAX_DT = 50;
  // Кадр считается мелкими шагами, мс: на скорости узлы не проскакивают.
  const SUBSTEP = 4;

  const motion = {
    pointer: null, // последнее положение мыши на доске, px
    aim: null, // точка траектории, до которой дошла очередь, в клетках
    queue: [], // следующие смещения траектории: { x, y, cells }
    backlog: 0, // их общая длина в клетках
    onSettled: null, // кнопку отпустили: вызвать, когда шарик докатится
    // Текущее ребро: { to, back, collide, limit, force, t, far }. force —
    // срезаем угол, поэтому доходим до узла независимо от мыши; far — как
    // далеко вдоль ребра уже побывала мышь.
    roll: null,
    speed: 0, // скорость шарика вдоль ребра, клеток/с
    spare: 0, // остаток шага после узла, клеток: переходит на следующее ребро
    exitRoll: 0, // насколько шарик закатился в выход, px
    inExit: false, // линия вошла в выход целиком
    heading: null, // куда шарик ехал, когда пришёл в узел: [dx, dy]
    retreat: false, // он ехал назад, по своей линии
    onFrame: null,
    frame: 0,
    last: 0,
  };

  const lastNode = () => state.path[state.path.length - 1];

  // ---------- положение ----------

  // Текущая позиция шарика в пикселях доски. Шарик всегда лежит на белой
  // дорожке: на текущем ребре, в полосе выхода или на последнем узле.
  function ballPosition() {
    if (!state.drawing || !state.level || !state.path.length) return null;
    const g = boardGeometry(dom.board, state.level.n);
    const last = lastNode();
    const [x, y] = g.px(last);
    if (motion.roll) {
      const [bx, by] = g.px(motion.roll.to);
      return [x + (bx - x) * motion.roll.t, y + (by - y) * motion.roll.t];
    }
    if (motion.exitRoll > 0 && same(last, state.level.end)) {
      const bar = exitGeometry(g, state.level);
      return [x + bar.dx * motion.exitRoll, y + bar.dy * motion.exitRoll];
    }
    return [x, y];
  }

  // Что рисуем: путь и кончик линии. При откате последний узел убирается,
  // а кончик остаётся на ребре к предыдущему узлу.
  function frame() {
    const tip = motion.roll || motion.exitRoll > 0 ? ballPosition() : null;
    const back = tip && motion.roll && motion.roll.back;
    return { path: back ? state.path.slice(0, -1) : state.path, tip };
  }

  // ---------- ходы ----------

  // Можно ли занять ребро: оно есть, не разорвано и ещё не проложено
  // (по своему отрезку можно только откатиться).
  function canStep(from, to) {
    return (
      stepOpen(state.level, breakSet(state.level), from, to) &&
      !pathEdgeSet(state.path).has(edgeKey(from, to))
    );
  }

  const nodeOccupied = (node) => state.path.some((point) => same(point, node));
  const isFree = (from, to) => canStep(from, to) && !nodeOccupied(to);

  // Насколько далеко шарик может заехать в узел своей же линии, прежде чем
  // коснётся её штриха: край шарика останавливается у края линии.
  function collisionLimit() {
    const g = boardGeometry(dom.board, state.level.n);
    return clamp(1 - (g.line / 2 + g.ball) / g.step, 0.05, 0.92);
  }

  /**
   * Ослабляет увод вбок от текущего ребра, когда мышь продвинулась вдоль
   * него дальше прежнего. Дрожание на месте продвижением не считается.
   */
  function forgetDrift() {
    const { roll, aim } = motion;
    const last = lastNode();
    const horizontal = roll.to[0] !== last[0];
    const along = horizontal ? (aim.x - last[0]) * (roll.to[0] - last[0]) : (aim.y - last[1]) * (roll.to[1] - last[1]);
    if (along <= roll.far) return;
    const keep = Math.exp(-DRIFT_DECAY * (along - roll.far));
    roll.far = along;
    if (horizontal) aim.y = last[1] + (aim.y - last[1]) * keep;
    else aim.x = last[0] + (aim.x - last[0]) * keep;
  }

  /** Сдвигает траекторию на следующую точку. false — очередь пуста. */
  function nextAim() {
    const piece = motion.queue.shift();
    if (!piece) return false;
    motion.aim.x += piece.x;
    motion.aim.y += piece.y;
    if (motion.roll) forgetDrift();
    motion.backlog = motion.queue.length ? motion.backlog - piece.cells : 0;
    return true;
  }

  /**
   * Ребро, по которому мышь ушла от узла, или null. Давление в стену не
   * копится: траектория прижимается к узлу.
   */
  function chooseEdge() {
    const last = lastNode();
    const prev = state.path[state.path.length - 2];
    const atEnd = same(last, state.level.end);
    // Прямо — туда же, куда шарик ехал, вперёд или назад по своей линии.
    // Это направление в приоритете, и узел на нём шарик не держит.
    const { heading, retreat } = motion;
    let next = heading && !atEnd ? [last[0] + heading[0], last[1] + heading[1]] : null;
    const goesOn = Boolean(next) && (same(next, prev) || isFree(last, next));
    let leave = LEAVE_AHEAD;
    if (!goesOn) next = null;
    if (retreat && !atEnd && prev && !same(next, prev)) {
      // Откат дошёл до поворота: дальше назад ведёт сама линия.
      next = prev;
      leave = SHAKE;
    }
    const straight = next && [next[0] - last[0], next[1] - last[1]];
    do {
      const { aim } = motion;
      const dx = aim.x - last[0];
      const dy = aim.y - last[1];
      const known = motion.queue.length || motion.onSettled;
      if (straight) {
        const forward = dx * straight[0] + dy * straight[1];
        const aside = Math.abs(dx * straight[1]) + Math.abs(dy * straight[0]);
        if (forward > (known ? LEAVE_SURE : leave) && aside < Math.max(TURN, forward)) {
          return { to: next, back: same(next, prev), collide: false, limit: 1, force: false };
        }
      }
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      const main = horizontal ? [Math.sign(dx), 0] : [0, Math.sign(dy)];
      const away = Math.max(Math.abs(dx), Math.abs(dy));
      const to = [last[0] + main[0], last[1] + main[1]];
      const back = same(to, prev);
      const sure = back || known;
      const turning = straight || atEnd ? TURN : LEAVE;
      if (away <= (motion.onSettled || (sure && !atEnd) ? LEAVE_SURE : turning)) continue;
      if (back) return { to, back, collide: false, limit: 1, force: false };

      // Из выхода можно только вернуться по своей линии.
      // В свою линию шарик упирается, только пока кнопка нажата.
      const collide = nodeOccupied(to);
      if (!atEnd && canStep(last, to) && !(collide && motion.onSettled)) {
        return { to, back, collide, limit: collide ? collisionLimit() : 1, force: false };
      }
      // Впереди стена, но мышь срезала угол: поворот есть у соседнего узла.
      const slant = horizontal ? dy : dx;
      if (!atEnd && Math.abs(slant) >= SIDE_MIN) {
        const side = horizontal ? [0, Math.sign(dy)] : [Math.sign(dx), 0];
        const corner = [last[0] + side[0], last[1] + side[1]];
        const beyond = [corner[0] + main[0], corner[1] + main[1]];
        if (isFree(last, corner) && isFree(corner, beyond)) {
          // Траектория переносится на новую дорожку, иначе потянет назад.
          if (horizontal) aim.y = corner[1];
          else aim.x = corner[0];
          return { to: corner, back: false, collide: false, limit: 1, force: true };
        }
      }
      // Шарик уже в выходе: тянуть дальше некуда, и запас не нужен.
      const kept = atEnd ? 0 : Math.min(away, LEAVE);
      if (horizontal) aim.x = last[0] + main[0] * kept;
      else aim.y = last[1] + main[1] * kept;
    } while (nextAim());
    return null;
  }

  /** Куда по текущему ребру зовёт мышь: доля ребра от 0 до limit. */
  function rollGoal() {
    const { roll, aim } = motion;
    if (roll.force) return 1;
    const last = lastNode();
    const dir = [roll.to[0] - last[0], roll.to[1] - last[1]];
    let along = 0;
    do {
      const dx = aim.x - last[0];
      const dy = aim.y - last[1];
      along = dx * dir[0] + dy * dir[1];
      roll.far = Math.max(roll.far, along);
      if (along >= EXIT_PULL && same(roll.to, state.level.end)) {
        // У самого выхода линию затягивает внутрь: ждать мышь незачем.
        aim.x = roll.to[0];
        aim.y = roll.to[1];
        return 1;
      }
      const aside = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
      if (roll.collide) {
        // Упёрлись в свою линию: лишнее движение вперёд не копится.
        if (along > roll.limit) {
          aim.x -= (along - roll.limit) * dir[0];
          aim.y -= (along - roll.limit) * dir[1];
          along = roll.limit;
        }
      } else if (along >= 1) {
        return 1;
      }
      if (along <= -SHAKE) return 0;
      if (aside > TURN) {
        // Мышь ушла вбок: поворачиваем у ближайшего узла, где есть ход.
        const side = dir[0] ? [0, Math.sign(dy)] : [Math.sign(dx), 0];
        // При откате поворот — это ещё и ребро, по которому линия пришла.
        const before = roll.back ? state.path[state.path.length - 3] : null;
        const opens = (node) => {
          const beside = [node[0] + side[0], node[1] + side[1]];
          return isFree(node, beside) || (node === roll.to && same(beside, before));
        };
        if (aside > along && (roll.collide || opens(last))) return 0;
        if (!roll.collide && aside > 1 - along && opens(roll.to)) {
          if (dir[0]) aim.x = roll.to[0];
          else aim.y = roll.to[1];
          return 1;
        }
        // Повернуть негде: давление вбок не копится.
        if (roll.collide || (!opens(last) && !opens(roll.to))) {
          if (dir[0]) aim.y = last[1] + side[1] * TURN;
          else aim.x = last[0] + side[0] * TURN;
        }
      }
    } while (nextAim());
    if (motion.onSettled) return along >= 0.5 && !roll.collide ? 1 : 0;
    return clamp(roll.far, 0, along + SHAKE);
  }

  // ---------- шаг ----------

  /** Скорость, с которой шарик проходит оставшиеся distance клеток. */
  function chaseSpeed(distance, slowest = ROLL_CREEP) {
    const lag = distance + motion.backlog;
    const limit = Math.min(ROLL_SPEED_MAX, ROLL_SPEED + lag * ROLL_CATCH_UP);
    return clamp(lag * ROLL_GAIN, slowest, limit);
  }

  /** Длина полосы выхода, по которой едет шарик, px. */
  const exitLength = (g) => exitGeometry(g, state.level).segment;

  /** Закатывает шарик в полосу выхода или возвращает его к узлу. */
  function moveInExit(target, full, step, dt) {
    const diff = target - motion.exitRoll;
    if (!diff) {
      if (target) motion.speed = 0;
      return;
    }
    accelerate(Math.sign(diff) * pullSpeed(Math.abs(diff) / step), dt);
    const move = step * ((motion.speed * dt) / 1000 + Math.sign(diff) * motion.spare);
    motion.spare = 0;
    const arrived = move * diff > 0 && Math.abs(move) >= Math.abs(diff);
    motion.exitRoll = arrived ? target : clamp(motion.exitRoll + move, 0, full);
    // На узле скорость снова считается вперёд, вдоль следующего ребра.
    if (arrived && !target) motion.speed = Math.abs(motion.speed);
  }

  /**
   * Скорость у выхода, когда до его конца distance клеток. Он затягивает
   * спокойно: сам шарик не разгоняет и даёт ему плавно затормозить.
   */
  function pullSpeed(distance) {
    const braking = Math.max(ROLL_CREEP, Math.sqrt(1.3 * ROLL_BRAKE * distance));
    return Math.min(chaseSpeed(distance), braking, Math.max(ROLL_SPEED, Math.abs(motion.speed)));
  }

  /** Плавный разгон и торможение: направление меняется без рывка. */
  function accelerate(wanted, dt) {
    const faster = Math.abs(wanted) > Math.abs(motion.speed);
    const change = ((faster ? ROLL_ACCEL : ROLL_BRAKE) * dt) / 1000;
    motion.speed += clamp(wanted - motion.speed, -change, change);
  }

  /**
   * Сколько клеток мышь прошла за конец текущего ребра: перед узлом шарик не
   * тормозит, если впереди ещё есть путь. Увод вбок путём не считается.
   */
  function pathBeyond() {
    const { roll, aim } = motion;
    if (same(roll.to, state.level.end)) {
      const g = boardGeometry(dom.board, state.level.n);
      return exitLength(g) / g.step;
    }
    const last = lastNode();
    const dx = Math.abs(aim.x - roll.to[0]);
    const dy = Math.abs(aim.y - roll.to[1]);
    const [along, aside] = roll.to[0] !== last[0] ? [dx, dy] : [dy, dx];
    return along + (aside > TURN ? aside : 0);
  }

  /** Двигает шарик на dt мс. Возвращает true, если изменилась линия. */
  function advanceBall(dt) {
    if (!motion.roll) {
      const edge = chooseEdge();
      const last = lastNode();
      if (same(last, state.level.end)) {
        const g = boardGeometry(dom.board, state.level.n);
        const full = exitLength(g);
        const before = motion.inExit;
        // Дальше узла выхода пути нет, поэтому шарик закатывается сам.
        moveInExit(edge ? 0 : full, full, g.step, dt);
        motion.inExit = motion.exitRoll >= full;
        if (!edge || motion.exitRoll > 0) return motion.inExit && !before;
      }
      if (!edge) {
        motion.speed = 0;
        motion.spare = 0;
        return false;
      }
      motion.roll = { ...edge, t: 0, far: 0 };
    }

    const { roll } = motion;
    const goal = Math.min(roll.limit, rollGoal());
    const diff = goal - roll.t;
    const beyond = goal === 1 ? pathBeyond() : 0;
    const toNode = goal === 0 || goal === 1;
    const pulled = goal === 1 && same(roll.to, state.level.end);
    const left = Math.abs(diff) + beyond;
    accelerate(Math.sign(diff) * (pulled ? pullSpeed(left) : chaseSpeed(left, toNode ? ROLL_CREEP : 0)), dt);
    const move = (motion.speed * dt) / 1000 + Math.sign(diff) * motion.spare;
    motion.spare = 0;
    const arrived = Math.abs(diff) < CLOSE || (move * diff > 0 && Math.abs(move) >= Math.abs(diff));
    roll.t = arrived ? goal : clamp(roll.t + move, 0, roll.limit);
    if (!arrived) return false;

    if (toNode) {
      const last = lastNode();
      const sign = goal === 1 ? 1 : -1;
      motion.heading = [(roll.to[0] - last[0]) * sign, (roll.to[1] - last[1]) * sign];
      motion.retreat = roll.back === (goal === 1);
      // Дальше ребро другое, и скорость на нём снова считается вперёд.
      motion.speed = Math.abs(motion.speed);
    }
    if (goal === 1) {
      // Скорость сохраняется: шарик пролетает узел без остановки.
      if (roll.back) state.path.pop();
      else state.path.push(roll.to);
      motion.roll = null;
      motion.spare = Math.max(0, Math.abs(move) - Math.abs(diff));
      return true;
    }
    if (goal === 0) motion.roll = null;
    return false;
  }

  // ---------- жест ----------

  /** После отпускания: жест пройден, и шарик стоит на узле. */
  function isSettled() {
    if (motion.roll || motion.queue.length) return false;
    if (same(lastNode(), state.level.end)) return motion.inExit;
    return !chooseEdge();
  }

  function step(now) {
    motion.frame = 0;
    if (!state.drawing || !state.level) return;
    const dt = clamp(now - motion.last, 0, MAX_DT);
    motion.last = now;
    let nodeReached = false;
    let settled = false;
    for (let left = dt; left > 0 && !settled; left -= SUBSTEP) {
      // На узле остаток шага сразу уходит на следующее ребро.
      for (let part = Math.min(left, SUBSTEP); advanceBall(part); part = 0) nodeReached = true;
      settled = Boolean(motion.onSettled) && isSettled();
    }
    motion.onFrame(nodeReached);
    if (settled) motion.onSettled();
    else if (state.drawing) motion.frame = requestAnimationFrame(step);
  }

  /** Начинает жест в точке point. onFrame(nodeReached) — после каждого кадра. */
  function start(point, onFrame) {
    stop();
    // Важно только смещение мыши от точки нажатия, а не её место на доске.
    motion.pointer = point;
    motion.aim = { x: state.level.start[0], y: state.level.start[1] };
    motion.onFrame = onFrame;
    motion.last = performance.now();
    motion.frame = requestAnimationFrame(step);
  }

  /** Передаёт новое положение указателя. */
  function steerTo(point) {
    if (!motion.pointer) return;
    const g = boardGeometry(dom.board, state.level.n);
    const dx = (point.x - motion.pointer.x) / g.step;
    const dy = (point.y - motion.pointer.y) / g.step;
    motion.pointer = point;
    const cells = Math.hypot(dx, dy);
    const count = Math.ceil(cells / PIECE);
    for (let i = 0; i < count; i++) {
      motion.queue.push({ x: dx / count, y: dy / count, cells: cells / count });
    }
    motion.backlog += cells;
    skipLoop();
  }

  /** Выбрасывает из конца очереди петлю, которая вернулась в свою точку. */
  function skipLoop() {
    let x = 0;
    let y = 0;
    let cells = 0;
    let from = -1;
    let length = 0;
    for (let i = motion.queue.length - 1; i >= 0; i--) {
      const piece = motion.queue[i];
      x += piece.x;
      y += piece.y;
      cells += piece.cells;
      if (cells < LOOP_MIN || Math.hypot(x, y) > LOOP_CLOSE) continue;
      from = i;
      length = cells;
    }
    if (from < 0) return;
    motion.queue.length = from;
    motion.backlog = from ? motion.backlog - length : 0;
  }

  /** Кнопку отпустили: шарик проходит остаток жеста, затем вызывается onSettled. */
  function release(onSettled) {
    motion.pointer = null;
    motion.onSettled = onSettled;
  }

  function stop() {
    if (motion.frame) cancelAnimationFrame(motion.frame);
    Object.assign(motion, {
      pointer: null,
      aim: null,
      queue: [],
      backlog: 0,
      onSettled: null,
      roll: null,
      speed: 0,
      spare: 0,
      exitRoll: 0,
      inExit: false,
      heading: null,
      retreat: false,
      onFrame: null,
      frame: 0,
      last: 0,
    });
  }

  /** Вошла ли линия в выход целиком. */
  const inExit = () => motion.inExit;

  LG.ball = { start, steerTo, release, stop, position: ballPosition, frame, inExit };
})(window.LineGarden);
