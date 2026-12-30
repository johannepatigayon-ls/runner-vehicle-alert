// Settings and runs. Everything stays in this browser. Nothing is sent anywhere.
const KEY = "vehicle-alert-app", OLD_LOG = "vehicle-alert-log", OLD_METHOD = "vehicle-alert-method";
const MAX_RUNS = 200;
export const FIRST_SETTINGS = { sensitivity: "normal", seconds: 4, volume: 8, method: "short" };

const newId = () => crypto.randomUUID();
const data = load();
bringOldThings();

function load() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* start fresh */ }
  const old = Array.isArray(saved?.accounts) ? saved.accounts : [];
  // Older versions had accounts with a passcode. Now there is one profile, and it keeps every run.
  const main = old.find((a) => a.id === saved.current) || old.at(-1) || {};
  const { name, salt, hash, wrong, waitUntil, ...keep } = main;
  const runs = old.flatMap((a) => a.runs || []).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const profile = { id: newId(), safetyOk: null, checked: null, ...keep, settings: { ...FIRST_SETTINGS, ...keep.settings }, runs };
  return { accounts: [profile], current: profile.id };
}
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); return true; } catch { return false; }
}
export const me = () => data.accounts[0];

export function eraseAll() {
  for (const key of [KEY, OLD_LOG, OLD_METHOD]) localStorage.removeItem(key);
  const { accounts, current } = load();
  Object.assign(data, { accounts, current });
}

// ---- Runs ----
// The log from the first versions becomes one run, so no alert is lost.
function bringOldThings() {
  try {
    const method = localStorage.getItem(OLD_METHOD), old = JSON.parse(localStorage.getItem(OLD_LOG)) || [];
    if (method) Object.assign(me(), { triedStay: true }).settings.method = method;   // picked in version 7
    if (old.length) me().runs.unshift({ id: newId(), start: old[0].time, end: old.at(-1).time, old: true, alerts: old });
  } catch { /* the old log was broken */ }
  if (save()) { localStorage.removeItem(OLD_LOG); localStorage.removeItem(OLD_METHOD); }
}

export function newRun() {
  const time = new Date().toISOString();
  const run = { id: newId(), start: time, end: time, heard: 0, alerts: [] };
  me().runs.push(run);
  me().runs = me().runs.slice(-MAX_RUNS);
  save();
  return run;
}
export const findRun = (id) => me()?.runs.find((r) => r.id === id);
export function deleteRun(id) { me().runs = me().runs.filter((r) => r.id !== id); save(); }

export function csvOf(runs) {
  const two = (n) => String(n).padStart(2, "0");
  const local = (t) => {   // phone time, not UTC
    const d = new Date(t);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  };
  const text = (v) => `"${String(v || "").replaceAll('"', '""')}"`;
  const rows = runs.flatMap((run) => run.alerts.map((a) =>
    [local(a.time), text(a.class), a.score, text(a.mic), a.wrong ? "yes" : "no", local(run.start)].join()));
  return ["time,detected_class,score,microphone,false_alarm,run_start", ...rows].join("\n");
}
