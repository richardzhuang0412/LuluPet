// Windows 桌面端增强音效引擎（完全兼容 web/js/ui/world/sound.js 导出接口）
// 支持两种模式：
// - 原版可爱语音音效（默认开启）：播放仓库 Resources/Sounds/ 下的官方 .m4a 音效与语音（自动过滤 visitor 与 intimate），
//   提醒类事件及未配置事件平滑回退至轻柔合成提示音；
// - 轻柔提示音模式（可在托盘/右键菜单切换）：与官方网页版一致的安静 Web Audio 合成音，适合办公环境。

export const EVENT_TONES = {
  arrive: "twoNote", awaySummary: "twoNote",
  bubble: "pop", poke: "pop", hug: "pop", kiss: "pop", nuzzle: "pop", happy: "pop", angry: "pop", cry: "pop", click: "pop",
  goVisit: "tick", goBack: "tick",
  notHome: "down",
  remind: "chime", eyedrops: "chime", pomodoro: "chime", water: "chime", stand: "chime",
  leave: null, doze: null, bgm: null,
};

export const ALWAYS_EVENTS = new Set(["remind", "eyedrops", "pomodoro", "water", "stand", "awaySummary"]);
export const VOLUMES = { small: 0.25, medium: 0.5, large: 0.8 };
const THROTTLE_MS = 280;
const MASTER = 0.35;

export function toneFor(event) {
  const key = Array.isArray(event) ? event[0] : event;
  if (typeof key !== "string" || !key) return null;
  return Object.prototype.hasOwnProperty.call(EVENT_TONES, key) ? EVENT_TONES[key] : "pop";
}

export const TONES = {
  chime: [[880, 0, 0.5, "sine", 0.9], [1318.5, 0.12, 0.6, "sine", 0.6], [1760, 0.12, 0.35, "sine", 0.15]],
  pop: [[660, 0, 0.12, "triangle", 0.9], [990, 0.02, 0.09, "sine", 0.35]],
  tick: [[1500, 0, 0.05, "triangle", 0.55]],
  twoNote: [[587.3, 0, 0.18, "sine", 0.8], [880, 0.14, 0.26, "sine", 0.8]],
  down: [[523.3, 0, 0.18, "triangle", 0.7], [392, 0.15, 0.26, "triangle", 0.7]],
};

