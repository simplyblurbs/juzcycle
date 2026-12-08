// Voice turn-by-turn guidance — Piper natural voice first (v0.7.0),
// the phone's built-in speech (speechSynthesis) as fallback.
//
// Piper runs on the phone (WASM + a neural voice model), $0, no
// server, no account. The v8 proof page proved it speaks naturally on
// Juz's iPhone speaker (en_GB-alba-medium, "the lady's voice is also
// more natural"), where speechSynthesis is silent. First load
// downloads ~90 MB (engine + voice); the library caches the voice
// files in the Origin Private File System, so later loads are instant
// and work offline. The engine files come from the CDN and the service
// worker caches them for offline use too. speechSynthesis stays as
// the fallback: other phones, offline first use, or any Piper failure
// — the ride never breaks because voice did.
//
// Loading is lazy and never blocks the app: the app starts it in the
// background once idle after first paint (v0.7.0 — Juz measured a
// noticeable pause before first speech on the v8 test page, which is
// exactly the first-load delay). The Start Ride confirmation and the
// first turn prompt never wait on voice loading: the text banner
// shows at once and voice joins in once ready. The voice toggle
// honestly shows loading vs ready.
//
// v0.7.1: while Piper is still loading, prompts are HELD in the Piper
// queue instead of falling back instantly to the built-in voice —
// v0.7.0 fell back at once, so during the whole first download every
// prompt went to speechSynthesis, silent on Juz's iPhone speaker, and
// was lost. Only a definitive Piper failure falls back immediately. A
// failed load stays failed for the page session — the rider retries
// by reloading on Wi-Fi, as the HUD note says; restarting the load on
// every unlock would make the next prompt hold for a load that already
// failed once.
//
// v0.7.2: the v0.7.1 hold was bounded at 30 s from enqueue — but the
// ~90 MB first download on mobile data takes longer than that, so
// each held confirmation expired into the silent built-in fallback
// and was lost. Each toggle re-enqueued a fresh confirmation with a
// fresh 30 s window; only after enough toggles (and minutes) was
// Piper ready when a toggle happened — the toggle dance Juz reported.
// The hold is now UNBOUNDED while Piper is still loading: a prompt
// waits until Piper is ready or definitively fails, however long the
// download takes. The queue cap (max 5), per-turn supersede and the
// stop/mute generation bump already bound the queue, so nothing
// wedges. A download that makes no progress for a long window is
// surfaced honestly in the toggle/HUD (stalled) instead of silently
// falling back — the stall guard lives at the LOAD level, never at
// the prompt level.
//
// v0.9.5 (foolproof voice): the v0.7.2 code was proven right indoors
// but still failed on Juz's rides, and every failure was SILENT —
// the toggle said "on" while nothing was heard. The audit found the
// failure modes and this release kills each one: (1) voice status is
// a first-class, always-visible state — never a bare "on"; (2) a
// pre-ride Test voice button proves audibility through the real path
// (synthesis + peak + running context + onended); (3) Start Ride
// gates on a voice verdict; (4) on iOS speechSynthesis is NEVER a
// fallback — it is proven silent on Juz's iPhone speaker, so a prompt
// with no working voice is dropped and COUNTED, not spoken into
// silence; (5) a missed-prompt counter on the HUD; (6) a real retry
// (retryPiperLoad) instead of "reload on Wi-Fi"; (7) a slow-download
// detector with a throughput ETA (a trickle never trips the 120 s
// stall guard); (8) screen-lock resilience — a playback interrupted
// mid-way halts the queue and surfaces "tap to resume" instead of
// losing prompts one by one; (9) the "heard" probe is dead —
// speechSynthesis activity proves nothing about audibility, only a
// finished Piper buffer with peak > 0.05 proves voice was heard;
// (10) progress tracks the voice model file with a phase label —
// the engine files never report progress and the 4.8 KB .json must
// not masquerade as 100% of the download (the probe caught exactly
// that: "100%" for a whole 90 s stall before the model started);
// (11) the app version shows on the Plan screen, so a stale service
// worker is diagnosable without digging. Core rule: never claim
// voice works without proof, never route to speechSynthesis on iOS,
// never lose a prompt without counting and showing it.
//
// v0.9.7 (Juz): the Test voice button and the Plan voice-status line
// are REMOVED — the toggle itself is the proof (it speaks an audible
// confirmation through the real path when turned on, and "Voice
// guidance off." when turned off); loading/failed detail lives in
// the Start Ride gate, where it blocks a ride.
//
// v0.9.5 (reroute dead zone, guide half): the voice guide and the
// reroute tracker used a 45 m off-route threshold while the dotted
// off-route connector drew at 25 m — Juz's ride sat in the 25–45 m
// band with the connector visible and no alert, no reroute. The
// threshold is now ONE 25 m value everywhere. The guide also detects
// a sideways departure by along-track stall (a rider crossing the
// route barely advances along it while moving) and speaks "You're
// off route" on the second consecutive off-route fix.
//
// Pure module except for speechSynthesis, AudioContext, localStorage
// and the dynamic Piper import, so it is unit-testable in node and
// stub-testable in the headless browser harness (audio cannot be heard
// headless — the harness stubs speechSynthesis and mocks the Piper
// CDN, and asserts on the utterances issued and the audio produced).
//
// Honest limits (also shown in the ride HUD, never claimed otherwise):
// on iPhone Safari / PWA, speech and GPS can pause when the screen locks
// or the browser goes to the background — voice guidance works best with
// the screen on. There is no background-audio mode.
import { haversineKm } from './router.js';

const PREF_KEY = 'juzcycle-voice'; // 'on' | 'off'

