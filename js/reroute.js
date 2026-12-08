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
//   * A reroute only fires after SUSTAINED off-route (default 4 s) —
//     a single noisy GPS reading, or a brief blip off the line, must
//     never reroute.
//   * The sustain check is TIMER-driven as well as fix-driven
//     (v0.13.8): tick() re-evaluates the last off-route verdict every
//     second, so a stationary/slow rider whose phone stops delivering
//     GPS fixes still gets the reroute. Before this, ">4 s off-route"
//     really meant "another off-route fix arriving >4 s later" —
//     which may never come on iOS when stopped (Juz, 2026-12-08:
//     >25 m and >4 s off-route at Branksome/Broadrick, auto-reroute
//     on, no recalculation).
//   * Sustain is robust to GPS flicker (v0.7.1, hardened v0.13.8):
//     on-route fixes inside an excursion do not reset the sustain
//     clock unless the rider is actually back on the line — two
//     consecutive on-route fixes AND along-track progress of at
//     least REROUTE_REJOIN_PROGRESS_M since the excursion began, or
//     on-route verdicts sustained for the full sustain window (a
//     rider stopped back on the line). Pairs of on-route fixes with
//     no progress (GPS straddling the line, ±20–30 m accuracy) used
//     to reset the clock forever (simulation case C2, 2026-12-08).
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
export const REROUTE_REJOIN_PROGRESS_M = 10; // along-track gain that proves a real rejoin (v0.13.8)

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

// Spoken guidance back to the line (v0.13.8): direction + distance to
// the nearest point on the route, e.g. "You're off route. Head south
// to rejoin, 50 metres". Pure: pos is [lng, lat], near is
// nearestPointOnRoute()'s { point, distM } (or null). Returns null
// when there is nothing sensible to say. The dotted connector shows
// the same nearest point; this is its spoken companion. Note the
// direction is straight-line (as the dotted line is) — it points at
// the line, it is not a routed path along roads.
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export function rejoinGuidanceText(pos, near) {
  if (!pos || !near?.point || !Number.isFinite(near.distM)) return null;
  const kx = 111320 * Math.cos((pos[1] * Math.PI) / 180), ky = 110540;
  const dx = (near.point[0] - pos[0]) * kx, dy = (near.point[1] - pos[1]) * ky;
  const distM = Math.max(10, Math.round(near.distM / 10) * 10);
  if (Math.hypot(dx, dy) < 1) return `You're off route. Rejoin the highlighted line, ${distM} metres away`;
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  const dir = COMPASS[Math.round(bearing / 45) % 8];
  return `You're off route. Head ${dir} to rejoin, ${distM} metres`;
}

export function createRerouteTracker(opts = {}) {
  const sustainMs = opts.sustainMs ?? REROUTE_SUSTAIN_MS;
  const cooldownMs = opts.cooldownMs ?? REROUTE_COOLDOWN_MS;
  const nearDestM = opts.nearDestM ?? REROUTE_NEAR_DEST_M;
  let offSince = null;      // ms timestamp the rider first went off-route (this excursion)
  let onStreak = 0;         // consecutive on-route fixes inside the excursion
  let onSince = null;       // ms timestamp of the first on-route fix in the current on-streak
  let alerted = false;      // wrong-turn alert already fired for this excursion
  let lastRerouteAt = null; // ms timestamp of the last reroute decision
  let reroutes = 0;
  let lastOffRoute = null;  // verdict of the most recent fix (null: no fix yet) — tick() acts on it
  let excursionAlongKm = null; // along-track position when the excursion began (rejoin progress is measured from here)

  function endExcursion() {
    offSince = null; onStreak = 0; onSince = null; alerted = false; excursionAlongKm = null;
  }
  // The reroute decision itself, shared by fix-driven update() and
  // timer-driven tick(). Caller guarantees an excursion is open.
  function decide(distToDestM, nowMs) {
    if (distToDestM != null && distToDestM <= nearDestM) return { reroute: false, reason: 'near-destination' };
    if (nowMs - offSince < sustainMs) return { reroute: false, reason: null };
    if (lastRerouteAt !== null && nowMs - lastRerouteAt < cooldownMs) return { reroute: false, reason: 'cooldown' };
    // Record the decision now, not on success: a failed A* must also
    // wait out the cooldown instead of retrying on every GPS fix/tick.
    lastRerouteAt = nowMs;
    offSince = null;
    onStreak = 0; onSince = null;
    excursionAlongKm = null; // along-track now refers to the (possibly new) route
    reroutes++;
    return { reroute: true, reason: null };
  }

  // Call on every GPS fix while riding a planned route.
  //   offRoute: whether this fix is beyond REROUTE_OFF_M of the route line
  //   distToDestM: metres from this fix to the destination (null if unknown)
  //   alongKm: distance along the route of this fix's projection
  //     (voice guide; optional — without it, two on-route fixes end
  //     the excursion as before v0.13.8)
  //   autoReroute: the rider's toggle (default true). When off, the
  //     excursion/alert still track (warn-only) but NO reroute
  //     decision is recorded — the 30 s cooldown must not start for
  //     a reroute that was never attempted (audit 2026-12-08).
  //   nowMs: current time in ms (Date.now() in the app; injected in tests)
  // Returns { alert, reroute, reason } — reason is 'near-destination',
  // 'cooldown' or 'auto-reroute-off' when a reroute was held back,
  // null otherwise.
  function update({ offRoute, distToDestM, alongKm, autoReroute = true }, nowMs) {
    lastOffRoute = !!offRoute;
    if (!offRoute) {
      if (offSince !== null) {
        onStreak++;
        if (onSince === null) onSince = nowMs;
        // A real rejoin: back on the line AND moving along it again
        // (or simply back on it for the whole sustain window — a
        // rider stopped on the line). On-route flicker with no
        // progress is GPS noise straddling the line: the sustain
        // clock keeps running (v0.13.8).
        const progressing = alongKm == null || excursionAlongKm == null
          || (alongKm - excursionAlongKm) * 1000 >= REROUTE_REJOIN_PROGRESS_M;
        if ((onStreak >= 2 && progressing) || nowMs - onSince >= sustainMs) endExcursion();
      }
      return { alert: false, reroute: false, reason: null };
    }
    onStreak = 0; onSince = null;
    if (offSince === null) { offSince = nowMs; excursionAlongKm = alongKm ?? null; }
    // Wrong-turn alert: once per excursion, on the first off-route fix.
    let alert = false;
    if (!alerted) { alerted = true; alert = true; }
    if (!autoReroute) return { alert, reroute: false, reason: 'auto-reroute-off' };
    return { alert, ...decide(distToDestM, nowMs) };
  }

  // Timer-driven sustain check (v0.13.8): call every second while
  // riding. If the last fix verdict was off-route and the sustain
  // window has elapsed, fire the reroute decision even if no new GPS
  // fix has arrived — iOS watchPosition cadence goes sparse when the
  // rider is stationary/slow, which is exactly when they are stopped
  // wondering where the route went. Never fires on an on-route last
  // verdict (a brief blip followed by silence must not reroute).
  function tick({ distToDestM, autoReroute = true }, nowMs) {
    if (offSince === null || lastOffRoute !== true) return { alert: false, reroute: false, reason: null };
    if (!autoReroute) return { alert: false, reroute: false, reason: 'auto-reroute-off' };
    return { alert: false, ...decide(distToDestM, nowMs) };
  }

  function reset() {
    endExcursion();
    lastRerouteAt = null; reroutes = 0; lastOffRoute = null;
  }
  return { update, tick, reset, get rerouteCount() { return reroutes; } };
}
