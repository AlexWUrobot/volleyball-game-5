/* ============================================================
   CHICK VOLLEY — retro volleyball, 1v1 and 2v2
   Chicks are solid bodies: teammates collide, can stand on
   each other's heads, and jump off a teammate for tower spikes.
   Online: host runs physics, guests stream inputs.
   ============================================================ */

"use strict";

// ---------- constants ----------
const W = 768, H = 432;
const GROUND = 396;
const NET_X = W / 2;
const NET_W = 8;
const NET_TOP = 250;
const P_R = 26;
const B_R = 18;
const MOVE = 5.4;
const JUMP_V = -15.5;
const P_GRAV = 0.9;
const B_GRAV = 0.36;
const B_MAX = 17;
const WIN_SCORE = 15;
const SWING_DUR = 14;          // frames of wing-swing animation on a power hit

// (undocumented) size states — switched by voice, see speech module
const SIZE_SCALE = { normal: 1, large: 2, small: 0.6 };
const JUMP_MUL = { normal: 1, large: Math.sqrt(0.8), small: Math.sqrt(1.5) }; // jump HEIGHT = 0.8x / 1.5x
const SIZE_DUR = 15 * 60;      // 15 s at 60 fps, then back to normal

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

// ---------- tiny sound engine ----------
const AC = window.AudioContext || window.webkitAudioContext;
let audio = null;
function beep(freq, dur = 0.07, type = "square", vol = 0.12, slide = 0) {
  try {
    if (!audio) audio = new AC();
    const t = audio.currentTime;
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(audio.destination);
    o.start(t); o.stop(t + dur);
  } catch { /* audio unlocks after first user gesture */ }
}
const sfx = {
  hit:   () => beep(340, 0.06),
  smash: () => beep(160, 0.12, "sawtooth", 0.16, -80),
  wall:  () => beep(220, 0.04, "triangle", 0.08),
  bonk:  () => beep(500, 0.04, "triangle", 0.06),
  point: () => { beep(523, 0.09); setTimeout(() => beep(659, 0.09), 90); setTimeout(() => beep(784, 0.14), 180); },
  lose:  () => { beep(392, 0.12); setTimeout(() => beep(311, 0.18, "square", 0.12, -40), 130); },
  win:   () => [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => beep(f, 0.12), i * 110)),
};

// ---------- input ----------
const keysRaw = {};
const KEYSET_ARROWS = { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", hit: "Space" };
const KEYSET_WASD   = { left: "KeyA", right: "KeyD", up: "KeyW", hit: "KeyF" };
const NO_KEYS = { l: false, r: false, u: false, h: false };

addEventListener("keydown", (e) => {
  keysRaw[e.code] = true;
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Space"].includes(e.code)) e.preventDefault();
  if (game.phase === "over" && e.code === "Space") requestRematch();
});
addEventListener("keyup", (e) => (keysRaw[e.code] = false));

function readKeys(set) {
  return { l: !!keysRaw[set.left], r: !!keysRaw[set.right], u: !!keysRaw[set.up], h: !!keysRaw[set.hit] };
}

// touch controls
const touchPad = document.getElementById("touch");
if ("ontouchstart" in window) {
  touchPad.classList.remove("hidden");
  touchPad.querySelectorAll("button").forEach((b) => {
    const code = b.dataset.k;
    const on  = (e) => { e.preventDefault(); keysRaw[code] = true; if (game.phase === "over" && code === "Space") requestRematch(); };
    const off = (e) => { e.preventDefault(); keysRaw[code] = false; };
    b.addEventListener("pointerdown", on);
    b.addEventListener("pointerup", off);
    b.addEventListener("pointercancel", off);
    b.addEventListener("pointerleave", off);
  });
}

// ---------- voice control ----------
// Your SHOUT is the attack button: mic RMS level is mapped to 0–100%,
// crossing 80% latches a "hit" (released once you quiet down below 60%).
const VOICE_TRIGGER = 80;
const VOICE_RELEASE = 60;

const voice = {
  ready: false, denied: false,
  level: 0,            // smoothed 0–100
  hit: false,          // hysteresis-latched attack trigger
  analyser: null, data: null, stream: null, acx: null,
  recorder: null, chunks: [], myBlob: null,
};

async function initVoice() {
  if (voice.ready || voice.denied) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    voice.denied = true;
    micNote("NO MIC ACCESS — SPACE WORKS AS BACKUP");
    return;
  }
  try {
    voice.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    voice.acx = new AC();
    if (voice.acx.state === "suspended") voice.acx.resume();
    const src = voice.acx.createMediaStreamSource(voice.stream);
    voice.analyser = voice.acx.createAnalyser();
    voice.analyser.fftSize = 512;
    voice.data = new Uint8Array(voice.analyser.fftSize);
    src.connect(voice.analyser);
    voice.ready = true;
    micNote("");
    maybeStartRecording(); // in case the match already started while waiting for permission
  } catch {
    voice.denied = true;
    micNote("MIC BLOCKED — SPACE WORKS AS BACKUP");
  }
}

function updateVoice() {
  if (!voice.ready) { voice.level = 0; voice.hit = false; return; }
  voice.analyser.getByteTimeDomainData(voice.data);
  let sum = 0;
  for (let i = 0; i < voice.data.length; i++) {
    const d = (voice.data[i] - 128) / 128;
    sum += d * d;
  }
  const rms = Math.sqrt(sum / voice.data.length);
  const target = Math.min(100, rms * 320);
  // fast attack, gentle decay — the bar snaps up with a shout, falls smoothly
  voice.level = target > voice.level ? target : voice.level * 0.86;
  if (voice.level >= VOICE_TRIGGER) voice.hit = true;
  else if (voice.level < VOICE_RELEASE) voice.hit = false;
}