// Default ON: a ride starts with voice guidance unless the user muted it
// before (choice is persisted across rides).
export function isVoiceOn() {
  try { return localStorage.getItem(PREF_KEY) !== 'off'; }
  catch { return true; }
}
export function setVoiceOn(on) {
  try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* private mode */ }
  if (on) cancelOffConfirm(); // turning voice back on cancels a pending off-confirmation
  if (!on) stopSpeaking();
}
// The off-confirmation (v0.9.7): turning voice off speaks "Voice
// guidance off." through the real voice path BEFORE the off state
// mutes it — speak() refuses when voice is off, and the pump drops
// held prompts once voice is off, so the pref flips only when the
// confirmation has played (or definitively cannot). While it is
// pending, speak() refuses new prompts, so no turn prompt can sneak
// in after the rider muted voice; turning voice back on cancels it.
let offConfirmPending = false;
let offConfirmId = 0;
export function isVoiceOffPending() { return offConfirmPending; }
function cancelOffConfirm() {
  if (!offConfirmPending) return;
  offConfirmPending = false;
  offConfirmId++;
  for (let i = piperQueue.length - 1; i >= 0; i--) {
    if (piperQueue[i].key === 'confirm:off') {
      const old = piperQueue.splice(i, 1)[0];
      old.done?.({ ok: false, reason: 'superseded' });
    }
  }
}
// Turn voice off with a spoken confirmation (v0.9.7, Juz): mirrors
// the ON confirmation. Spoken synchronously in the tap's call stack
// (the iOS gesture chain — same rule as the ON confirmation) and
// held like any other prompt if Piper is still loading. Never
// routed to the built-in voice on iOS.
export function turnVoiceOff() {
  if (!isVoiceOn()) return false;
  stopSpeaking(); // silence any in-flight prompt / pending ON confirm first
  offConfirmPending = true;
  const id = ++offConfirmId;
  const finish = () => {
    if (id !== offConfirmId) return; // superseded / turned back on
    offConfirmPending = false;
    try { localStorage.setItem(PREF_KEY, 'off'); } catch { /* private mode */ }
    notifyPiperListeners('off');
  };
  unlockAudioContextSync();
  ensurePiperLoading();
  if (piperReady()) {
    enqueuePiper('Voice guidance off.', 'confirm:off', finish);
    return true;
  }
  if (voiceState.piper === 'loading' || voiceState.piper === 'idle') {
    enqueuePiper('Voice guidance off.', 'confirm:off', finish);
    voiceState.piperHeld++;
    return true;
  }
  // Piper definitively failed / unsupported: no natural voice. On iOS
  // there is nothing that can speak — finish at once (and count
  // nothing as missed: the rider muted voice, nothing was lost).
  // Elsewhere the built-in voice says it (fire-and-forget; flipping
  // the pref does not cancel a speechSynthesis utterance already
  // speaking).
  if (!isIOS()) speakBuiltIn('Voice guidance off.');
  finish();
  return true;
}

// iOS detection (v0.9.5): on iPhone/iPad the built-in speechSynthesis
// NEVER reaches the speaker (proven on Juz's phone: utterances start
// and end normally, earphones work, laptop works — the speaker stays
// silent). So speechSynthesis is never a fallback there: a prompt
// that cannot go through Piper is dropped and counted, not spoken
// into silence. Guarded for node (no navigator in the static suite).
export function isIOS() {
  try {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/i.test(ua)) return true;
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  } catch { return false; }
}

// ---- Piper natural voice (v0.7.0) ----
// 'idle' — never started; 'loading' — engine/voice downloading;
// 'ready' — speaking; 'failed' — load or synthesis failed (fallback
// carries on); 'unsupported' — no module import / no AudioContext.
export const PIPER_VOICE_ID = 'en_GB-alba-medium';
const PIPER_MAX_QUEUE = 5; // a stale backlog must never speak turn prompts minutes late
// Load-level stall guard (v0.7.2): if the Piper download makes NO
// progress for this long, the toggle/HUD say so honestly ("download
// stalled — check connection") instead of silently falling back.
// Prompts still wait — the guard never expires a held prompt; it only
// surfaces the stall. There is NO prompt-level timeout any more: the
// v0.7.1 30 s bound expired on slow mobile downloads and caused the
// toggle dance (each toggle re-enqueued with a fresh window).
const PIPER_STALL_MS = 120000;
let piperStallTimer = null;
let piperLastProgressAt = 0;
let piperSession = null;
let piperLoadPromise = null;
let piperAudioCtx = null;
let piperSource = null;   // the BufferSource playing now (for stop)
let piperGeneration = 0;  // bumped by stopSpeaking: discards in-flight synthesis
let piperBusy = false;    // queue worker running
const piperQueue = [];    // pending {text, group, enqueuedAtPerf, done}
const piperStatusListeners = new Set();
// v0.9.5: per-file download progress (url -> {total, loaded}) for the
// aggregated progress + slow detection; a generation that lets a
// retry discard a stale in-flight load; recent progress samples for
// the throughput/ETA math; last-notified values so the status
// listeners are not spammed by every progress event.
const piperFileProgress = new Map();
let piperLoadGen = 0;
const piperProgressSamples = [];
let piperLastNotifiedPct = null;
let piperLastNotifiedPhase = null;

function piperReady() { return voiceState.piper === 'ready' && !!piperSession; }
export function piperStatus() { return voiceState.piper; }
export function voiceEngine() { return piperReady() ? 'piper' : 'speech'; }
// Voice status (v0.9.5): one verdict for the UI — never a bare "on".
// Precedence: a paused playback outranks everything (the rider must
// tap to resume); then failure, stall, slow, loading; ready is
// "proven" only when a Piper prompt actually finished playing on
// this phone (heard), otherwise "unproven".
export function voiceStatus() {
  const s = {
    on: isVoiceOn(), engine: voiceEngine(), piper: voiceState.piper,
    piperProgress: voiceState.piperProgress, piperPhase: voiceState.piperPhase,
    piperStalled: voiceState.piperStalled, piperSlow: voiceState.piperSlow,
    piperEtaSec: voiceState.piperEtaSec, available: voiceState.available,
    heard: voiceState.heard, lastHeardAt: voiceState.lastHeardAt,
    missedPrompts: voiceState.missedPrompts, playbackStalled: voiceState.playbackStalled,
  };
  s.status = !s.on ? 'off'
    : s.playbackStalled ? 'playback-stalled'
    : s.piper === 'failed' || s.piper === 'unsupported' ? 'failed'
    : s.piperStalled ? 'stalled'
    : s.piperSlow ? 'slow'
    : s.piper === 'loading' ? 'loading'
    : s.piper === 'ready' ? (s.heard ? 'ready-proven' : 'ready-unproven')
    : 'idle';
  return s;
}
export function onVoiceStatusChange(fn) {
  if (typeof fn === 'function') piperStatusListeners.add(fn);
  return () => piperStatusListeners.delete(fn);
}
function notifyPiperListeners(s) {
  for (const fn of piperStatusListeners) { try { fn(s); } catch { /* listener must never break voice */ } }
}
function setPiperState(s) {
  if (voiceState.piper === s) return;
  voiceState.piper = s;
  voiceState.engine = piperReady() ? 'piper' : 'speech';
  // Piper definitively failed and there is no built-in speech API at
  // all: no voice can work — say so (the HUD note), instead of
  // claiming voice works. When the built-in API exists, the 3 s
  // voices check (armVoicesCheck) decides availability instead.
  if (s === 'failed' && typeof speechSynthesis === 'undefined') voiceState.available = false;
  notifyPiperListeners(s);
}

