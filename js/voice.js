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

// Speak one prompt. Cancels any utterance still speaking first, so
// prompts never overlap or queue up behind each other. Returns false
// when muted or when speech is unavailable — callers must not treat a
// false return as an error.
export function speak(text) {
  if (!isVoiceOn()) return false;
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return false;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-SG';
    u.rate = 1;
    speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}
export function stopSpeaking() {
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* no speech */ }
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
