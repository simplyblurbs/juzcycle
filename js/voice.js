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
  if (!on) stopSpeaking();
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
const piperQueue = [];    // pending {text, group, enqueuedAtPerf}
const piperStatusListeners = new Set();

function piperReady() { return voiceState.piper === 'ready' && !!piperSession; }
export function piperStatus() { return voiceState.piper; }
export function voiceEngine() { return piperReady() ? 'piper' : 'speech'; }
export function voiceStatus() {
  return { on: isVoiceOn(), engine: voiceEngine(), piper: voiceState.piper, piperProgress: voiceState.piperProgress, piperStalled: voiceState.piperStalled, available: voiceState.available };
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
// load that already failed once. The rider retries by reloading the
// page on Wi-Fi, as the HUD note says; a fresh page starts a fresh load.
export function ensurePiperLoading() {
  if (voiceState.piper !== 'idle' || piperLoadPromise) return piperLoadPromise;
  if (!isVoiceOn()) return null;
  piperLoadPromise = loadPiper().catch(() => null);
  return piperLoadPromise;
}
async function loadPiper() {
  setPiperState('loading');
  voiceState.piperProgress = null;
  voiceState.piperStalled = false;
  piperLastProgressAt = performance.now();
  armStallWatchdog();
  try {
    const tts = await import('@jtsage/piper-tts-web');
    // Download progress (v0.7.1): the library reports per-file
    // {url, total, loaded} for the voice files. The .onnx model
    // (~63 MB) dominates the first download, so its fraction is the
    // honest "voice loading…" number for the toggle; the small .json
    // and the phonemize data are not tracked. Cached files report no
    // progress — the state just flips to ready.
    const reader = new tts.CachedFileReader({
      progress: ({ url, total, loaded }) => {
        if (typeof url !== 'string' || !url.includes('.onnx') || url.endsWith('.json') || !(total > 0)) return;
        piperLastProgressAt = performance.now();
        if (voiceState.piperStalled) { voiceState.piperStalled = false; notifyPiperListeners('loading'); }
        const frac = Math.max(0, Math.min(1, loaded / total));
        const pct = Math.floor(frac * 100);
        if (voiceState.piperProgress == null || Math.floor(voiceState.piperProgress * 100) !== pct) {
          voiceState.piperProgress = frac;
          notifyPiperListeners('loading');
        }
      },
    });
    const session = new tts.TtsSession({ voiceId: PIPER_VOICE_ID, fileReader: reader });
    await session.waitReady;
    piperSession = session;
    voiceState.piperProgress = null;
    voiceState.piperStalled = false;
    clearStallWatchdog();
    setPiperState('ready');
  } catch {
    // CDN unreachable, tab memory pressure, old browser — fall back
    // silently to the built-in voice. The ride never waits on this.
    piperSession = null;
    voiceState.piperProgress = null;
    voiceState.piperStalled = false;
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
    if (performance.now() - piperLastProgressAt > PIPER_STALL_MS && !voiceState.piperStalled) {
      voiceState.piperStalled = true;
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
function enqueuePiper(text, key) {
  const group = promptGroup(key);
  if (group) {
    for (let i = piperQueue.length - 1; i >= 0; i--) {
      if (piperQueue[i].group === group) piperQueue.splice(i, 1);
    }
  }
  piperQueue.push({ text, group, enqueuedAtPerf: performance.now() });
  while (piperQueue.length > PIPER_MAX_QUEUE) piperQueue.shift();
  pumpPiperQueue();
}
async function pumpPiperQueue() {
  if (piperBusy) return;
  piperBusy = true;
  try {
    while (piperQueue.length > 0 && isVoiceOn()) {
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
        if (gen !== piperGeneration || !isVoiceOn()) continue;
        if (!ready) { speakBuiltIn(item.text); continue; }
      }
      try {
        const synthStart = performance.now();
        const wav = await piperSession.predict(item.text);
        if (gen !== piperGeneration || !isVoiceOn()) continue; // muted/stopped mid-synthesis
        const synthMs = Math.round(performance.now() - synthStart);
        const ctx = getPiperAudioCtx();
        const buf = await ctx.decodeAudioData(await wav.arrayBuffer());
        if (gen !== piperGeneration || !isVoiceOn()) continue;
        const d = buf.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < d.length; i += 10) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
        if (ctx.state !== 'running') { try { await ctx.resume(); } catch { /* suspended: playback stalls, the banner still shows */ } }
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
        await new Promise((resolve) => {
          let done = false;
          const finish = () => { if (!done) { done = true; resolve(); } };
          src.onended = finish;
          src.start();
          setTimeout(finish, Math.max(1000, buf.duration * 1000 + 2000));
        });
        piperSource = null;
      } catch {
        if (gen !== piperGeneration || !isVoiceOn()) continue; // stopped while this prompt was in flight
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
  if (!isVoiceOn()) return false;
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
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return false;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-SG';
    u.rate = 1;
    speechSynthesis.speak(u);
    armHeardProbe();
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
let heardProbeTimer = null;
let heardProbesDone = 0;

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

// Watch for an utterance actually playing (v0.6.3): the only evidence
// that voice really works on a phone. Armed after every successful
// speak(); one chain at a time, two looks at most. Observing speech
// also restores availability if it was doubted.
function armHeardProbe() {
  if (voiceState.heard || heardProbeTimer != null) return;
  heardProbesDone = 0;
  const probe = () => {
    heardProbeTimer = null;
    try {
      if (typeof speechSynthesis !== 'undefined' && (speechSynthesis.speaking || speechSynthesis.pending)) {
        voiceState.heard = true;
        voiceState.available = true;
        return;
      }
    } catch { /* ignore */ }
    // One more look a little later: a just-started utterance may not
    // have registered as speaking yet.
    if (++heardProbesDone < 2) heardProbeTimer = setTimeout(probe, 900);
  };
  heardProbeTimer = setTimeout(probe, 600);
}

// A short silent utterance: the sacrificial first speak() after a
// user gesture, which iOS may swallow. Never breaks the ride if it
// fails. Does not mark the engine unlocked — only the confirmation
// proves voice actually works.
function speakSilent() {
  if (!isVoiceOn()) return false;
  try {
    const u = new SpeechSynthesisUtterance('Voice guidance on');
    u.lang = 'en-SG';
    u.volume = 0;
    u.rate = 1;
    speechSynthesis.speak(u);
    armHeardProbe();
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
  // Built-in path (v0.6.4, unchanged): prime + confirmation spoken
  // synchronously in the tap. Speaking is never gated on voices (see
  // the header note): on Juz's iPhone in Chrome getVoices() stays empty
  // and voiceschanged never fires, so the confirmation waited forever
  // before v0.6.3. A new request re-proves voice from scratch and
  // restarts the voices-arrival window.
  voiceState.available = true;
  voiceState.heard = false;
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
const OFF_ROUTE_M = 45;   // further than this from the route line: hold prompts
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
// update(pos) is called on every GPS fix; it returns a status object the
// ride HUD uses for its visual next-turn banner.
export function createVoiceGuide(coords, turns, crossings = []) {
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

  function update(pos) {
    if (!pos || coords.length < 2) return { next: null, arrived, offRoute: false };
    const proj = projectOntoRoute(pos, coords, cumKm);
    if (proj.offM > OFF_ROUTE_M) return { next: nextInfo(proj.alongKm), arrived, offRoute: true };
    const alongKm = proj.alongKm;
    // Arrival: within ARRIVE_M of the end of the route.
    if (!arrived && (totalKm - alongKm) * 1000 <= ARRIVE_M) {
      arrived = true;
      speak('You have arrived', 'arrive:once');
      return { next: null, arrived: true, offRoute: false };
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
    return { next: nextInfo(alongKm), arrived, offRoute: false };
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