// Start loading Piper in the background (v0.7.0): engine + voice,
// ~90 MB on first use, cached on-device after. Never blocks the app:
// the caller schedules this at idle after first paint. Idempotent —
// one load at a time. Skipped when voice is off (no point downloading
// 90 MB the rider muted). Any failure lands in 'failed' and the
// built-in voice carries on; nothing here ever throws to the caller.
export function preloadPiperVoice() {
  ensurePiperLoading();
  return piperLoadPromise;
}
// A failed load stays failed for the page session (v0.7.1): do NOT
// restart it here — restarting on every unlockVoice would put Piper
// back to 'loading' and make the next speak() hold its prompt for a
// load that already failed once. The rider retries explicitly via
// retryPiperLoad() (HUD note, Start Ride gate).
export function ensurePiperLoading() {
  if (voiceState.piper !== 'idle' || piperLoadPromise) return piperLoadPromise;
  if (!isVoiceOn()) return null;
  piperLoadPromise = loadPiper().catch(() => null);
  return piperLoadPromise;
}
// Explicit retry (v0.9.5): the only way a failed load restarts.
// Held prompts stay held — the pump waits on the NEW load promise.
// A stale in-flight load is discarded by generation: its settle must
// not clobber the retry's state. Returns false when there is nothing
// to retry (already loading fine, already ready, or voice off).
export function retryPiperLoad() {
  const s = voiceState.piper;
  if (s !== 'failed' && s !== 'unsupported' && !(s === 'loading' && (voiceState.piperStalled || voiceState.piperSlow))) return false;
  if (!isVoiceOn()) return false;
  piperLoadGen++;
  piperSession = null;
  piperLoadPromise = null;
  piperFileProgress.clear();
  piperProgressSamples.length = 0;
  voiceState.piperProgress = null;
  voiceState.piperStalled = false;
  voiceState.piperSlow = false;
  voiceState.piperEtaSec = null;
  voiceState.piperPhase = null;
  voiceState.playbackStalled = false;
  clearStallWatchdog();
  setPiperState('idle');
  ensurePiperLoading();
  return true;
}
async function loadPiper() {
  const gen = piperLoadGen;
  setPiperState('loading');
  voiceState.piperProgress = null;
  voiceState.piperStalled = false;
  voiceState.piperSlow = false;
  voiceState.piperEtaSec = null;
  voiceState.piperPhase = 'voice engine';
  piperFileProgress.clear();
  piperProgressSamples.length = 0;
  piperLastNotifiedPct = null;
  piperLastNotifiedPhase = null;
  piperLastProgressAt = performance.now();
  armStallWatchdog();
  try {
    const tts = await import('@jtsage/piper-tts-web');
    // Download progress (v0.7.1, corrected in v0.9.5): the library
    // reports per-file {url, total, loaded} for the VOICE files only —
    // the phonemize engine files (~19 MB) never report through this
    // callback, and the .onnx.json config (4.8 KB) would masquerade
    // as 100% of the download while the 63 MB model has not started
    // (the probe measured exactly that: "100%" for a whole 90 s
    // stall). So only the .onnx model file drives the %; the .json
    // still counts as activity (it resets the stall clock) but never
    // as progress. Before the model starts there is no % — the phase
    // label says what is downloading instead.
    const reader = new tts.CachedFileReader({
      progress: ({ url, total, loaded }) => {
        if (gen !== piperLoadGen) return; // superseded by a retry — this load's progress is not the new load's
        if (typeof url !== 'string' || !(total > 0) || !(loaded >= 0)) return;
        piperLastProgressAt = performance.now();
        if (voiceState.piperStalled) { voiceState.piperStalled = false; notifyPiperListeners('loading'); }
        const isModel = url.includes('.onnx') && !url.endsWith('.json');
        voiceState.piperPhase = isModel ? 'voice model' : 'voice engine';
        if (!isModel) return;
        piperFileProgress.set(url, { total, loaded });
        voiceState.piperProgress = Math.max(0, Math.min(1, loaded / total));
        piperProgressSamples.push({ at: performance.now(), loaded, total });
        if (piperProgressSamples.length > 40) piperProgressSamples.shift();
        const pct = Math.floor(voiceState.piperProgress * 100);
        if (pct !== piperLastNotifiedPct || voiceState.piperPhase !== piperLastNotifiedPhase) {
          piperLastNotifiedPct = pct;
          piperLastNotifiedPhase = voiceState.piperPhase;
          notifyPiperListeners('loading');
        }
      },
    });
    const session = new tts.TtsSession({ voiceId: PIPER_VOICE_ID, fileReader: reader });
    await session.waitReady;
    if (gen !== piperLoadGen) return null; // superseded by a retry — discard, don't touch state
    piperSession = session;
    voiceState.piperProgress = null;
    voiceState.piperStalled = false;
    voiceState.piperSlow = false;
    voiceState.piperEtaSec = null;
    clearStallWatchdog();
    setPiperState('ready');
  } catch {
    if (gen !== piperLoadGen) return null; // superseded by a retry
    // CDN unreachable, tab memory pressure, old browser — fall back
    // silently to the built-in voice. The ride never waits on this.
    piperSession = null;
    voiceState.piperProgress = null;
    voiceState.piperStalled = false;
    voiceState.piperSlow = false;
    voiceState.piperEtaSec = null;
    clearStallWatchdog();
    setPiperState('failed');
  }
  return piperSession;
}

// Load-level stall guard (v0.7.2): while Piper is still loading, a
// watchdog checks every 30 s whether the download has made any
// progress (a progress event, or the load starting). After
// PIPER_STALL_MS with none, the toggle/HUD say the download is
// stalled — honestly, instead of silently falling back. The guard
// never expires a held prompt: progress clears the flag and prompts
// keep waiting. Cleared when the load settles either way, so no timer
// outlives the load (and node test runs: the timer is unref'd where
// the platform supports it).
function armStallWatchdog() {
  clearStallWatchdog();
  const check = () => {
    piperStallTimer = null;
    if (voiceState.piper !== 'loading') return;
    const now = performance.now();
    if (now - piperLastProgressAt > PIPER_STALL_MS && !voiceState.piperStalled) {
      voiceState.piperStalled = true;
      notifyPiperListeners('loading');
    }
    // Slow-download detection (v0.9.5): a trickle (a few KB/s on weak
    // signal) keeps resetting the no-progress clock, so the 120 s
    // stall guard never fires and the rider watches "3%" for the
    // whole ride. Two ways to be slow: (a) progress IS arriving but
    // advanced <1% of the known total over ~45 s — a throughput ETA
    // is computed from the model samples; (b) NO progress event at
    // all for 45+ s — the voice model fetch has not produced a byte
    // yet, so the download is stalled in effect even though the
    // 120 s guard has not fired (no ETA: there is no throughput to
    // measure). Case (b) matters most: the reader reports only the
    // voice files, so during a .onnx stall there may be a single
    // sample (the .json) or none at all — a sample-count guard would
    // never trip. Progress resuming clears it either way.
    let slow = false;
    let etaSec = null;
    const samples = piperProgressSamples;
    if (samples.length >= 2) {
      const latest = samples[samples.length - 1];
      let base = null;
      for (let i = samples.length - 1; i >= 0; i--) {
        if (now - samples[i].at >= 45000) { base = samples[i]; break; }
      }
      if (!base) base = samples[0];
      // The stall is measured against NOW, not the last sample: once
      // progress stops entirely no new samples arrive, so a window
      // measured between samples would freeze and never trip. The
      // throughput (for the ETA) is measured between samples, where
      // it is defined — a full stall has no throughput, so no ETA.
      const windowS = (latest.at - base.at) / 1000;
      const stallS = (now - base.at) / 1000;
      if (latest.total > 0 && stallS >= 45) {
        const deltaFrac = (latest.loaded - base.loaded) / latest.total;
        if (deltaFrac < 0.01) {
          slow = true;
          const bytesPerSec = windowS > 0 ? (latest.loaded - base.loaded) / windowS : 0;
          let hasModel = false;
          for (const u of piperFileProgress.keys()) { if (u.includes('.onnx') && !u.endsWith('.json')) { hasModel = true; break; } }
          etaSec = bytesPerSec > 0 && hasModel ? Math.round((latest.total - latest.loaded) / bytesPerSec / 10) * 10 : null;
        }
      }
    }
    if (!slow && now - piperLastProgressAt >= 45000) { slow = true; etaSec = null; }
    if (slow !== voiceState.piperSlow || etaSec !== voiceState.piperEtaSec) {
      voiceState.piperSlow = slow;
      voiceState.piperEtaSec = etaSec;
      notifyPiperListeners('loading');
    }
    if (voiceState.piper === 'loading') {
      piperStallTimer = setTimeout(check, 30000);
      if (typeof piperStallTimer.unref === 'function') piperStallTimer.unref();
    }
  };
  piperStallTimer = setTimeout(check, 30000);
  if (typeof piperStallTimer.unref === 'function') piperStallTimer.unref();
}
function clearStallWatchdog() {
  if (piperStallTimer != null) { clearTimeout(piperStallTimer); piperStallTimer = null; }
}