// ---- match recording (each player records their own mic) ----
function maybeStartRecording() {
  if (!voice.stream || !window.MediaRecorder) return;
  if (voice.recorder && voice.recorder.state === "recording") return;
  if (game.phase !== "play" && game.phase !== "point") return;
  try {
    voice.chunks = [];
    voice.myBlob = null;
    const opts = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32000 }
      : {};
    voice.recorder = new MediaRecorder(voice.stream, opts);
    voice.recorder.ondataavailable = (e) => e.data.size && voice.chunks.push(e.data);
    voice.recorder.onstop = onRecordingDone;
    voice.recorder.start(1000);
  } catch { /* recording unsupported — bars still work */ }
}

function stopRecording() {
  if (voice.recorder && voice.recorder.state === "recording") voice.recorder.stop();
}

function onRecordingDone() {
  if (!voice.chunks.length) return;
  voice.myBlob = new Blob(voice.chunks, { type: voice.recorder.mimeType || "audio/webm" });

  // attach my recording under every bar I control (local co-op shares one mic)
  humanLocalIndices().forEach((i) => attachRecording(i, voice.myBlob));

  // online: share my shouts with everyone else (skip if huge)
  if ((game.mode === "host" || game.mode === "guest") && ws && ws.readyState === 1
      && voice.myBlob.size < 5 * 1024 * 1024) {
    const fr = new FileReader();
    fr.onload = () => {
      const data = String(fr.result).split(",")[1];
      ws.send(JSON.stringify({ type: "relay", what: "audio", slot: game.mySlot, mime: voice.myBlob.type, data }));
    };
    fr.readAsDataURL(voice.myBlob);
  }
}

function attachRecording(slot, blob) {
  const ref = barRefs[slot];
  if (!ref) return;
  const url = URL.createObjectURL(blob);
  ref.dl.href = url;
  const ext = (blob.type || "").includes("ogg") ? "ogg" : "webm";
  ref.dl.download = `chick-volley-${ref.label.replace(/\s+/g, "-").toLowerCase()}-shouts.${ext}`;
  ref.dl.classList.remove("hidden");
}

async function receiveSharedAudio(m) {
  try {
    const blob = await (await fetch(`data:${m.mime};base64,${m.data}`)).blob();
    attachRecording(m.slot, blob);
  } catch { /* ignore malformed audio */ }
}

// ---- volume bars UI ----
const barsEl = document.getElementById("bars");
const micNoteEl = document.getElementById("micNote");
let barRefs = [];
let cpuVol = [];

function micNote(text) {
  micNoteEl.textContent = text;
  micNoteEl.classList.toggle("hidden", !text);
}

function humanLocalIndices() {
  switch (game.mode) {
    case "ai": case "ai2": return [0];
    case "local": case "coop": return [0, 1];
    case "host": case "guest": return [game.mySlot];
    default: return [];
  }
}

function barLabel(i) {
  switch (game.mode) {
    case "ai":    return i === 0 ? "YOU" : "CPU";
    case "local": return i === 0 ? "P1" : "P2";
    case "ai2":   return ["YOU", "CPU ALLY", "CPU 1", "CPU 2"][i];
    case "coop":  return ["P1", "P2", "CPU 1", "CPU 2"][i];
    default: { // online
      if (i === game.mySlot) return "YOU";
      const t = teamOfSlot(i);
      if (t === game.myTeam) return "ALLY";
      return game.teamSize === 1 ? "RIVAL" : `RIVAL ${(i % 2) + 1}`;
    }
  }
}

function rebuildBars() {
  barsEl.innerHTML = "";
  barRefs = [];
  cpuVol = new Array(game.players.length).fill(0);
  game.volumes = new Array(game.players.length).fill(0);
  game.players.forEach((p, i) => {
    const wrap = document.createElement("div");
    wrap.className = `vbar t${p.team}` + (humanLocalIndices().includes(i) ? " mine" : "");
    wrap.innerHTML =
      `<div class="vbar-track"><div class="vbar-tick"></div><div class="vbar-fill"></div></div>` +
      `<div class="vbar-label">${barLabel(i)}</div>` +
      `<div class="vbar-status"></div>` +
      `<a class="vbar-dl hidden">⬇ AUDIO</a>`;
    barsEl.appendChild(wrap);
    barRefs.push({ fill: wrap.querySelector(".vbar-fill"), dl: wrap.querySelector(".vbar-dl"), status: wrap.querySelector(".vbar-status"), label: barLabel(i) });
  });
  barsEl.classList.remove("hidden");
}

function updateVolumes(keys) {
  const n = game.players.length;
  if (!game.volumes || game.volumes.length !== n) return;

  // CPU chicks "shout" when they power-hit, then fade
  for (let i = 0; i < n; i++) {
    if (keys && keys[i] && keys[i].isAI && keys[i].h) cpuVol[i] = 88 + Math.random() * 12;
    cpuVol[i] *= 0.9;
  }

  const mine = humanLocalIndices();
  for (let i = 0; i < n; i++) {
    if (mine.includes(i)) game.volumes[i] = voice.level;
    else if (game.mode === "host") game.volumes[i] = remoteVol[i] || cpuVol[i] || 0;
    else if (game.mode !== "guest") game.volumes[i] = cpuVol[i]; // offline CPU bars
    // guest: remote values arrive via applyState; own overridden above
  }
}

function renderBars() {
  barRefs.forEach((r, i) => {
    const v = Math.max(0, Math.min(100, game.volumes ? game.volumes[i] || 0 : 0));
    r.fill.style.height = v + "%";
    r.fill.classList.toggle("hot", v >= VOICE_TRIGGER);
    const p = game.players[i];
    if (p && p.sizeState !== "normal" && p.sizeT > 0) {
      const label = p.sizeState === "large" ? "LARGE" : "SMALL";
      r.status.textContent = `${label} ${Math.ceil(p.sizeT / 60)}`;
      r.status.className = "vbar-status " + p.sizeState;
    } else if (r.status.textContent) {
      r.status.textContent = "";
      r.status.className = "vbar-status";
    }
  });
}

