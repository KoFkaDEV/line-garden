'use strict';

// Свой уровень в виде ссылки: он целиком лежит в адресе после #level=,
// сервер не нужен. Ссылку может прислать кто угодно, поэтому при чтении
// проверяется каждое число, а любая странность — это null.
//
// Байты: формат, размер с флагами, помеха, вход, выход, разрывы, точки,
// знаки, название, контрольная сумма и ноль в конце.
(function (LG) {
  const { SIGN_KINDS, SIGN_COLORS, EFFECTS, PANEL_COLORS, onBorder, same, cloneSigns } = LG.core;
  const { normalizeCells, mirrorPoint } = LG.rules;

  const PREFIX = '#level=';
  const HOME = 'https://kofkadev.github.io/line-garden/';
  const FORMAT = 1;
  const NAME_LIMIT = 28;
  const MASK_SIZE = 4; // фигура помещается в квадрат 4 × 4

  // Номера из этих списков записаны в уже разосланных ссылках: новое можно
  // только дописывать в конец.
  const COLORS = Object.keys(SIGN_COLORS);
  const EFFECT_NAMES = ['', ...Object.keys(EFFECTS)];
  const HEX_COLORS = [undefined, 'blue', 'yellow'];

  // ---------- байты и текст ----------

  // В «_» и «/» мессенджеры видят разметку или конец ссылки, поэтому здесь
  // «-» и «.». Ноль в конце даёт последней буквой «A»: знак препинания на
  // конце ссылки мессенджер мог бы отрезать.
  const toText = (bytes) =>
    btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '.');
  const toBytes = (text) =>
    Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('.', '/')), (char) => char.charCodeAt(0));

  const checksum = (bytes) => bytes.reduce((sum, byte) => (sum * 31 + byte) % 251, 7);

  // ---------- запись ----------

  function shapeMask(cells) {
    let mask = 0;
    for (const [x, y] of normalizeCells(cells)) {
      if (x >= MASK_SIZE || y >= MASK_SIZE) throw new Error('фигура не помещается в ссылку');
      mask |= 1 << (y * MASK_SIZE + x);
    }
    return mask;
  }

  function signBytes(kind, sign, n) {
    const head = [sign.cell[0] + sign.cell[1] * (n - 1)];
    const code = SIGN_KINDS.indexOf(kind);
    let value = 0;
    if (kind === 'dots' || kind === 'stars') value = COLORS.indexOf(sign.color);
    if (kind === 'triangles') value = sign.count;
    if (kind !== 'shapes') return [...head, code | (value << 3)];
    const mask = shapeMask(sign.cells);
    return [...head, code | (sign.tilt ? 8 : 0) | (sign.hollow ? 16 : 0), mask >> 8, mask & 255];
  }

  /** Текст уровня для ссылки. */
  function encode(level) {
    const { n } = level;
    const node = ([x, y]) => x + y * n;
    const bytes = [
      FORMAT,
      n | (level.mirror ? 16 : 0) | (level.dark ? 32 : 0),
      Math.max(0, EFFECT_NAMES.indexOf(level.effect || '')),
      node(level.start),
      node(level.end),
      level.breaks.length,
    ];
    for (const [ax, ay, bx, by] of level.breaks) {
      bytes.push(node([Math.min(ax, bx), Math.min(ay, by)]) * 2 + (ax === bx ? 1 : 0));
    }
    bytes.push(level.hexes.length);
    for (const { at, color } of level.hexes) {
      bytes.push(at[0] * 2 + (Math.max(0, HEX_COLORS.indexOf(color)) << 5), at[1] * 2);
    }
    const signs = SIGN_KINDS.flatMap((kind) => level[kind].map((sign) => signBytes(kind, sign, n)));
    bytes.push(signs.length, ...signs.flat());
    const name = new TextEncoder().encode([...(level.name || '')].slice(0, NAME_LIMIT).join(''));
    bytes.push(name.length, ...name);
    bytes.push(checksum(bytes), 0);
    return toText(bytes);
  }

  // ---------- чтение ----------

  function check(condition) {
    if (!condition) throw new Error('повреждённая ссылка');
  }

  function readSign(level, next, taken) {
    const size = level.n - 1;
    const index = next();
    check(index < size * size && !taken.has(index));
    taken.add(index);
    const cell = [index % size, Math.floor(index / size)];
    const byte = next();
    const kind = SIGN_KINDS[byte & 7];
    const value = byte >> 3;
    check(kind);
    if (kind === 'dots' || kind === 'stars') {
      check(COLORS[value]);
      level[kind].push({ cell, color: COLORS[value] });
    } else if (kind === 'triangles') {
      check(value >= 1 && value <= 3);
      level[kind].push({ cell, count: value });
    } else if (kind === 'erasers') {
      check(value === 0);
      level[kind].push({ cell });
    } else {
      check(value < 4);
      const mask = next() * 256 + next();
      check(mask);
      const cells = [];
      for (let i = 0; i < MASK_SIZE * MASK_SIZE; i++) {
        if (mask & (1 << i)) cells.push([i % MASK_SIZE, Math.floor(i / MASK_SIZE)]);
      }
      level[kind].push({ cell, cells, ...(value & 1 && { tilt: true }), ...(value & 2 && { hollow: true }) });
    }
  }

  function read(text) {
    const bytes = toBytes(text);
    check(bytes.length > 2 && bytes.at(-1) === 0 && bytes.at(-2) === checksum(bytes.slice(0, -2)));
    let position = 0;
    const next = () => {
      check(position < bytes.length - 2);
      return bytes[position++];
    };
    check(next() === FORMAT);
    const size = next();
    const n = size & 15;
    check(n >= 2 && n <= 9 && size < 64);
    const effect = EFFECT_NAMES[next()];
    check(effect !== undefined);
    const node = (index) => {
      check(index < n * n);
      return [index % n, Math.floor(index / n)];
    };
    const level = {
      id: 'shared',
      kind: 'shared',
      tip: 'Уровень другого игрока',
      n,
      start: node(next()),
      end: node(next()),
      breaks: [],
      ...cloneSigns({}),
      mirror: Boolean(size & 16),
      dark: Boolean(size & 32),
      ...(effect && { effect }),
      time: 240,
      color: PANEL_COLORS[n % PANEL_COLORS.length],
      solution: [],
    };
    check(!same(level.start, level.end));
    if (level.mirror) {
      for (const point of [level.start, level.end]) check(!same(point, mirrorPoint(level, point)));
      check(!same(level.start, mirrorPoint(level, level.end)));
    }
    for (let count = next(); count > 0; count--) {
      const byte = next();
      const a = node(byte >> 1);
      const b = byte & 1 ? [a[0], a[1] + 1] : [a[0] + 1, a[1]];
      check(b[0] < n && b[1] < n && !(onBorder(a, n) && onBorder(b, n)));
      level.breaks.push([...a, ...b]);
    }
    for (let count = next(); count > 0; count--) {
      const byte = next();
      const at = [(byte & 31) / 2, next() / 2];
      const color = HEX_COLORS[byte >> 5];
      check(at.every((value) => value <= n - 1) && at.some(Number.isInteger));
      check(byte >> 5 < HEX_COLORS.length && (level.mirror || !color));
      check(!level.hexes.some((hex) => same(hex.at, at)));
      level.hexes.push({ at, ...(color && { color }) });
    }
    const taken = new Set();
    for (let count = next(); count > 0; count--) readSign(level, next, taken);
    const name = Uint8Array.from({ length: next() }, next);
    check(position === bytes.length - 2);
    level.name =
      [...new TextDecoder('utf-8', { fatal: true }).decode(name)].slice(0, NAME_LIMIT).join('').trim() || 'Свой уровень';
    return level;
  }

  /** Уровень из текста ссылки или null, если ссылка повреждена. */
  function decode(text) {
    try {
      return read(text);
    } catch (error) {
      return null;
    }
  }

  // ---------- ссылка ----------

  /** Файл на компьютере другу не открыть, поэтому из него ведём на сайт. */
  function link(level) {
    const { protocol, origin, pathname } = window.location;
    return (protocol === 'file:' ? HOME : origin + pathname) + PREFIX + encode(level);
  }

  const isLink = (hash) => hash.startsWith(PREFIX);
  const fromHash = (hash) => decode(hash.slice(PREFIX.length));

  LG.share = { encode, decode, link, isLink, fromHash };
})(window.LineGarden);