// Synchronous audio unlock in a user tap (v0.7.0, from the v8 proof
// page): iOS only allows audio started from the user gesture, so the
// AudioContext is created/resumed and unlocked here, in the tap's call
// stack, before any async work. A silent oscillator blip — a no-op if
// it fails. No empty speechSynthesis utterance: the built-in path has
// its own silent prime, and an empty utterance would pollute the
// utterance log the harness asserts on.
export function unlockAudio() { unlockAudioContextSync(); }
function unlockAudioContextSync() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!piperAudioCtx) piperAudioCtx = new AC();
    if (piperAudioCtx.state !== 'running') piperAudioCtx.resume().catch(() => {});
    const osc = piperAudioCtx.createOscillator();
    const gain = piperAudioCtx.createGain();
    gain.gain.value = 0; // silent
    osc.connect(gain); gain.connect(piperAudioCtx.destination);
    osc.start(); osc.stop(piperAudioCtx.currentTime + 0.1);
  } catch { /* no audio context — built-in speech still works */ }
}
function getPiperAudioCtx() {
  if (!piperAudioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    piperAudioCtx = new AC();
  }
  return piperAudioCtx;
}

// Prompt queue (v0.7.0): Piper synthesis takes ~2-4 s, so prompts queue
// in order and never overlap — one synthesis + playback at a time.
// A newer prompt for the same turn supersedes a pending older one (a
// 50 m prompt replaces a queued 200 m one for that turn); the prompt
// already playing is never cut off. Keys come from createVoiceGuide:
// `turn:<idx>:far|near|now`, `cross:<i>:once`, `arrive:once`.
function promptGroup(key) {
  if (typeof key !== 'string' || !key) return null;
  const parts = key.split(':');
  if (parts.length < 2) return null;
  return parts.slice(0, -1).join(':');
}
function enqueuePiper(text, key, done) {
  const group = promptGroup(key);
  if (group) {
    for (let i = piperQueue.length - 1; i >= 0; i--) {
      if (piperQueue[i].group === group) {
        const old = piperQueue.splice(i, 1)[0];
        old.done?.({ ok: false, reason: 'superseded' });
      }
    }
  }
  piperQueue.push({ text, key, group, enqueuedAtPerf: performance.now(), done: typeof done === 'function' ? done : null });
  while (piperQueue.length > PIPER_MAX_QUEUE) {
    const dropped = piperQueue.shift();
    dropped.done?.({ ok: false, reason: 'dropped' });
  }
  pumpPiperQueue();
}
async function pumpPiperQueue() {
  if (piperBusy) return;
  piperBusy = true;
  try {
    while (piperQueue.length > 0 && isVoiceOn()) {
      if (voiceState.playbackStalled) break; // resumePiperPlayback() restarts the pump after a tap / foreground resume
      const item = piperQueue.shift();
      const gen = piperGeneration;
      if (!piperReady()) {
        // Piper is still loading: HOLD the prompt for the natural
        // voice instead of falling back to the built-in voice —
        // v0.7.0 fell back at once, so during the whole first
        // download every prompt went to speechSynthesis, silent on
        // Juz's iPhone speaker, and was then lost. The hold is
        // UNBOUNDED while loading (v0.7.2: the v0.7.1 30 s bound
        // expired on slow mobile downloads and caused the toggle
        // dance — each toggle re-enqueued with a fresh window). Only
        // a definitive failure falls back; a stop/mute while waiting
        // drops the prompt. The queue cap, per-turn supersede and the
        // generation bump already bound the queue, so nothing wedges.
        const ready = await waitForPiperReady();
        if (gen !== piperGeneration || !isVoiceOn()) { item.done?.({ ok: false, reason: 'stopped' }); continue; }
        if (!ready) {
          const spoke = speakBuiltIn(item.text);
          item.done?.({ ok: false, reason: spoke ? 'fallback' : 'unavailable' });
          continue;
        }
      }
      try {
        const synthStart = performance.now();
        const wav = await piperSession.predict(item.text);
        if (gen !== piperGeneration || !isVoiceOn()) { item.done?.({ ok: false, reason: 'stopped' }); continue; } // muted/stopped mid-synthesis
        const synthMs = Math.round(performance.now() - synthStart);
        const ctx = getPiperAudioCtx();
        const buf = await ctx.decodeAudioData(await wav.arrayBuffer());
        if (gen !== piperGeneration || !isVoiceOn()) { item.done?.({ ok: false, reason: 'stopped' }); continue; }
        const d = buf.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < d.length; i += 10) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
        if (ctx.state !== 'running') { try { await ctx.resume(); } catch { /* suspended: playback stalls, the banner still shows */ } }
        // Was the audio clock actually running when playback started?
        // A suspended context (headless, or no gesture yet) never fires
        // onended — the timeout below is the expected path there, not a
        // failure. Only a context that WAS running and then stops is a
        // real interruption (screen lock / background, M6).
        const wasRunning = ctx.state === 'running';
        const src = ctx.createBufferSource();
        src.buffer = buf; src.connect(ctx.destination);
        piperSource = src;
        const delayMs = Math.round(performance.now() - item.enqueuedAtPerf);
        voiceState.lastPiperDelayMs = delayMs;
        voiceState.lastPiperSynthMs = synthMs;
        voiceState.lastPiperPeak = Math.round(peak * 1000) / 1000;
        if (voiceState.firstPiperDelayMs == null) voiceState.firstPiperDelayMs = delayMs;
        voiceState.piperSyntheses++;
        // Wait for playback to end so prompts never overlap — with a
        // timeout fallback (duration + 2 s) so a stalled audio clock
        // (headless, suspended context) can never wedge the queue.
        let ended = false;
        await new Promise((resolve) => {
          let done = false;
          const finish = (wasEnded) => { if (!done) { done = true; ended = wasEnded; resolve(); } };
          src.onended = () => finish(true);
          src.start();
          setTimeout(() => finish(false), Math.max(1000, buf.duration * 1000 + 2000));
        });
        piperSource = null;
        voiceState.lastPiperEnded = ended;
        if (ended && peak > 0.05) {
          // PROOF (v0.9.5): a real Piper buffer finished playing with
          // audible amplitude. This — and only this — sets heard.
          // speechSynthesis activity is NOT proof (it speaks silently
          // on Juz's iPhone); the old heard probe is dead.
          voiceState.heard = true;
          voiceState.available = true;
          voiceState.lastHeardAt = Date.now();
        }
        if (!ended && wasRunning && ctx.state !== 'running') {
          // The context was running when playback started and is
          // suspended now: the screen locked or the browser went to
          // the background mid-playback (M6) and this prompt is lost.
          // Halt the queue (the next prompts would die the same way),
          // count the loss, and surface it — resumePiperPlayback()
          // restarts the queue after a tap or foreground resume.
          voiceState.playbackStalled = true;
          voiceState.missedPrompts++;
          notifyPiperListeners('playback-stalled');
          item.done?.({ ok: false, peak, ctxRunning: wasRunning, ended, reason: 'playback-stalled' });
          break;
        }
        item.done?.({ ok: ended && peak > 0.05, peak, ctxRunning: wasRunning, ended, reason: ended ? (peak > 0.05 ? undefined : 'silent') : 'playback did not finish' });
      } catch {
        if (gen !== piperGeneration || !isVoiceOn()) { item.done?.({ ok: false, reason: 'stopped' }); continue; } // stopped while this prompt was in flight
        item.done?.({ ok: false, reason: 'synthesis-failed' });
        // Any Piper failure — synthesis, decode, playback — falls back
        // silently to the built-in voice for this prompt, and the engine
        // is marked failed so the next prompt doesn't retry a broken
        // engine mid-ride. The ride itself never breaks on voice.
        piperSession = null;
        setPiperState('failed');
        speakBuiltIn(item.text);
      }
    }
  } finally {
    piperBusy = false;
  }
}

