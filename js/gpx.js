// GPX recording / export — plain string building, no dependency.
export function trackToGpx(track, name = 'Cycling ride') {
  // track: [{lat, lng, time (ISO), ele?}]
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const pts = track.map((p) =>
    `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}">${p.ele != null ? `<ele>${p.ele}</ele>` : ''}<time>${p.time}</time></trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="cycling-app v0.1" xmlns="http://www.topografix.com/GPX/1/1">\n  <trk><name>${esc(name)}</name><trkseg>\n${pts}\n  </trkseg></trk></gpx>\n`;
}
export function routeToGpx(coords, name = 'Planned route') {
  return trackToGpx(coords.map(([lng, lat]) => ({ lat, lng, time: new Date().toISOString() })), name);
}
export function download(filename, text, mime = 'application/gpx+xml') {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