// ---------- speech commands (hidden feature — not shown in any rules) ----------
// While the mic measures volume, the Web Speech API also listens for Mandarin.
// GROW (1): small→normal · normal→large(15s) · large→reset the 15s timer
// SHRINK (2): large→normal · normal→small(15s) · small→reset the 15s timer
const speech = { rec: null, active: false, cool: { 1: 0, 2: 0 } };
let pendingCmd = null;  // guest → host: latest un-acked size command
let cmdSeq = 0;
let lastCmdId = {};     // host side: slot -> last applied command id

function initSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR || speech.rec) return; // silently unavailable outside Chrome/Edge
  try {
    const r = new SR();
    r.lang = "zh-TW";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let text = "";
      for (let i = e.resultIndex; i < e.results.length; i++) text += e.results[i][0].transcript;
      if (/長大|长大/.test(text)) trySpeechCmd(1);
      if (/縮小|缩小/.test(text)) trySpeechCmd(2);
    };
    r.onend = () => { if (speech.active) { try { r.start(); } catch {} } };
    r.onerror = () => {};
    r.start();
    speech.active = true;
    speech.rec = r;
  } catch { /* not supported — game plays fine without it */ }
}

function trySpeechCmd(cmd) {
  const now = performance.now();
  if (now < speech.cool[cmd]) return; // interim results repeat; 2s debounce per command
  speech.cool[cmd] = now + 2000;
  issueSizeCmd(cmd);
}

function issueSizeCmd(cmd) {
  if (game.phase !== "play" && game.phase !== "point") return;
  if (game.mode === "guest") {
    pendingCmd = { c: cmd, ci: ++cmdSeq, ttl: 60 }; // piggybacks on input packets until acked by time
  } else {
    humanLocalIndices().forEach((i) => applySizeCmd(game.players[i], cmd));
  }
}

function applySizeCmd(p, cmd) {
  if (!p) return;
  if (cmd === 1) setSize(p, p.sizeState === "small" ? "normal" : "large");
  else if (cmd === 2) setSize(p, p.sizeState === "large" ? "normal" : "small");
}

function setSize(p, s) {
  p.sizeState = s;
  p.sizeT = s === "normal" ? 0 : SIZE_DUR; // re-entering the same state resets the countdown
}

// ---------- game state ----------
// Player indices: 1v1 -> [left, right]
//                 2v2 -> [L-front, L-back, R-front, R-back]
const SPAWNS = {
  1: { 0: [0.25], 1: [0.75] },
  2: { 0: [0.34, 0.12], 1: [0.66, 0.88] },
};

function newPlayer(team, order, teamSize) {
  return {
    team, order,
    x: W * SPAWNS[teamSize][team][order],
    y: GROUND - P_R,
    vy: 0,
    onGround: true,
    supported: false,   // standing on a teammate's head
    gFlag: true,        // onGround || supported (also synced to guests)
    dxFrame: 0,
    dir: team === 0 ? 1 : -1,
    sq: 0,
    swType: 0,   // 0 none · 1 loft (low→high, scoops up) · 2 spike (high→low, chops down)
    swT: 0,      // frames remaining in the swing
    sizeState: "normal", // "normal" | "large" | "small" (voice-switched)
    sizeT: 0,            // frames until reverting to normal
    r: P_R,              // current body radius = P_R * SIZE_SCALE[sizeState]
    lastTouch: -99,
  };
}
function newBall(serveTeam, teamSize) {
  return {
    x: teamSize === 2 ? (serveTeam === 0 ? W * 0.22 : W * 0.78)
                      : (serveTeam === 0 ? W * 0.25 : W * 0.75),
    y: 110,
    vx: 0, vy: 0, rot: 0,
    trail: [],
  };
}

const game = {
  mode: null,          // "ai" | "local" | "ai2" | "coop" | "host" | "guest"
  phase: "menu",       // "menu" | "play" | "point" | "over"
  teamSize: 1,         // players per team
  players: [],
  ball: null,
  score: [0, 0],
  serveTeam: 0,
  frame: 0,
  freeze: 0,
  banner: "",
  shake: 0,
  mySlot: 0,           // my player index (online)
  myTeam: 0,
};

function buildPlayers(teamSize) {
  const arr = [];
  for (let t = 0; t < 2; t++)
    for (let o = 0; o < teamSize; o++) arr.push(newPlayer(t, o, teamSize));
  // order: [T0O0, T0O1, T1O0, T1O1] -> matches slot map on the server
  return teamSize === 1
    ? [arr[0], arr[1]]
    : [arr[0], arr[1], arr[2], arr[3]];
}

function resetRound(serveTeam) {
  const old = game.players;
  game.players = buildPlayers(game.teamSize);
  // size effects are timer-based, not round-based — carry them across point resets
  if (old && old.length === game.players.length) {
    game.players.forEach((p, i) => {
      p.sizeState = old[i].sizeState || "normal";
      p.sizeT = old[i].sizeT || 0;
      p.r = P_R * SIZE_SCALE[p.sizeState];
      p.y = GROUND - p.r;
    });
  }
  game.ball = newBall(serveTeam, game.teamSize);
  game.serveTeam = serveTeam;
}

function startGame(mode, teamSize) {
  game.mode = mode;
  game.teamSize = teamSize;
  game.score = [0, 0];
  game.banner = "";
  game.phase = "play";
  if (mode !== "guest") game.myTeam = mode === "host" ? teamOfSlot(game.mySlot) : 0;
  resetRound(Math.random() < 0.5 ? 0 : 1);
  hide(menuEl); hide(lobbyEl);
  rebuildBars();
  maybeStartRecording();
  if (audio && audio.state === "suspended") audio.resume();
}