// Restart the queue after a playback stall (v0.9.5): called from the
// ride HUD's "Tap to resume voice" button (a user gesture, so the
// audio unlock runs inside it) and from the foreground-return
// handler. Held prompts are still queued — nothing was lost except
// the one counted as missed.
export function resumePiperPlayback() {
  if (!voiceState.playbackStalled) return false;
  voiceState.playbackStalled = false;
  notifyPiperListeners('ready');
  pumpPiperQueue();
  return true;
}
// Resume the Piper AudioContext when the app returns to the
// foreground (v0.9.5): iOS suspends it on screen lock / backgrounding.
// If a playback stall was recorded and the context runs again, the
// queue restarts. Returns whether the context is running now.
export async function resumePiperAudio() {
  if (!piperAudioCtx) return false;
  try { await piperAudioCtx.resume(); } catch { return false; }
  if (piperAudioCtx.state === 'running' && voiceState.playbackStalled) resumePiperPlayback();
  return piperAudioCtx.state === 'running';
}
// Harness hook (v0.9.5): suspend the Piper AudioContext mid-playback
// so the stall path can be proven end-to-end. Harmless in prod —
// suspending the context is what iOS does on screen lock.
export function suspendPiperAudio() {
  if (!piperAudioCtx) return Promise.resolve(false);
  return piperAudioCtx.suspend().then(() => true, () => false);
}
export function piperAudioState() {
  return piperAudioCtx ? piperAudioCtx.state : 'none';
}

// Wait for Piper to become ready for a prompt enqueued while it was
// still loading — UNBOUNDED (v0.7.2): there is no deadline any more.
// The v0.7.1 30 s bound expired on slow mobile downloads, so each
// held prompt fell back to the silent built-in voice and was lost,
// and each toggle re-enqueued with a fresh window (the toggle dance).
// Returns true when Piper is ready, false only when it has
// definitively failed, is unsupported, or can never load (voice
// muted). Wakes early when the load settles instead of polling on a
// fixed timer: the race on the load promise resolves the moment the
// load finishes, so a held prompt speaks at once when Piper is ready
// — no second tap, no toggle. A stop/mute ends the wait via the
// generation check in the caller (the pump re-checks gen after this
// returns); the loop itself also bails when voice is off.
async function waitForPiperReady() {
  for (;;) {
    if (piperReady()) return true;
    const s = voiceState.piper;
    if (s === 'failed' || s === 'unsupported') return false;
    if (!isVoiceOn()) return false;
    if (s === 'idle') {
      ensurePiperLoading();
      if (!piperLoadPromise) return false;
    }
    const sleep = new Promise((r) => setTimeout(r, 1000));
    if (piperLoadPromise) await Promise.race([piperLoadPromise.then(() => undefined, () => undefined), sleep]);
    else await sleep;
  }
}

// Speak one prompt. Piper first when ready (queued, never overlapping);
// while Piper is still loading the prompt is HELD in the Piper queue
// (v0.7.1, unbounded since v0.7.2) instead of falling back instantly
// — the built-in voice is silent on Juz's iPhone speaker, so an
// instant fallback loses the prompt. Only a definitive Piper failure
// falls back at once. Returns false when muted or when no voice is
// available — callers must not treat a false return as an error.
export function speak(text, key) {
  if (!isVoiceOn() || offConfirmPending) return false;
  if (piperReady()) { enqueuePiper(text, key); return true; }
  const s = voiceState.piper;
  if (s === 'loading' || s === 'idle') {
    ensurePiperLoading();
    enqueuePiper(text, key);
    voiceState.piperHeld++;
    return true;
  }
  return speakBuiltIn(text); // 'failed' | 'unsupported': built-in at once
}
function speakBuiltIn(text) {
  if (!isVoiceOn()) return false;
  // v0.9.5: on iOS the built-in voice never reaches the speaker
  // (proven on Juz's iPhone) — speaking into it is silence. Drop the
  // prompt and count it instead of pretending voice worked. A prompt
  // dropped because no voice path exists at all is counted too.
  if (isIOS()) { voiceState.missedPrompts++; notifyPiperListeners('failed'); return false; }
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') { voiceState.missedPrompts++; return false; }
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-SG';
    u.rate = 1;
    speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}

export function stopSpeaking() {
  // A pending confirmation is silenced too: pausing or finishing a
  // ride must never let "Voice guidance on" speak afterwards.
  cancelPendingConfirm();
  // Piper: stop the prompt playing now and drop the queued ones. The
  // generation bump discards a synthesis already in flight.
  piperGeneration++;
  for (const item of piperQueue) item.done?.({ ok: false, reason: 'stopped' });
  piperQueue.length = 0;
  try { if (piperSource) piperSource.stop(); } catch { /* already ended */ }
  piperSource = null;
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* no speech */ }
}

