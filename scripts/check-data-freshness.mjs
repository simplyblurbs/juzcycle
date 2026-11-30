// Weekly data freshness check (v0.2) — how stale is the shipped dataset?
// Run: node scripts/check-data-freshness.mjs [--max-days N] (default 90).
// For each file under regions/sg/data/, it prints the date of the last
// commit that touched it and exits 1 if any file is older than --max-days.
// The weekly GitHub Actions workflow runs this plus tests/verify.mjs and
// files an issue when the data goes stale — it never auto-pushes new data.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const maxDays = Number((process.argv.find((a) => a.startsWith('--max-days=')) || '--max-days=90').split('=')[1]);
const dir = path.join(root, 'regions/sg/data');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.geojson') || f.endsWith('.json')).sort();
let stale = 0;
const now = Date.now();
for (const f of files) {
  let date = '';
  try {
    date = execSync(`git -C ${root} log -1 --format=%ci -- regions/sg/data/${f}`, { encoding: 'utf8' }).trim();
  } catch { /* untracked file */ }
  if (!date) { console.log(`UNKNOWN  ${f} (no git history)`); continue; }
  const ageDays = Math.floor((now - new Date(date).getTime()) / 86400000);
  const flag = ageDays > maxDays ? 'STALE' : 'ok';
  if (ageDays > maxDays) stale++;
  console.log(`${flag.padEnd(7)} ${f.padEnd(28)} ${date.slice(0, 10)} (${ageDays} days old)`);
}
if (stale) {
  console.log(`\n${stale} data file(s) older than ${maxDays} days — refresh from data.gov.sg / OSM (see scripts/convert-v011.py, scripts/build-osm-graph.mjs).`);
  process.exit(1);
}
console.log(`\nAll data files are under ${maxDays} days old.`);