function teamOfSlot(slot) {
  return game.teamSize === 1 ? slot : (slot < 2 ? 0 : 1);
}
function teammateOf(i) {
  if (game.teamSize === 1) return null;
  return game.players[i < 2 ? 1 - i : 5 - i]; // 0<->1, 2<->3
}

// ---------- physics ----------
function stepPlayer(p, k) {
  const prevX = p.x;

  // size effect ticks down; expiry returns the chick to normal
  if (p.sizeT > 0 && --p.sizeT === 0) p.sizeState = "normal";
  p.r = P_R * SIZE_SCALE[p.sizeState];

  if (k.l && !k.r) { p.x -= MOVE; p.dir = -1; }
  if (k.r && !k.l) { p.x += MOVE; p.dir = 1; }

  const minX = p.team === 0 ? p.r : NET_X + NET_W / 2 + p.r;
  const maxX = p.team === 0 ? NET_X - NET_W / 2 - p.r : W - p.r;
  p.x = Math.max(minX, Math.min(maxX, p.x));

  // can jump off the ground OR off a teammate's head
  if (k.u && (p.onGround || p.supported)) {
    p.vy = JUMP_V * JUMP_MUL[p.sizeState]; // v ∝ √height → exact 0.8x / 1.5x jump height
    p.onGround = false;
    p.supported = false;
    p.sq = -6;
  }

  p.vy += P_GRAV;
  p.y += p.vy;

  if (p.y >= GROUND - p.r) {
    if (!p.onGround && !p.supported) p.sq = 6;
    p.y = GROUND - p.r;
    p.vy = 0;
    p.onGround = true;
  } else {
    p.onGround = false;
  }

  if (p.sq > 0) p.sq--;
  if (p.sq < 0) p.sq++;
  if (p.swT > 0) p.swT--;

  p.dxFrame = p.x - prevX;
}

// Solid chicks: teammates push each other apart, and a chick falling
// onto a teammate lands on their head (and rides along when they move).
function resolvePlayers() {
  const ps = game.players;
  // clear support, then re-derive from current contacts
  ps.forEach((p) => (p.supported = false));

  for (let i = 0; i < ps.length; i++) {
    for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (a.team !== b.team) continue; // opponents never share a half
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const rr = a.r + b.r;
      if (dist === 0 || dist >= rr) continue;

      const top = a.y < b.y ? a : b;
      const bot = top === a ? b : a;

      // Landing on a head: mostly-vertical contact while falling/resting
      if (Math.abs(dx) < bot.r * 0.95 && top.vy >= bot.vy - 0.1 && !top.onGround) {
        const wasFalling = top.vy > 2;
        top.y = bot.y - rr + 4;
        if (top.vy > 0) top.vy = 0;
        top.supported = true;
        top.carrier = bot;
        if (wasFalling) { top.sq = 5; sfx.bonk(); }
      } else {
        // Side contact: shove apart equally
        const overlap = rr - dist;
        const nx = dx / dist;
        a.x -= nx * overlap * 0.5;
        b.x += nx * overlap * 0.5;
        clampX(a); clampX(b);
      }
    }
  }

  // ride the carrier's horizontal movement
  ps.forEach((p) => {
    if (p.supported && p.carrier) {
      p.x += p.carrier.dxFrame;
      clampX(p);
    }
    p.gFlag = p.onGround || p.supported;
  });
  ps.forEach((p) => (p.dxFrame = 0)); // consumed; stepPlayer refreshes it each frame
}

function clampX(p) {
  const r = p.r || P_R;
  const minX = p.team === 0 ? r : NET_X + NET_W / 2 + r;
  const maxX = p.team === 0 ? NET_X - NET_W / 2 - r : W - r;
  p.x = Math.max(minX, Math.min(maxX, p.x));
}

function stepBall(b) {
  b.vy += B_GRAV;
  b.vx = Math.max(-B_MAX, Math.min(B_MAX, b.vx));
  b.vy = Math.max(-B_MAX, Math.min(B_MAX, b.vy));
  b.x += b.vx;
  b.y += b.vy;
  b.rot += b.vx * 0.05;

  if (b.x < B_R)     { b.x = B_R;     b.vx = Math.abs(b.vx) * 0.92; sfx.wall(); }
  if (b.x > W - B_R) { b.x = W - B_R; b.vx = -Math.abs(b.vx) * 0.92; sfx.wall(); }
  if (b.y < B_R)     { b.y = B_R;     b.vy = Math.abs(b.vy) * 0.92; }

  const nl = NET_X - NET_W / 2, nr = NET_X + NET_W / 2;
  if (b.x + B_R > nl && b.x - B_R < nr && b.y + B_R > NET_TOP) {
    if (b.y < NET_TOP + 10 && b.vy > 0) {
      b.y = NET_TOP - B_R;
      b.vy = -Math.abs(b.vy) * 0.7;
      b.vx *= 0.7;
    } else if (b.vx > 0) {
      b.x = nl - B_R; b.vx = -Math.abs(b.vx) * 0.85;
    } else {
      b.x = nr + B_R; b.vx = Math.abs(b.vx) * 0.85;
    }
    sfx.wall();
  }

  b.trail.push({ x: b.x, y: b.y });
  if (b.trail.length > 8) b.trail.shift();

  if (b.y > GROUND - B_R) {
    const landedTeam = b.x < NET_X ? 0 : 1;
    scorePoint(landedTeam === 0 ? 1 : 0);
  }
}