// Voice availability (v0.6.0) + audible confirmation (v0.6.1, primed
// in v0.6.3): the app used to assume speech worked and fail silently
// on a phone where it did not. unlockVoice() is called from the Start
// Ride tap — a user gesture, the only moment iOS Safari reliably lets
// speech warm up. voiceState is the HUD's source of truth.
// `available` is false when neither voice works: Piper has
// definitively failed AND the built-in speech is missing or never
// produced a voice. While Piper is loading, voice may still join —
// the HUD must not claim it is unavailable yet.
// `heard` means a built-in utterance was actually observed playing.
//
// v0.6.3: speaking is NEVER gated on voices. speechSynthesis.speak()
// uses the default voice when none is set, so there is nothing to wait
// for — on Juz's iPhone in Chrome getVoices() stays empty and
// voiceschanged never fires, and gating on voices meant the
// confirmation waited forever, for the toggle and for Start Ride.
// voiceschanged now only updates the bookkeeping count
// (voiceState.voices). The silent prime (first-utterance swallow)
// stays as a secondary measure, also ungated.
//
// v0.6.4: never cancel() before speak(). Utterances queue in
// speechSynthesis, and cancelling the still-speaking silent prime
// just before the confirmation swallows the confirmation (proven on
// a real engine: the prime errored 'canceled', the confirmation never
// started, and the engine stayed stuck at speaking=true). The
// confirmation now queues behind the prime — and behind any turn
// prompt already speaking — instead of being skipped for it. The
// prime and the confirmation are also both spoken synchronously in
// the tap's call stack: iOS only allows audio initiated from the
// user gesture, and a setTimeout breaks the gesture chain — the
// v0.6.3 timer is why the confirmation never sounded on Safari
// either (Safari loads voices synchronously, so the voices gate
// cannot explain a Safari failure). The engine queues the
// utterances, so the confirmation plays when the prime ends.
//
// v0.7.0: Piper is the first voice. When it is ready the confirmation
// goes through Piper — queued, not synchronous, because synthesis
// takes ~2-4 s; the banner/toast shows the text at once and voice
// joins in once the audio is ready. When Piper is not ready yet the
// built-in path below still speaks the confirmation synchronously in
// the tap, exactly as v0.6.4 did.
//
// v0.7.1: when Piper is merely LOADING (not ready, not failed) the
// confirmation is QUEUED for Piper instead of taking the built-in
// path below — v0.7.0 took the built-in path at once, which is silent
// on Juz's iPhone speaker, so the Start Ride confirmation was lost.
// Only a definitive Piper failure takes the built-in path now.
export const voiceState = {
  available: true, unlocked: false, voices: 0, heard: false,
  engine: 'speech', piper: 'idle',
  // Piper download progress 0..1 while loading (null when unknown or
  // cached), whether the download has made no progress for a long
  // window (v0.7.2 stall guard — surfaced honestly, never expires a
  // held prompt), and how many prompts were held for Piper while it
  // loaded (v0.7.1 — the harness asserts the hold instead of an
  // instant built-in fallback).
  piperProgress: null, piperStalled: false, piperHeld: 0,
  // Piper prompt timings (v0.7.0, measured in the harness): delay from
  // speak() to playback start. firstPiperDelayMs is the cold first
  // synthesis (includes ONNX warmup); lastPiperDelayMs is the most
  // recent (warm) one. lastPiperPeak is the peak amplitude of the last
  // decoded Piper buffer (0 = silent).
  lastPiperDelayMs: null, firstPiperDelayMs: null, lastPiperSynthMs: null,
  lastPiperPeak: null, piperSyntheses: 0,
  // v0.9.5 (foolproof voice): prompts dropped because no voice path
  // could speak them — shown on the HUD, never silently lost; whether
  // a playback was interrupted mid-way (screen lock / background);
  // slow-download state with a throughput ETA; which phase the
  // download is in; when a Piper prompt was last PROVEN heard
  // (onended fired on a real buffer — speechSynthesis activity is NOT
  // proof, it speaks silently on Juz's iPhone); whether the last
  // playback ended normally.
  missedPrompts: 0, playbackStalled: false,
  piperSlow: false, piperEtaSec: null, piperPhase: null,
  lastHeardAt: null, lastPiperEnded: null,
};
export function voiceAvailable() { return voiceState.available; }

// How long to wait for voices after a confirmation was requested
// before admitting voice may be unavailable (v0.6.3).
export const VOICE_CHECK_DELAY_MS = 3000;
// Confirmation requested but never issued at tap time (speak failed)
// — the first GPS fix may retry it once. Normally null: the
// confirmation is issued synchronously in the tap (v0.6.4).
let pendingConfirm = null;
let voicesCheckTimer = null;
let voicesListenerArmed = false;

function cancelPendingConfirm() {
  pendingConfirm = null;
}

function refreshVoiceCount() {
  try {
    voiceState.voices = typeof speechSynthesis.getVoices === 'function' ? speechSynthesis.getVoices().length : 0;
  } catch { voiceState.voices = 0; }
}

// voiceschanged is bookkeeping only (v0.6.3): it updates the voice
// count and clears a "no voices" doubt if voices do arrive — it never
// gates speaking. Registered once per page.
function armVoicesListener() {
  if (voicesListenerArmed) return;
  if (typeof speechSynthesis === 'undefined' || typeof speechSynthesis.addEventListener !== 'function') return;
  voicesListenerArmed = true;
  speechSynthesis.addEventListener('voiceschanged', () => {
    try {
      refreshVoiceCount();
      if (voiceState.voices > 0) voiceState.available = true;
    } catch { /* ignore */ }
  });
}

// If no voices have arrived a reasonable time after a confirmation was
// requested — and the engine was never observed speaking — stop
// claiming voice works. The ride HUD syncs the "voice unavailable"
// note from voiceAvailable() every second.
function armVoicesCheck() {
  if (voicesCheckTimer != null) clearTimeout(voicesCheckTimer);
  voicesCheckTimer = setTimeout(() => {
    voicesCheckTimer = null;
    try {
      if (typeof speechSynthesis === 'undefined') return;
      if (voiceState.heard) return; // engine was observed speaking — voice works
      // Piper in play (loading or ready) means voice may still join —
      // don't declare the built-in voice unavailable while the natural
      // voice is on its way (v0.7.0).
      if (voiceState.piper === 'loading' || voiceState.piper === 'ready') return;
      refreshVoiceCount();
      if (voiceState.voices === 0) voiceState.available = false;
    } catch { /* never break the ride */ }
  }, VOICE_CHECK_DELAY_MS);
}

// The heard probe is DEAD (v0.9.5): it watched speechSynthesis
// speaking/pending and called that "heard" — but speechSynthesis
// speaks silently on Juz's iPhone speaker, so a "heard" verdict from
// it was a false positive. The only proof of audibility now is a
// Piper buffer that finished playing with peak > 0.05 (see the
// pump): that is where voiceState.heard is set.