let soundMapPromise = null;
function loadSoundMap() {
  if (!soundMapPromise) {
    soundMapPromise = fetch("/desktop-sounds/sounds.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return soundMapPromise;
}

export function createSound({ manifest, log, AudioContextCtor } = {}) {
  void manifest;
  let prefs = { on: true, volume: VOLUMES.small, bgm: false };
  let nativeSounds = window.luluDesktop?.getPrefsSync?.()?.nativeSounds !== false;
  let soundMap = null;
  let bgmPlayed = false;
  let currentBgm = null;
  let ctx = null;
  let unlocked = true; // Electron 桌面端允许自动播放音频，无需首次点击解锁
  const last = new Map();
  const docs = new WeakSet();
  const Ctor = AudioContextCtor || globalThis.AudioContext || globalThis.webkitAudioContext;

  loadSoundMap().then((m) => {
    soundMap = m;
    maybePlayBgm();
  });

  window.addEventListener("lulu-desktop-prefs", (e) => {
    if (e?.detail && typeof e.detail.nativeSounds === "boolean") {
      nativeSounds = e.detail.nativeSounds;
    }
  });

  function context() {
    if (!ctx && Ctor) {
      try { ctx = new Ctor(); } catch { ctx = null; }
    }
    return ctx;
  }

  function onGesture() {
    const c = context();
    if (!c) return;
    if (c.state === "suspended") c.resume().then(() => { unlocked = true; }, () => {});
    else unlocked = true;
  }

  function maybePlayBgm() {
    if (!nativeSounds || !prefs.on || !prefs.bgm || bgmPlayed || !soundMap?.bgm) return;
    const file = typeof soundMap.bgm === "string" ? soundMap.bgm : null;
    if (!file) return;
    bgmPlayed = true;
    try {
      currentBgm = new Audio(`/desktop-sounds/${file}`);
      currentBgm.volume = Math.min(1, prefs.volume * 0.45);
      currentBgm.play().catch(() => {});
    } catch {}
  }

  function pickClip(event, { visitor = null, intimateOK = true } = {}) {
    if (!soundMap) return null;
    const keys = Array.isArray(event) ? event : [event];
    for (const key of keys) {
      const raw = soundMap[key];
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : [raw];
      const candidates = [];
      for (const item of list) {
        if (typeof item === "string") {
          candidates.push(item);
        } else if (item && typeof item === "object" && typeof item.file === "string") {
          if (item.intimate && !intimateOK) continue;
          if (item.visitor && visitor && item.visitor !== visitor) continue;
          candidates.push(item.file);
        }
      }
      if (candidates.length) {
        return candidates[Math.floor(Math.random() * candidates.length)];
      }
    }
    return null;
  }

  function playFile(file) {
    try {
      const audio = new Audio(`/desktop-sounds/${file}`);
      audio.volume = Math.min(1, Math.max(0.05, prefs.volume * 0.85));
      audio.play().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  function tone(name) {
    const c = context();
    const notes = TONES[name];
    if (!c || !notes) return;
    if (c.state === "suspended") c.resume().catch(() => {});
    const out = c.createGain();
    out.gain.value = MASTER * prefs.volume;
    out.connect(c.destination);
    const t0 = c.currentTime + 0.01;
    let end = t0;
    for (const [f, at, len, wave, g] of notes) {
      const o = c.createOscillator();
      const env = c.createGain();
      o.type = wave;
      o.frequency.setValueAtTime(f, t0 + at);
      env.gain.setValueAtTime(0.0001, t0 + at);
      env.gain.exponentialRampToValueAtTime(g, t0 + at + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      o.connect(env).connect(out);
      o.start(t0 + at);
      o.stop(t0 + at + len + 0.02);
      end = Math.max(end, t0 + at + len + 0.05);
    }
    setTimeout(() => { try { out.disconnect(); } catch {} }, Math.ceil((end - c.currentTime) * 1000) + 100);
  }

  return {
    unlock(doc) {
      if (!doc || docs.has(doc)) return;
      docs.add(doc);
      doc.addEventListener("pointerdown", onGesture, { capture: true });
      doc.addEventListener("keydown", onGesture, { capture: true });
    },
    play(event, opts = {}) {
      if (!prefs.on) return null;
      const key = Array.isArray(event) ? event[0] : event;
      const now = Date.now();
      if (now - (last.get(key) ?? -Infinity) < THROTTLE_MS) return null;

      // 优先播放原版可爱语音/音效（click 映射到 poke/happy 或轻柔 pop）
      if (nativeSounds && soundMap) {
        const lookup = key === "click" ? ["poke", "bubble"] : event;
        const clip = pickClip(lookup, opts);
        if (clip) {
          last.set(key, now);
          log?.(`[sound-native] ${key} → ${clip}`);
          playFile(clip);
          return clip;
        }
      }

      const name = toneFor(event);
      if (!name) return null;
      last.set(key, now);
      log?.(`[sound] ${key} → ${name}`);
      tone(name);
      return name;
    },
    setPrefs(p = {}) {
      prefs = {
        on: p.on ?? prefs.on,
        volume: Number.isFinite(p.volume) ? Math.min(1, Math.max(0, p.volume)) : prefs.volume,
        bgm: !!(p.bgm ?? prefs.bgm),
      };
      if (currentBgm) {
        if (!prefs.on || !prefs.bgm) { try { currentBgm.pause(); } catch {} }
        else currentBgm.volume = Math.min(1, prefs.volume * 0.45);
      }
      maybePlayBgm();
    },
    get prefs() { return { ...prefs }; },
    get unlocked() { return unlocked; },
  };
}
