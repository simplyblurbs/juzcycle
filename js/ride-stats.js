// Ride distance + instantaneous speed (v0.7.1) — pure module, no DOM,
// so it is unit-testable in node and stub-testable in the headless
// browser harness.
//
// Why this exists: v0.7.0's ride watch added EVERY raw GPS fix delta
// to the distance, and tickRide showed distance/elapsed in BOTH the
// Speed and Average fields. Standstill GPS jitter (Juz's ride:
// 0.04 km while stationary) therefore read as 3.9 km/h in both.
// Two separate fixes:
//   * Distance counts only real movement. The distance anchor only
//     moves once the rider is beyond the GPS noise floor from it, so
//     jitter around a standstill never accumulates. An absurd one-fix
//     jump (a GPS glitch or a re-acquired fix after a tunnel) re-anchors
//     without counting — the next fix measures from the new spot.
//     Slow riding is NOT lost: a 3 m/fix rider re-anchors every other
//     fix, once the cumulative displacement passes the floor.
//   * Speed is INSTANTANEOUS, not distance/elapsed. It prefers the
//     GPS Doppler speed (p.coords.speed, m/s) when the fix carries one,
//     smoothed over the last few fixes; otherwise it falls back to the
//     displacement over the time since the anchor last moved. It is
//     floored to 0 below ~1 km/h, and goes to 0 when fixes stop or the
//     samples age out — a stale speed never sticks on screen.
// Average stays distance/elapsed (tickRide, and rides.js for the
// summary) — now correct, because the distance itself is filtered.
import { haversineKm } from './router.js';

// GPS jitter below this (per anchor) is not movement. Phone GPS
// accuracy is typically 5-10 m; a rider at 10 km/h moves ~2.8 m per
// 1 s fix, so the anchor design (cumulative displacement) matters
// more than the number: slow movement still counts, jitter doesn't.
export const RIDE_NOISE_FLOOR_M = 5;
// One-fix displacement above this cannot be cycling (500 m in ~1 s):
// a glitch or a teleported fix. Re-anchor, don't count.
export const RIDE_MAX_JUMP_M = 500;
// Below this the rider is stationary.
export const RIDE_SPEED_FLOOR_KMH = 1;
// Smoothing window for instantaneous speed (recent fixes).
export const RIDE_SPEED_SAMPLES = 5;
// Speed samples older than this are stale (the rider stopped).
export const RIDE_SAMPLE_MAX_AGE_MS = 5000;
// No fix at all for this long: the speed is 0, not the last value.
export const RIDE_STALE_FIX_MS = 3000;

export function createRideStats() {
  let anchor = null;       // [lng, lat] — last position accepted for distance
  let anchorAt = null;     // ms timestamp the anchor was set
  let distKm = 0;
  let samples = [];        // {v: m/s, t: ms} — recent speed samples
  let lastFixAt = null;    // ms timestamp of the last fix of any kind
  let acceptedMoves = 0;
  let ignoredJitterM = 0;  // metres of sub-floor movement ignored (diagnostic)
  let ignoredJumps = 0;    // count of absurd jumps re-anchored (diagnostic)

  function prune(nowMs) {
    while (samples.length && nowMs - samples[0].t > RIDE_SAMPLE_MAX_AGE_MS) samples.shift();
  }

  // Record one GPS fix. Returns { countedM, kind } — kind is 'first'
  // (anchor set), 'move' (counted), 'jitter' (below the noise floor)
  // or 'jump' (absurd displacement, re-anchored without counting).
  // speedMs: p.coords.speed in m/s (may be null — not all browsers
  // report it); accuracyM: p.coords.accuracy (kept for future use:
  // a fix far less accurate than the floor is still measured from the
  // anchor, so poor accuracy alone never invents distance).
  function noteFix(pos, { speedMs = null, accuracyM = null, nowMs = Date.now() } = {}) {
    void accuracyM;
    lastFixAt = nowMs;
    // Doppler speed is meaningful even when the displacement is tiny
    // (slow riding, stationary): record it on every fix.
    if (typeof speedMs === 'number' && Number.isFinite(speedMs) && speedMs >= 0) {
      samples.push({ v: speedMs, t: nowMs });
      prune(nowMs);
    }
    if (!anchor) {
      anchor = pos; anchorAt = nowMs;
      return { countedM: 0, kind: 'first' };
    }
    const movedM = haversineKm(anchor, pos) * 1000;
    if (movedM > RIDE_MAX_JUMP_M) {
      anchor = pos; anchorAt = nowMs; ignoredJumps++;
      return { countedM: 0, kind: 'jump' };
    }
    if (movedM < RIDE_NOISE_FLOOR_M) {
      ignoredJitterM += movedM;
      return { countedM: 0, kind: 'jitter' };
    }
    distKm += movedM / 1000;
    acceptedMoves++;
    // No Doppler speed: fall back to displacement over the time since
    // the anchor was set — the anchor only moves once the rider has
    // really moved, so this is the true pace, not fix-to-fix noise.
    if (typeof speedMs !== 'number' || !Number.isFinite(speedMs) || speedMs < 0) {
      const dtS = anchorAt != null && nowMs > anchorAt ? (nowMs - anchorAt) / 1000 : 0;
      if (dtS > 0) {
        samples.push({ v: movedM / dtS, t: nowMs });
        prune(nowMs);
      }
    }
    anchor = pos; anchorAt = nowMs;
    return { countedM: movedM, kind: 'move' };
  }

  // Instantaneous speed in km/h at nowMs (default: now). 0 when there
  // are no fresh samples or no fix recently — a stale speed never
  // sticks on screen after the rider stops or GPS stalls.
  function speedKmh(nowMs = Date.now()) {
    if (lastFixAt == null || nowMs - lastFixAt > RIDE_STALE_FIX_MS) return 0;
    prune(nowMs);
    if (!samples.length) return 0;
    const avg = samples.reduce((a, s) => a + s.v, 0) / samples.length;
    const kmh = avg * 3.6;
    return kmh < RIDE_SPEED_FLOOR_KMH ? 0 : kmh;
  }

  return {
    noteFix,
    speedKmh,
    get distKm() { return distKm; },
    get acceptedMoves() { return acceptedMoves; },
    get ignoredJitterM() { return ignoredJitterM; },
    get ignoredJumps() { return ignoredJumps; },
  };
}