// A short silent utterance: the sacrificial first speak() after a
// user gesture, which iOS may swallow. Never breaks the ride if it
// fails. Does not mark the engine unlocked — only the confirmation
// proves voice actually works.
function speakSilent() {
  if (!isVoiceOn()) return false;
  // No-op on iOS (v0.9.5): the silent prime exists to warm the
  // built-in engine, which is never used there — speaking into it
  // proves nothing and counts as nothing.
  if (isIOS()) return false;
  try {
    const u = new SpeechSynthesisUtterance('Voice guidance on');
    u.lang = 'en-SG';
    u.volume = 0;
    u.rate = 1;
    speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}

// Speak the pending confirmation now, if there is one. Returns true
// when it was spoken. Utterances queue (v0.6.4), so a turn prompt
// already speaking is no reason to skip — the confirmation just plays
// behind it.
function playPendingConfirm() {
  const text = pendingConfirm;
  pendingConfirm = null;
  if (!text) return false;
  if (!isVoiceOn()) return false;
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return false;
  if (speak(text)) { voiceState.unlocked = true; return true; }
  return false;
}

// Silent prime AND audible confirmation, both synchronously in the
// tap's call stack (v0.6.4). iOS only allows audio initiated from the
// user gesture — a setTimeout breaks the gesture chain and iOS
// silently denies timer-initiated audio. The engine queues the
// utterances, so the confirmation plays when the prime ends (~0.8 s
// after the tap). A newer tap supersedes any confirmation that was
// requested but never issued.
function primeThenConfirm(text) {
  cancelPendingConfirm();
  speakSilent();
  if (speak(text)) { voiceState.unlocked = true; }
  else { pendingConfirm = text; } // tap-time speak never attempted — a later GPS fix may retry once
}

// Second chance for the confirmation (v0.6.3, narrowed in v0.6.4):
// only when the tap-time speak was never attempted. Normally the
// confirmation is issued synchronously in the tap, so there is
// nothing to retry and this returns false. At most one playback: the
// pending text is cleared as soon as it is spoken. Never gated on
// voices: speaking does not wait for getVoices(). Returns true when
// the confirmation was spoken.
export function retryVoiceConfirmation() {
  if (!pendingConfirm) return false;
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return false;
  return playPendingConfirm();
}

export function unlockVoice(confirmText) {
  if (!isVoiceOn()) return false;
  // Synchronous audio unlock in the tap (v0.7.0, from the v8 proof
  // page): the AudioContext is created/resumed here, in the tap's call
  // stack, before any async work — iOS only allows audio started from
  // the user gesture.
  unlockAudioContextSync();
  // The tap is the moment the rider asked for voice — start the Piper
  // download now if it hasn't started (e.g. voice was off at boot).
  ensurePiperLoading();
  if (piperReady()) {
    // Natural voice is ready: the confirmation goes through Piper.
    // Synthesis takes ~2-4 s, so it is queued, not spoken synchronously
    // — the banner/toast shows the text at once, and voice joins in
    // once the audio is ready. The ride never waits on it.
    voiceState.available = true;
    voiceState.unlocked = true;
    if (confirmText) speak(confirmText, 'confirm:once');
    return true;
  }
  if (confirmText && (voiceState.piper === 'loading' || voiceState.piper === 'idle')) {
    // v0.7.1: the Start Ride / toggle confirmation is QUEUED for the
    // natural voice while it is still downloading — v0.7.0 spoke it
    // at once through the built-in voice, which is silent on Juz's
    // iPhone speaker, so the rider heard nothing and the confirmation
    // was lost. The banner shows the text immediately; the voice
    // joins in once Piper is ready (unbounded hold since v0.7.2 —
    // it waits for Piper however long the download takes, and only
    // a definitive failure falls back to built-in).
    // The AudioContext was already unlocked synchronously in this
    // tap, so the later playback — issued from a timer/GPS callback,
    // not the gesture chain — is still allowed.
    voiceState.available = true;
    voiceState.unlocked = true;
    speak(confirmText, 'confirm:once');
    return true;
  }
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
    // No built-in speech and Piper not ready yet: voice may still join
    // when Piper finishes loading — don't declare it unavailable unless
    // Piper has definitively failed.
    if (voiceState.piper === 'failed' || voiceState.piper === 'unsupported') voiceState.available = false;
    return false;
  }
  // Built-in path (v0.6.4, narrowed in v0.9.5): prime + confirmation
  // spoken synchronously in the tap. Speaking is never gated on
  // voices (see the header note): on Juz's iPhone in Chrome
  // getVoices() stays empty and voiceschanged never fires, so the
  // confirmation waited forever before v0.6.3. On iOS this path is
  // never taken: Piper is the only voice that reaches the speaker,
  // and if it has failed there is nothing to prime — saying so is
  // honest, speaking into silence is not.
  if (isIOS() && (voiceState.piper === 'failed' || voiceState.piper === 'unsupported')) {
    voiceState.available = false;
    return false;
  }
  voiceState.available = true;
  refreshVoiceCount();
  armVoicesListener();
  armVoicesCheck();
  if (confirmText) {
    primeThenConfirm(confirmText);
  } else {
    warmUp();
  }
  return true;
}
// A short silent utterance: warms the speech engine so the first real
// prompt is not swallowed, without the rider hearing a test phrase.
// Used only when no audible confirmation was requested.
function warmUp() {
  if (speakSilent()) voiceState.unlocked = true;
}

// Prompt distances (metres before the turn), Google Maps / Waze style:
// an early heads-up, a repeat closer in, and the instruction at the turn.
export const VOICE_FAR_M = 200;
export const VOICE_NEAR_M = 50;
export const VOICE_NOW_M = 12;
const ARRIVE_M = 25;      // "You have arrived" within this far of the end
export const OFF_ROUTE_M = 25;   // further than this from the route line: off-route (v0.9.5: was 45 — the dotted connector already drew at 25 m, so a rider 25–45 m off saw the connector but no alert and no reroute)
// Directions-aware stall window (v0.9.5): a rider crossing the route
// sideways, or riding a parallel street, barely advances along it
// while still moving. 30 m of movement with <5 m along-track gain
// means the rider is not following the route even if they sit within
// OFF_ROUTE_M of the line. A stopped rider (at lights, on the route)
// moves <5 m per fix, so the window never fills and it never fires.
const STALL_MOVE_M = 30;
const STALL_ALONG_M = 5;
const STALL_STEP_M = 5;  // a fix counts as movement only above the GPS noise floor
const CROSSING_M = 150;   // bridge/underpass heads-up within this far ahead

// Short spoken form of a turn step: "Turn left onto X — 3.2 km in" ->
// "Turn left onto X".
function shortText(step) { return String(step.text || '').split(' — ')[0].trim(); }
function lowerFirst(s) { return s ? s[0].toLowerCase() + s.slice(1) : s; }

// Project a GPS fix onto the route polyline: distance along the route
// (km) and distance off the line (m). Equirectangular metres are plenty
// accurate over Singapore-scale distances.
function projectOntoRoute(pos, coords, cumKm) {
  const lat0 = pos[1];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  const px = pos[0] * kx, py = pos[1] * ky;
  let best = { alongKm: 0, offM: Infinity, seg: 0 };
  for (let i = 0; i < coords.length - 1; i++) {
    const ax = coords[i][0] * kx, ay = coords[i][1] * ky;
    const bx = coords[i + 1][0] * kx, by = coords[i + 1][1] * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    const offM = Math.hypot(px - qx, py - qy);
    if (offM < best.offM) {
      const segKm = haversineKm(coords[i], coords[i + 1]);
      best = { alongKm: cumKm[i] + t * segKm, offM, seg: i };
    }
  }
  return best;
}

