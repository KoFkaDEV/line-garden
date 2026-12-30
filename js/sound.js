'use strict';

// Все звуки синтезируются через Web Audio, файлов нет. Образец — панели
// The Witness: включённая панель тихо гудит, под линией гул крепнет, верное
// решение подаёт на неё питание, ошибка её обесточивает.
(function (LG) {
  let audio = null;
  let output = null; // { dry, wet } — входы общей шины
  let noiseBuffer = null;

  let hum = null; // { gain, filter, oscillators }
  let humState = 'off';

  // Призвуки тела: [отношение к основной частоте, громкость, доля затухания].
  // Отношения нецелые, как у настоящих брусков, поэтому звук не «электронный».
  const WOOD = [[1, 1, 1], [2.57, 0.35, 0.45], [4.95, 0.12, 0.22]];

  // Гул: гармоники сети 50 Гц. Основную частоту динамики ноутбука не
  // передают, поэтому слышны в основном верхние.
  const HUM_PARTIALS = [[50, 0.5], [100, 1], [150, 0.3], [200, 0.45], [300, 0.22], [400, 0.1]];
  // Громкость и яркость (срез фильтра, Гц) гула, detune — в центах.
  const HUM_STATES = {
    off: { volume: 0, cutoff: 180, detune: 0, time: 0.25 },
    idle: { volume: 0.016, cutoff: 260, detune: 0, time: 0.35 },
    live: { volume: 0.034, cutoff: 620, detune: 0, time: 0.12 },
    down: { volume: 0.007, cutoff: 150, detune: -500, time: 0.18 },
  };

  function makeNoise(ctx, seconds) {
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  /** Отклик небольшой каменной комнаты: шум, который гаснет и глохнет. */
  function makeRoom(ctx) {
    const length = Math.ceil(ctx.sampleRate * 0.9);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      let smooth = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        // Чем позже отражение, тем меньше в нём верхних частот.
        smooth += (Math.random() * 2 - 1 - smooth) * (0.55 - 0.45 * t);
        data[i] = smooth * Math.pow(1 - t, 3.5);
      }
    }
    return buffer;
  }

  function setup(ctx) {
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const room = ctx.createConvolver();
    room.buffer = makeRoom(ctx);
    dry.connect(ctx.destination);
    wet.connect(room);
    room.connect(ctx.destination);
    output = { dry, wet };
    noiseBuffer = makeNoise(ctx, 1);
  }

  /** Готовый AudioContext или null, если звук выключен или недоступен. */
  function context() {
    if (!LG.sound.enabled) return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audio) {
      audio = new Ctx();
      setup(audio);
    }
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }

  /** Огибающая, подключённая к шине. space — сколько отдать комнате. */
  function envelope(ctx, { start, attack, decay, volume, space }) {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.00001, start + attack + decay);
    gain.connect(output.dry);
    const send = ctx.createGain();
    send.gain.value = space;
    gain.connect(send);
    send.connect(output.wet);
    return gain;
  }

  /** Шум через полосовой фильтр: касание, щелчок, шорох. */
  function noise(ctx, { from, to = from, q = 1, attack = 0.001, decay, volume, delay = 0, space = 0.2 }) {
    const start = ctx.currentTime + delay;
    const end = start + attack + decay;
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(from, start);
    filter.frequency.exponentialRampToValueAtTime(to, end);
    source.connect(filter);
    filter.connect(envelope(ctx, { start, attack, decay, volume, space }));
    // Каждый раз другой кусок шума: одинаковые щелчки звучат как запись.
    source.start(start, Math.random() * 0.4);
    source.stop(end + 0.02);
  }

  /** Удар по твёрдому телу с основной частотой pitch. */
  function strike(ctx, { body, pitch, decay, volume, delay = 0, space = 0.3 }) {
    const start = ctx.currentTime + delay;
    const tuned = pitch * (1 + (Math.random() - 0.5) * 0.012);
    for (const [ratio, level, length] of body) {
      const osc = ctx.createOscillator();
      osc.frequency.value = tuned * ratio;
      osc.connect(
        envelope(ctx, { start, attack: 0.002, decay: decay * length, volume: volume * level, space })
      );
      osc.start(start);
      osc.stop(start + decay * length + 0.02);
    }
  }

  /**
   * Электрический тон: аккорд, который плывёт от from к to вместе с яркостью.
   * ratios — ноты относительно основной; каждая из двух чуть расстроенных
   * волн, поэтому тон живой, а не «чистый».
   */
  function tone(ctx, options) {
    const { from, to = from, ratios = [1], type = 'triangle', attack = 0.01, decay, volume } = options;
    const { bright, dark = bright, glide = attack + decay, delay = 0, space = 0.3 } = options;
    const start = ctx.currentTime + delay;
    const end = start + attack + decay;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(bright, start);
    filter.frequency.exponentialRampToValueAtTime(dark, end);
    filter.connect(envelope(ctx, { start, attack, decay, volume: volume / ratios.length, space }));
    for (const ratio of ratios) {
      for (const cents of [-5, 5]) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.detune.value = cents;
        osc.frequency.setValueAtTime(from * ratio, start);
        osc.frequency.exponentialRampToValueAtTime(to * ratio, start + glide);
        osc.connect(filter);
        osc.start(start);
        osc.stop(end + 0.02);
      }
    }
  }

  // ---------- гул панели ----------

  function makeHum(ctx) {
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    gain.gain.value = 0;
    filter.type = 'lowpass';
    filter.frequency.value = HUM_STATES.off.cutoff;
    filter.connect(gain);
    gain.connect(output.dry);
    // Медленное биение: ровный гул быстро начинает раздражать.
    const sway = ctx.createOscillator();
    const depth = ctx.createGain();
    const body = ctx.createGain();
    sway.frequency.value = 0.23;
    depth.gain.value = 0.18;
    sway.connect(depth);
    depth.connect(body.gain);
    body.connect(filter);
    sway.start();
    const oscillators = HUM_PARTIALS.map(([frequency, level]) => {
      const osc = ctx.createOscillator();
      const amount = ctx.createGain();
      osc.frequency.value = frequency * (1 + (Math.random() - 0.5) * 0.004);
      amount.gain.value = level;
      osc.connect(amount);
      amount.connect(body);
      osc.start();
      return osc;
    });
    return { gain, filter, oscillators };
  }

  /** Приводит гул к текущему состоянию; без звука и в фоне он молчит. */
  function syncHum() {
    try {
      const silent = !LG.sound.enabled || document.hidden;
      const target = HUM_STATES[silent ? 'off' : humState];
      if (!hum) {
        if (target === HUM_STATES.off) return;
        const ctx = context();
        if (!ctx) return;
        hum = makeHum(ctx);
      }
      const now = audio.currentTime;
      hum.gain.gain.setTargetAtTime(target.volume, now, target.time);
      hum.filter.frequency.setTargetAtTime(target.cutoff, now, target.time);
      for (const osc of hum.oscillators) osc.detune.setTargetAtTime(target.detune, now, target.time);
    } catch (error) {
      /* звук недоступен */
    }
  }

  /** Звук как набор ударов и шорохов. Без Web Audio игра просто молчит. */
  const sound = (build) => () => {
    try {
      const ctx = context();
      if (ctx) build(ctx);
    } catch (error) {
      /* звук недоступен */
    }
  };

  LG.sound = {
    enabled: true,
    /** Кнопка: сухой деревянный щелчок. */
    click: sound((ctx) => {
      noise(ctx, { from: 2400, q: 0.8, decay: 0.018, volume: 0.09, space: 0.05 });
      strike(ctx, { body: WOOD, pitch: 410, decay: 0.05, volume: 0.05, space: 0.08 });
    }),
    /** off — панели нет, idle — включена, live — ведут линию, down — обесточена. */
    hum(next) {
      humState = next;
      syncHum();
    },
    syncHum,
    /** Касание круга: щелчок и короткое «включение». */
    start: sound((ctx) => {
      noise(ctx, { from: 1800, q: 0.8, decay: 0.02, volume: 0.07, space: 0.1 });
      tone(ctx, { from: 165, to: 220, ratios: [1, 2], glide: 0.07, decay: 0.28, volume: 0.09, bright: 500, dark: 1100 });
    }),
    /** Линия вошла в выход: тихий отклик панели. */
    ready: sound((ctx) => {
      tone(ctx, { from: 440, ratios: [1, 1.5], attack: 0.03, decay: 0.4, volume: 0.04, bright: 1600, dark: 700, space: 0.5 });
    }),
    /** Панель решена: реле щёлкает, и питание нарастает открытой квинтой. */
    ok: sound((ctx) => {
      noise(ctx, { from: 1300, q: 0.8, decay: 0.03, volume: 0.13 });
      strike(ctx, { body: WOOD, pitch: 98, decay: 0.16, volume: 0.17 });
      tone(ctx, { from: 208, to: 220, ratios: [1, 1.5, 2, 3], glide: 0.12, attack: 0.09, decay: 1.3, volume: 0.17, bright: 2400, dark: 420, delay: 0.05, space: 0.6 });
    }),
    /** Время вышло: панель медленно гаснет. */
    bad: sound((ctx) => {
      tone(ctx, { from: 196, to: 49, ratios: [1, 1.5], type: 'sawtooth', attack: 0.02, decay: 1.1, volume: 0.15, bright: 900, dark: 110, space: 0.4 });
    }),
    /** Линия не принята: щелчок реле и просевшее жужжание. */
    fail: sound((ctx) => {
      noise(ctx, { from: 700, q: 0.7, decay: 0.04, volume: 0.13 });
      tone(ctx, { from: 131, to: 87, ratios: [1, 1.06], type: 'sawtooth', attack: 0.012, decay: 0.5, volume: 0.12, bright: 620, dark: 170, space: 0.25 });
    }),
    /** Линия втягивается обратно: тон мягко сползает вниз. */
    whoosh: sound((ctx) => {
      tone(ctx, { from: 294, to: 147, ratios: [1, 2], attack: 0.015, decay: 0.26, volume: 0.05, bright: 900, dark: 240, space: 0.2 });
    }),
  };
})(window.LineGarden);