function collidePlayerBall(p, k, b) {
  const pr = p.r || P_R;
  const dx = b.x - p.x, dy = b.y - p.y;
  const dist = Math.hypot(dx, dy);
  if (dist > pr + B_R) return;
  if (game.frame - p.lastTouch < 8) return;
  p.lastTouch = game.frame;

  const nx = dist ? dx / dist : 0, ny = dist ? dy / dist : -1;

  if (k.h) {
    const toward = p.team === 0 ? 1 : -1;
    b.vx = toward * 14 + (k.l ? -3 : 0) + (k.r ? 3 : 0);
    b.vy = k.u ? -13 : (p.gFlag ? -4 : 9);
    // wing swing: ↑+hit scoops up (6 → 12 o'clock), otherwise chops down (12 → 6)
    p.swType = k.u ? 1 : 2;
    p.swT = SWING_DUR;
    p.dir = toward; // face the attack
    game.shake = 8;
    sfx.smash();
  } else {
    const inputX = (k.r ? 1 : 0) - (k.l ? 1 : 0);
    b.vx = nx * 8 + inputX * 2.5;
    b.vy = ny * 8 - 6.5;
    sfx.hit();
  }
  b.x = p.x + nx * (pr + B_R + 1);
  b.y = p.y + ny * (pr + B_R + 1);
}

function scorePoint(winnerTeam) {
  game.score[winnerTeam]++;
  game.freeze = 55;
  game.phase = "point";
  game.serveTeam = winnerTeam;

  if (game.score[winnerTeam] >= WIN_SCORE) {
    game.phase = "over";
    game.banner = teamName(winnerTeam) + " WIN!";
    (isMyTeam(winnerTeam) ? sfx.win : sfx.lose)();
    stopRecording(); // download buttons appear under the bars
  } else {
    game.banner = teamName(winnerTeam) + " SCORE!";
    (isMyTeam(winnerTeam) ? sfx.point : sfx.lose)();
  }
  if (game.mode === "host") netSendState(true);
}

function teamName(t) {
  switch (game.mode) {
    case "ai":    return t === 0 ? "YOU" : "CPU";
    case "ai2":   return t === 0 ? "YOUR TEAM" : "CPU TEAM";
    case "coop":  return t === 0 ? "YOUR TEAM" : "CPU TEAM";
    case "local": return t === 0 ? "P1" : "P2";
    default:      return t === game.myTeam ? (game.teamSize === 2 ? "YOUR TEAM" : "YOU") : "RIVALS";
  }
}
function isMyTeam(t) {
  if (game.mode === "host" || game.mode === "guest") return t === game.myTeam;
  return t === 0;
}

// ---------- AI ----------
// 2v2 role play: the teammate closer to the ball chases it,
// the other returns to a home spot (front near the net, back deep).
function aiKeys(p, b) {
  const k = { l: false, r: false, u: false, h: false };
  const onMySide = p.team === 0 ? b.x < NET_X : b.x > NET_X;

  const margin = 50;
  const lo = p.team === 0 ? margin : NET_X + margin;
  const hi = p.team === 0 ? NET_X - margin : W - margin;
  const predicted = Math.max(lo, Math.min(hi, b.x + b.vx * 4));

  const home = p.team === 0
    ? (p.order === 0 ? NET_X - 85 : W * 0.14)
    : (p.order === 0 ? NET_X + 85 : W * 0.86);

  let target = home;
  if (onMySide) {
    const mate = teammateOf(game.players.indexOf(p));
    if (!mate) {
      target = predicted;
    } else {
      const myD = Math.abs(p.x - predicted);
      const mateD = Math.abs(mate.x - predicted);
      const iChase = myD < mateD - 2 || (Math.abs(myD - mateD) <= 2 && p.order === 0);
      target = iChase ? predicted : home;
    }
  }

  if (p.x < target - 8) k.r = true;
  else if (p.x > target + 8) k.l = true;

  const dx = b.x - p.x, dy = b.y - p.y;
  const dist = Math.hypot(dx, dy);

  if (onMySide && dist < 110 && b.y < p.y + 10 && (p.onGround || p.supported) && Math.random() < 0.25) k.u = true;
  if (onMySide && dist < P_R + B_R + 12 && Math.random() < 0.55) {
    k.h = true;
    k.u = b.y < NET_TOP + 40;
  }
  return k;
}

// ---------- networking ----------
let ws = null;
let remoteKeys = {};        // slot -> keys (host side)
let remoteVol = {};         // slot -> mic level 0-100 (host side)
let lastSentInput = "";
let rematchAsked = false;

