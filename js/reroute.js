// Automatic rerouting (v0.3.0) — pure module, no DOM except
// localStorage (guarded, like js/voice.js), so it is unit-testable in
// node and stub-testable in the headless browser harness.
//
// Why this exists: v0.2.1's voice guidance already detects off-route
// (45 m from the route line) and holds prompts with a "rejoin the line"
// banner — so a rider who misses a turn got silence exactly when they
// most needed guidance. This module decides WHEN to warn and WHEN to
// reroute; js/app.js does the rerouting itself (re-run the offline A*
// from the live GPS position to the original destination, same profile).
//
// Rules:
//   * Wrong-turn alert fires the MOMENT the rider leaves the route
//     (AllTrails pattern): vibrate + banner, before any reroute.
//   * A reroute only fires after SUSTAINED off-route (default 4 s of
//     off-route fixes) — a single noisy GPS reading, or a brief blip
//     off the line, must never reroute.
//   * Sustain is robust to single-fix flicker (v0.7.1): ONE on-route
//     fix inside an excursion does not reset the sustain clock —
//     noisy GPS flickers on-route for a fix and the old rule reset
//     the 4 s timer every time, so a real wrong turn could sit
//     off-route forever without a reroute (Juz's ride, 2026-12-03).
//     Only TWO consecutive on-route fixes end the excursion.
//   * Cooldown (default 30 s) between reroutes, so a bad reroute
//     cannot loop: each reroute decision is recorded at decision time,
//     whether or not the A* then finds a route.
//   * No reroute when the rider is already close to the destination
//     (default 100 m) — just let them arrive.
//   * The rider can turn automatic rerouting off (persisted, default
//     ON); when off, the app only warns and never reroutes on its own.
export const REROUTE_OFF_M = 25;          // same 25 m threshold as voice.js OFF_ROUTE_M and the dotted connector (v0.9.5: was 45 — the connector drew at 25 m, so a rider 25–45 m off saw they were off the line but no reroute ever fired)
export const REROUTE_SUSTAIN_MS = 4000;   // continuous off-route before a reroute fires
export const REROUTE_COOLDOWN_MS = 30000; // minimum gap between reroute decisions
export const REROUTE_NEAR_DEST_M = 100;   // don't reroute this close to the destination

const PREF_KEY = 'juzcycle-reroute'; // 'on' | 'off'

// Default ON: automatic rerouting unless the rider turned it off
// before (choice is persisted across rides).
export function isAutoRerouteOn() {
  try { return localStorage.getItem(PREF_KEY) !== 'off'; }
  catch { return true; }
}
export function setAutoRerouteOn(on) {
  try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* private mode */ }
}

export function createRerouteTracker(opts = {}) {
  const sustainMs = opts.sustainMs ?? REROUTE_SUSTAIN_MS;
  const cooldownMs = opts.cooldownMs ?? REROUTE_COOLDOWN_MS;
  const nearDestM = opts.nearDestM ?? REROUTE_NEAR_DEST_M;
  let offSince = null;      // ms timestamp the rider first went off-route
  let onStreak = 0;         // consecutive on-route fixes inside the excursion (v0.7.1: 1 is flicker, 2 ends it)
  let alerted = false;      // wrong-turn alert already fired for this excursion
  let lastRerouteAt = null; // ms timestamp of the last reroute decision
  let reroutes = 0;

  // Call on every GPS fix while riding a planned route.
  //   offRoute: whether this fix is beyond REROUTE_OFF_M of the route line
  //   distToDestM: metres from this fix to the destination (null if unknown)
  //   nowMs: current time in ms (Date.now() in the app; injected in tests)
  // Returns { alert, reroute, reason } — reason is 'near-destination' or
  // 'cooldown' when a reroute was held back, null otherwise.
  function update({ offRoute, distToDestM }, nowMs) {
    if (!offRoute) {
      // One on-route fix is GPS flicker, not a rejoin: the sustain
      // clock keeps running. Only two in a row end the excursion —
      // a rider who really rejoined the line stays on it.
      onStreak++;
      if (onStreak >= 2) { offSince = null; alerted = false; onStreak = 0; }
      return { alert: false, reroute: false, reason: null };
    }
    onStreak = 0;
    if (offSince === null) offSince = nowMs;
    // Wrong-turn alert: once per excursion, on the first off-route fix.
    let alert = false;
    if (!alerted) { alerted = true; alert = true; }
    if (distToDestM != null && distToDestM <= nearDestM) return { alert, reroute: false, reason: 'near-destination' };
    if (nowMs - offSince < sustainMs) return { alert, reroute: false, reason: null };
    if (lastRerouteAt !== null && nowMs - lastRerouteAt < cooldownMs) return { alert, reroute: false, reason: 'cooldown' };
    // Record the decision now, not on success: a failed A* must also
    // wait out the cooldown instead of retrying on every GPS fix.
    lastRerouteAt = nowMs;
    offSince = null;
    reroutes++;
    return { alert, reroute: true, reason: null };
  }
  function reset() { offSince = null; onStreak = 0; alerted = false; lastRerouteAt = null; reroutes = 0; }
  return { update, reset, get rerouteCount() { return reroutes; } };
}
