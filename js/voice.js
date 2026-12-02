// Voice turn-by-turn guidance — Web Speech API (speechSynthesis), the
// phone's built-in speech. No downloads, no network, works offline once
// the app is installed. Pure module: no DOM access except speechSynthesis
// and localStorage, so it is unit-testable in node and stub-testable in
// the headless browser harness (audio cannot be heard headless — the
// harness stubs speechSynthesis and asserts on the utterances issued).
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

// Speak one prompt. Utterances queue naturally in speechSynthesis —
// NEVER cancel() before speak(): v0.6.4 proved on a real engine that
// the silent prime is still speaking when the confirmation is issued,
// so the old conditional cancel() ate the confirmation and left the
// engine stuck reporting speaking=true with no utterance at all.
// Cancel lives only in stopSpeaking(), where silencing is the intent
// and no utterance follows it.
// Returns false when muted or when speech is unavailable — callers must
// not treat a false return as an error.
export function speak(text) {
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
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* no speech */ }
}

// Voice availability (v0.6.0) + audible confirmation (v0.6.1, primed
// in v0.6.3): the app used to assume speech worked and fail silently
// on a phone where it did not. unlockVoice() is called from the Start
// Ride tap — a user gesture, the only moment iOS Safari reliably lets
// speech warm up. voiceState is the HUD's source of truth.
// `available` is false when the speech API itself is missing, or when
// no voices have arrived a reasonable time after a confirmation was
// requested (v0.6.3) — it is never left claiming voice works when
// nothing has ever been heard. `heard` means an utterance was actually
// observed playing.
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
export const voiceState = { available: true, unlocked: false, voices: 0, heard: false };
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
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
    voiceState.available = false;
    return false;
  }
  // v0.6.3: speaking is never gated on voices (see the header note).
  // The confirmation is spoken synchronously in the tap — prime
  // first, then the audible text at once (v0.6.4: no timer, so the
  // iOS gesture chain stays intact) — whether or not getVoices() has
  // returned anything yet. A new request re-proves voice from scratch
  // and restarts the voices-arrival window.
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
const OFF_ROUTE_M = 80;   // further than this from the route line: hold prompts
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
      speak('You have arrived');
      return { next: null, arrived: true, offRoute: false };
    }
    // Advance past turns the rider has already passed (e.g. after a GPS
    // gap) without speaking stale prompts for them.
    while (idx < guideTurns.length && (guideTurns[idx].km - alongKm) * 1000 < -20) idx++;
    // Bridge / underpass heads-ups, once each, as the rider approaches.
    for (const c of cross) {
      if (!c.spoken) {
        const aheadM = (c.alongKm - alongKm) * 1000;
        if (aheadM >= 0 && aheadM <= CROSSING_M) {
          c.spoken = true;
          speak(c.kind === 'underpass' ? 'Underpass ahead' : 'Bridge ahead');
        }
      }
    }
    if (idx < guideTurns.length) {
      const step = guideTurns[idx];
      const remM = (step.km - alongKm) * 1000;
      const s = spoken[idx];
      const short = shortText(step);
      if (remM <= VOICE_NOW_M && !s.now) { s.now = true; speak(`${short} now`); }
      else if (remM <= VOICE_NEAR_M && !s.near) { s.near = true; speak(`In 50 metres, ${lowerFirst(short)}`); }
      else if (remM <= VOICE_FAR_M && !s.far) { s.far = true; speak(`In 200 metres, ${lowerFirst(short)}`); }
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