// Create a voice guide for one planned route.
//   coords: route polyline [[lng, lat], ...]
//   turns: turnByTurn() steps ({km, text, coord, index}) — the first
//     ("Start") and last ("Arrive") steps are handled separately.
//   crossings: [{coord: [lng, lat], kind: 'bridge'|'underpass'}] near the route.
//   opts.suppressOffRouteWarning: the app speaks its own off-route
//     guidance (direction + distance back to the line, v0.13.8) on
//     the reroute tracker's first-fix alert, so the guide's plain
//     "You're off route" would double up — suppress it there. The
//     guide still reports offRoute in every status.
// update(pos) is called on every GPS fix; it returns a status object the
// ride HUD uses for its visual next-turn banner. alongKm (projection
// distance along the route) rides along for the reroute tracker's
// rejoin-progress check (v0.13.8).
export function createVoiceGuide(coords, turns, crossings = [], opts = {}) {
  const cumKm = [0];
  for (let i = 1; i < coords.length; i++) cumKm.push(cumKm[i - 1] + haversineKm(coords[i - 1], coords[i]));
  const totalKm = cumKm[cumKm.length - 1];
  // Real turns only: drop the "Start" step and the "Arrive" step.
  const guideTurns = (turns || []).filter((t) => t && typeof t.km === 'number' && t.km > 0.01 && t.km < totalKm - 0.01);
  const spoken = guideTurns.map(() => ({ far: false, near: false, now: false }));
  const cross = (crossings || []).map((c) => {
    const p = projectOntoRoute(c.coord, coords, cumKm);
    return { kind: c.kind, alongKm: p.alongKm, spoken: false };
  });
  let idx = 0;            // next turn to prompt for
  let arrived = false;
  // Direction-aware off-route state (v0.9.5): a parallel street keeps
  // the rider within OFF_ROUTE_M of the line, so distance alone says
  // "on route" while the rider is not progressing along it. Track
  // movement since the along-track anchor was set; when the rider
  // has moved 30 m with <5 m along-track gain, they are off-route.
  let lastPos = null;
  let stallMovedM = 0;      // metres travelled since the anchor
  let stallAlongKm = null;  // along-track anchor (km)
  let dirOffRoute = false;  // the stall verdict, until progress resumes
  let offStreak = 0;        // consecutive off-route fixes (warning needs 2 — one blip is GPS noise)
  let warnedOffRoute = false;

  function update(pos) {
    if (!pos || coords.length < 2) return { next: null, arrived, offRoute: false, alongKm: null };
    const proj = projectOntoRoute(pos, coords, cumKm);
    // --- direction-aware verdict (runs before the distance check) ---
    if (lastPos) {
      const stepM = haversineKm(lastPos, pos) * 1000;
      if (stepM > 25) { stallMovedM = 0; stallAlongKm = proj.alongKm; } // GPS jump — re-anchor, don't count it
      else {
        if (stallAlongKm == null) stallAlongKm = proj.alongKm;
        if (stepM > STALL_STEP_M) stallMovedM += stepM;
        const alongDeltaM = (proj.alongKm - stallAlongKm) * 1000;
        if (alongDeltaM >= STALL_ALONG_M) { stallMovedM = 0; stallAlongKm = proj.alongKm; dirOffRoute = false; }
        else if (stallMovedM >= STALL_MOVE_M && alongDeltaM < STALL_ALONG_M) dirOffRoute = true;
      }
    } else {
      stallAlongKm = proj.alongKm;
    }
    lastPos = pos;
    const offRoute = proj.offM > OFF_ROUTE_M || dirOffRoute;
    if (offRoute) {
      offStreak++;
      if (offStreak >= 2 && !warnedOffRoute) {
        warnedOffRoute = true;
        // Spoken off-route warning (v0.9.5): going off-route used to
        // be silent on Juz's phone — no voice prompt, no iPhone
        // vibration. Through the real voice path, so it holds while
        // Piper loads and is dropped + counted (never silent
        // built-in) on iOS when Piper failed. Suppressed when the
        // app speaks richer rejoin guidance itself (v0.13.8).
        if (!opts.suppressOffRouteWarning) speak("You're off route", 'offroute:once');
      }
      return { next: nextInfo(proj.alongKm), arrived, offRoute: true, alongKm: proj.alongKm };
    }
    offStreak = 0;
    warnedOffRoute = false;
    const alongKm = proj.alongKm;
    // Arrival: within ARRIVE_M of the end of the route.
    if (!arrived && (totalKm - alongKm) * 1000 <= ARRIVE_M) {
      arrived = true;
      speak('You have arrived', 'arrive:once');
      return { next: null, arrived: true, offRoute: false, alongKm };
    }
    // Advance past turns the rider has already passed (e.g. after a GPS
    // gap) without speaking stale prompts for them.
    while (idx < guideTurns.length && (guideTurns[idx].km - alongKm) * 1000 < -20) idx++;
    // Bridge / underpass heads-ups, once each, as the rider approaches.
    for (let ci = 0; ci < cross.length; ci++) {
      const c = cross[ci];
      if (!c.spoken) {
        const aheadM = (c.alongKm - alongKm) * 1000;
        if (aheadM >= 0 && aheadM <= CROSSING_M) {
          c.spoken = true;
          speak(c.kind === 'underpass' ? 'Underpass ahead' : 'Bridge ahead', `cross:${ci}:once`);
        }
      }
    }
    if (idx < guideTurns.length) {
      const step = guideTurns[idx];
      const remM = (step.km - alongKm) * 1000;
      const s = spoken[idx];
      const short = shortText(step);
      if (remM <= VOICE_NOW_M && !s.now) { s.now = true; speak(`${short} now`, `turn:${idx}:now`); }
      else if (remM <= VOICE_NEAR_M && !s.near) { s.near = true; speak(`In 50 metres, ${lowerFirst(short)}`, `turn:${idx}:near`); }
      else if (remM <= VOICE_FAR_M && !s.far) { s.far = true; speak(`In 200 metres, ${lowerFirst(short)}`, `turn:${idx}:far`); }
    }
    return { next: nextInfo(alongKm), arrived, offRoute: false, alongKm };
  }
  function nextInfo(alongKm) {
    if (idx >= guideTurns.length) return null;
    const step = guideTurns[idx];
    return { text: shortText(step), distM: Math.max(0, Math.round((step.km - alongKm) * 1000)) };
  }
  function stop() { stopSpeaking(); }
  // Exposed for the headless harness (distances / prompt state) and the HUD.
  return { update, stop, turns: guideTurns, get nextIndex() { return idx; }, get arrived() { return arrived; }, get totalKm() { return totalKm; } };
}