function wsURL() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}`;
}

function connect(onOpen) {
  ws = new WebSocket(wsURL());
  ws.onopen = onOpen;
  ws.onclose = () => {
    if (game.mode === "host" || game.mode === "guest") toMenu("Connection lost.");
  };
  ws.onerror = () => menuMsg("Could not reach server.", true);
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.type) {
      case "created":
        lastRoomCode = m.code;
        showLobby(m.count, m.size);
        break;
      case "lobby":
        showLobby(m.count, m.size);
        break;
      case "start": {
        game.mySlot = m.slot;
        const teamSize = m.size === 4 ? 2 : 1;
        game.teamSize = teamSize;
        game.myTeam = teamSize === 1 ? m.slot : (m.slot < 2 ? 0 : 1);
        remoteKeys = {};
        lastCmdId = {};
        pendingCmd = null;
        startGame(m.slot === 0 ? "host" : "guest", teamSize);
        if (m.slot === 0) netSendState(true);
        break;
      }
      case "state":
        if (game.mode === "guest") applyState(m.s);
        break;
      case "input":
        remoteKeys[m.slot] = m.k;
        remoteVol[m.slot] = m.v || 0;
        if (m.ci && m.ci !== lastCmdId[m.slot]) {
          lastCmdId[m.slot] = m.ci;
          applySizeCmd(game.players[m.slot], m.c);
        }
        break;
      case "relay":
        if (m.what === "rematch" && game.mode === "host" && game.phase === "over")
          game.banner = "REMATCH? PRESS SPACE";
        if (m.what === "audio") receiveSharedAudio(m);
        break;
      case "peer-left":
        toMenu("A player left the game.");
        break;
      case "error":
        menuMsg(m.reason, true);
        break;
    }
  };
}

function netSendState(force) {
  if (!ws || ws.readyState !== 1) return;
  if (!force && game.frame % 2 !== 0) return; // 30 Hz
  const s = {
    n: game.teamSize,
    p: game.players.map((p) => [p.x | 0, p.y | 0, p.dir, p.sq, p.gFlag ? 1 : 0, p.swType, p.swT,
      p.sizeState === "large" ? 1 : p.sizeState === "small" ? 2 : 0, Math.ceil(p.sizeT / 60)]),
    b: [game.ball.x | 0, game.ball.y | 0, +game.ball.rot.toFixed(2)],
    sc: game.score,
    v: (game.volumes || []).map((x) => Math.round(x)),
    ph: game.phase,
    bn: game.banner,
  };
  ws.send(JSON.stringify({ type: "state", s }));
}

function applyState(s) {
  if (s.n !== game.teamSize || s.p.length !== game.players.length) {
    game.teamSize = s.n;
    game.players = buildPlayers(s.n);
    game.ball = newBall(0, s.n);
    rebuildBars();
  }
  s.p.forEach((a, i) => {
    const p = game.players[i];
    p.x = a[0]; p.y = a[1]; p.dir = a[2]; p.sq = a[3]; p.gFlag = !!a[4];
    p.swType = a[5] || 0; p.swT = a[6] || 0;
    p.sizeState = a[7] === 1 ? "large" : a[7] === 2 ? "small" : "normal";
    p.r = P_R * SIZE_SCALE[p.sizeState];
    p.sizeT = (a[8] || 0) * 60;
  });
  const b = game.ball;
  b.trail.push({ x: b.x, y: b.y });
  if (b.trail.length > 8) b.trail.shift();
  b.x = s.b[0]; b.y = s.b[1]; b.rot = s.b[2];
  game.score = s.sc;
  if (s.v && game.volumes) {
    s.v.forEach((v, i) => { if (i !== game.mySlot) game.volumes[i] = v; });
  }
  const wasOver = game.phase === "over";
  game.phase = s.ph;
  game.banner = s.bn;
  if (game.phase === "over" && !wasOver) stopRecording();      // match just ended
  if (game.phase !== "over" && wasOver) maybeStartRecording(); // host started a rematch
}

function netSendInput() {
  if (!ws || ws.readyState !== 1) return;
  const raw = readKeys(KEYSET_ARROWS);
  const k = { ...raw, h: raw.h || voice.hit };
  const v = Math.round(voice.level);
  const enc = JSON.stringify(k) + v;
  if (enc !== lastSentInput || game.frame % 4 === 0 || pendingCmd) {
    lastSentInput = enc;
    const msg = { type: "input", k, v };
    if (pendingCmd) {
      msg.c = pendingCmd.c;
      msg.ci = pendingCmd.ci;
      if (--pendingCmd.ttl <= 0) pendingCmd = null; // resend ~1s for packet-loss safety
    }
    ws.send(JSON.stringify(msg));
  }
}

function requestRematch() {
  if (game.phase !== "over") return;
  if (game.mode === "host") {
    startGame("host", game.teamSize);
    netSendState(true);
  } else if (game.mode === "guest") {
    if (!rematchAsked && ws && ws.readyState === 1) {
      rematchAsked = true;
      ws.send(JSON.stringify({ type: "relay", what: "rematch" }));
      game.banner = "REMATCH REQUESTED…";
      setTimeout(() => (rematchAsked = false), 3000);
    }
  } else {
    startGame(game.mode, game.teamSize);
  }
}

// ---------- rendering ----------
const TEAM_COLORS = [
  [{ body: "#ffd93d", wing: "#f0a13a" }, { body: "#ffb830", wing: "#d98324" }],
  [{ body: "#ff8fa3", wing: "#e46a86" }, { body: "#ff6b6b", wing: "#d94f4f" }],
];

function draw() {
  const b = game.ball;
  ctx.save();
  if (game.shake > 0) {
    ctx.translate((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);
    game.shake--;
  }

  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#ffd9a0");
  sky.addColorStop(0.45, "#ff9e7a");
  sky.addColorStop(0.75, "#7fd0e8");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = "#fff1b8";
  ctx.beginPath(); ctx.arc(W * 0.5, 120, 46, 0, 7); ctx.fill();
  ctx.fillStyle = "rgba(255,241,184,0.35)";
  ctx.beginPath(); ctx.arc(W * 0.5, 120, 62, 0, 7); ctx.fill();

  ctx.fillStyle = "#2f9ec4";
  ctx.fillRect(0, 330, W, GROUND - 330);
  ctx.fillStyle = "rgba(255,255,255,0.25)";
  for (let i = 0; i < 6; i++) {
    const wx = ((game.frame * 0.6 + i * 140) % (W + 80)) - 40;
    ctx.fillRect(wx, 338 + i * 9, 46, 2);
  }

  ctx.fillStyle = "#f2c879";
  ctx.fillRect(0, GROUND, W, H - GROUND);
  ctx.fillStyle = "#e0b25f";
  ctx.fillRect(0, GROUND, W, 5);

  ctx.fillStyle = "#3a2d20";
  ctx.fillRect(NET_X - NET_W / 2 - 3, NET_TOP - 6, NET_W + 6, 8);
  ctx.fillStyle = "#fff6e5";
  ctx.fillRect(NET_X - NET_W / 2, NET_TOP, NET_W, GROUND - NET_TOP);
  ctx.strokeStyle = "rgba(58,45,32,0.5)";
  ctx.lineWidth = 1;
  for (let y = NET_TOP + 8; y < GROUND; y += 12) {
    ctx.beginPath(); ctx.moveTo(NET_X - NET_W / 2, y); ctx.lineTo(NET_X + NET_W / 2, y); ctx.stroke();
  }

  game.players.forEach((p) => shadow(p.x, (p.r || P_R) * 1.2));
  shadow(b.x, B_R * 1.1 * Math.max(0.4, 1 - (GROUND - b.y) / 500));

  b.trail.forEach((t, i) => {
    ctx.fillStyle = `rgba(255,255,255,${0.05 + i * 0.02})`;
    ctx.beginPath(); ctx.arc(t.x, t.y, B_R * (0.4 + i * 0.06), 0, 7); ctx.fill();
  });

  // draw back-row chicks first so stacked ones layer nicely
  [...game.players]
    .sort((a, b2) => b2.y - a.y)
    .forEach((p) => {
      const c = TEAM_COLORS[p.team][p.order] || TEAM_COLORS[p.team][0];
      drawChick(p, c.body, c.wing);
    });

  drawBall(b);
  drawHUD();

  ctx.restore();
}

function shadow(x, r) {
  ctx.fillStyle = "rgba(0,0,0,0.15)";
  ctx.beginPath(); ctx.ellipse(x, GROUND + 4, r, r * 0.28, 0, 0, 7); ctx.fill();
}

function drawChick(p, body, wing) {
  const R = p.r || P_R;
  const squash = p.sq / 14;
  const rx = R * (1 + Math.max(0, squash) * 0.4 - Math.min(0, squash) * -0.15);
  const ry = R * (1 - Math.max(0, squash) * 0.35 + Math.min(0, squash) * -0.2);
  const y = p.y + (R - ry);

  ctx.fillStyle = body;
  ctx.beginPath(); ctx.ellipse(p.x, y, rx, ry, 0, 0, 7); ctx.fill();

  ctx.fillStyle = wing;
  if (p.swT > 0 && p.swType) {
    // Wing sweeps an arc around the body, through the chick's front.
    // Angles in facing-right space: -90° = 12 o'clock, +90° = 6 o'clock, 0° = front.
    // Loft:  +90° → -90° (bottom scoops up — counterclockwise when facing right)
    // Spike: -90° → +90° (top chops down — clockwise when facing right)
    const prog = 1 - p.swT / SWING_DUR;
    const eased = 1 - (1 - prog) * (1 - prog); // fast start, soft finish
    const a0 = p.swType === 1 ?  Math.PI / 2 : -Math.PI / 2;
    const a1 = p.swType === 1 ? -Math.PI / 2 :  Math.PI / 2;

    // ghost trail behind the wing for a sense of motion
    for (let g = 3; g >= 0; g--) {
      const gp = Math.max(0, eased - g * 0.13);
      const a = a0 + (a1 - a0) * gp;
      const ang = p.dir === 1 ? a : Math.PI - a; // mirror when facing left
      const wx = p.x + Math.cos(ang) * rx * 0.95;
      const wy = y + Math.sin(ang) * ry * 0.95;
      ctx.globalAlpha = g === 0 ? 1 : 0.22 - g * 0.05;
      ctx.beginPath();
      ctx.ellipse(wx, wy, rx * 0.48, ry * 0.26, ang, 0, 7);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else {
    const flap = p.gFlag ? 0 : Math.sin(game.frame * 0.5) * 6;
    ctx.beginPath();
    ctx.ellipse(p.x - p.dir * rx * 0.55, y + 2 + flap * 0.3, rx * 0.34, ry * 0.5, p.dir * -0.5, 0, 7);
    ctx.fill();
  }

  const bdx = game.ball.x - p.x, bdy = game.ball.y - p.y;
  const bl = Math.hypot(bdx, bdy) || 1;
  const ex = p.x + p.dir * rx * 0.35 + (bdx / bl) * 3;
  const ey = y - ry * 0.25 + (bdy / bl) * 3;
  ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(ex, ey, R * 0.27, 0, 7); ctx.fill();
  ctx.fillStyle = "#222";
  ctx.beginPath(); ctx.arc(ex + (bdx / bl) * 2.5, ey + (bdy / bl) * 2.5, R * 0.135, 0, 7); ctx.fill();

  ctx.fillStyle = "#ff9f1c";
  ctx.beginPath();
  ctx.moveTo(p.x + p.dir * rx * 0.85, y - R * 0.08);
  ctx.lineTo(p.x + p.dir * (rx * 0.85 + R * 0.46), y + R * 0.12);
  ctx.lineTo(p.x + p.dir * rx * 0.85, y + R * 0.31);
  ctx.closePath(); ctx.fill();

  ctx.strokeStyle = wing;
  ctx.lineWidth = 3; ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(p.x, y - ry + 2);
  ctx.quadraticCurveTo(p.x + R * 0.15, y - ry - R * 0.31, p.x + R * 0.31, y - ry - R * 0.15);
  ctx.stroke();

  if (p.gFlag) {
    ctx.strokeStyle = "#ff9f1c"; ctx.lineWidth = 3;
    ctx.beginPath();
    const fx = R * 0.31;
    ctx.moveTo(p.x - fx, p.y + R - 2); ctx.lineTo(p.x - fx, p.y + R + 5);
    ctx.moveTo(p.x + fx, p.y + R - 2); ctx.lineTo(p.x + fx, p.y + R + 5);
    ctx.stroke();
  }
}

function drawBall(b) {
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate(b.rot);
  ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(0, 0, B_R, 0, 7); ctx.fill();
  ctx.fillStyle = "#ff6b6b";
  ctx.beginPath(); ctx.arc(0, 0, B_R, -0.4, 0.9); ctx.lineTo(0, 0); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, B_R, Math.PI - 0.4, Math.PI + 0.9); ctx.lineTo(0, 0); ctx.fill();
  ctx.strokeStyle = "#d8d2c4"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, B_R - 0.7, 0, 7); ctx.stroke();
  ctx.restore();
}

function drawHUD() {
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(20,26,51,0.85)";
  ctx.font = "28px Silkscreen, monospace";
  ctx.fillText(game.score[0], W * 0.25, 44);
  ctx.fillText(game.score[1], W * 0.75, 44);
  ctx.font = "10px Silkscreen, monospace";
  ctx.fillText(teamName(0), W * 0.25, 60);
  ctx.fillText(teamName(1), W * 0.75, 60);

  if (game.banner) {
    ctx.fillStyle = "rgba(20,26,51,0.9)";
    ctx.font = "24px Silkscreen, monospace";
    ctx.fillText(game.banner, W / 2, 170);
    if (game.phase === "over") {
      ctx.font = "11px Silkscreen, monospace";
      ctx.fillText(
        game.mode === "guest"
          ? "SPACE TO ASK THE HOST FOR A REMATCH"
          : "PRESS SPACE / TAP HIT FOR A REMATCH",
        W / 2, 196
      );
    }
  }
}

// ---------- main loop ----------
function decideKeys() {
  const n = game.players.length;
  const keys = new Array(n).fill(NO_KEYS);
  const ai = (i) => ({ ...aiKeys(game.players[i], game.ball), isAI: true });
  const withVoice = (k) => ({ ...k, h: k.h || voice.hit });
  switch (game.mode) {
    case "ai":
      keys[0] = withVoice(readKeys(KEYSET_ARROWS));
      keys[1] = ai(1);
      break;
    case "local": // one keyboard AND one shared mic — a shout smashes for whoever touches the ball
      keys[0] = withVoice(readKeys(KEYSET_WASD));
      keys[1] = withVoice(readKeys(KEYSET_ARROWS));
      break;
    case "ai2": // you (front-left) + CPU ally vs CPU x2
      keys[0] = withVoice(readKeys(KEYSET_ARROWS));
      for (let i = 1; i < 4; i++) keys[i] = ai(i);
      break;
    case "coop": // two humans vs CPU x2
      keys[0] = withVoice(readKeys(KEYSET_WASD));
      keys[1] = withVoice(readKeys(KEYSET_ARROWS));
      keys[2] = ai(2);
      keys[3] = ai(3);
      break;
    case "host":
      for (let i = 0; i < n; i++)
        keys[i] = i === game.mySlot ? withVoice(readKeys(KEYSET_ARROWS)) : (remoteKeys[i] || NO_KEYS);
      break;
  }
  return keys;
}

function update() {
  game.frame++;
  updateVoice();

  let frameKeys = null;
  if (game.phase === "play" || game.phase === "point") {
    if (game.mode === "guest") {
      netSendInput();
      // tick swing timers locally so the animation stays smooth between state packets
      game.players.forEach((p) => p.swT > 0 && p.swT--);
    } else if (game.mode) {
      if (game.phase === "point") {
        if (--game.freeze <= 0) {
          game.banner = "";
          resetRound(game.serveTeam);
          game.phase = "play";
        }
      } else {
        frameKeys = decideKeys();
        game.players.forEach((p, i) => stepPlayer(p, frameKeys[i]));
        resolvePlayers();
        game.players.forEach((p, i) => collidePlayerBall(p, frameKeys[i], game.ball));
        stepBall(game.ball);
      }
      if (game.mode === "host") netSendState(false);
    }
  }

  if (game.mode) {
    updateVolumes(frameKeys);
    renderBars();
  }

  draw();
  requestAnimationFrame(update);
}

// ---------- menu wiring ----------
const menuEl = document.getElementById("menu");
const lobbyEl = document.getElementById("lobby");
const roomCodeEl = document.getElementById("roomCode");
const lobbyCountEl = document.getElementById("lobbyCount");
const menuMsgEl = document.getElementById("menuMsg");
let lastRoomCode = "";

function show(el) { el.classList.remove("hidden"); }
function hide(el) { el.classList.add("hidden"); }
function menuMsg(text, isError) {
  menuMsgEl.textContent = text;
  menuMsgEl.classList.toggle("error", !!isError);
}
function showLobby(count, size) {
  lobbyCountEl.textContent = `PLAYERS ${count} / ${size}`;
  roomCodeEl.textContent = lastRoomCode ? lastRoomCode.split("").join(" ") : "— — — —";
  show(lobbyEl); hide(menuEl);
}
function toMenu(reason) {
  stopRecording();
  game.mode = null;
  game.phase = "menu";
  game.banner = "";
  if (ws) { try { ws.close(); } catch {} ws = null; }
  remoteKeys = {};
  remoteVol = {};
  barsEl.classList.add("hidden");
  show(menuEl); hide(lobbyEl);
  if (reason) menuMsg(reason, true);
}

document.querySelectorAll("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => {
    menuMsg("");
    initVoice(); // ask for the mic on the user's click gesture
    initSpeech();
    const mode = b.dataset.mode;
    if (mode === "ai" || mode === "local") startGame(mode, 1);
    else if (mode === "ai2" || mode === "coop") startGame(mode, 2);
    else if (mode === "host2" || mode === "host4") {
      const size = mode === "host4" ? 4 : 2;
      connect(() => ws.send(JSON.stringify({ type: "create", size })));
      // room code arrives in "created"
    }
  })
);

document.getElementById("joinBtn").addEventListener("click", joinRoom);
document.getElementById("joinCode").addEventListener("keydown", (e) => {
  if (e.key === "Enter") joinRoom();
  e.stopPropagation();
});
function joinRoom() {
  const code = document.getElementById("joinCode").value.trim();
  if (code.length !== 4) return menuMsg("Enter the 4-letter room code.", true);
  initVoice(); // ask for the mic on the user's click gesture
  initSpeech();
  lastRoomCode = code.toUpperCase();
  menuMsg("Connecting…");
  connect(() => ws.send(JSON.stringify({ type: "join", code })));
}

document.getElementById("cancelHost").addEventListener("click", () => toMenu());

// attract-mode background
game.teamSize = 2;
resetRound(0);
game.teamSize = 1;
document.fonts.ready.then(() => draw());
update();
