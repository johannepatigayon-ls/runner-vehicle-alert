// Accounts, settings and runs. Everything stays in this browser. Nothing is sent anywhere.
const KEY = "vehicle-alert-app", OLD_LOG = "vehicle-alert-log", OLD_METHOD = "vehicle-alert-method";
const ROUNDS = 310000, MAX_RUNS = 200;
export const FIRST_SETTINGS = { sensitivity: "normal", seconds: 4, volume: 8, method: "short" };

const data = load();
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved?.accounts)) return saved;
  } catch { /* start fresh */ }
  return { accounts: [], current: null };
}
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); return true; } catch { return false; }
}

export const accounts = () => data.accounts.filter((a) => a.hash);
export const me = () => data.accounts.find((a) => a.id === data.current) || null;
const newId = () => crypto.randomUUID();
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---- Accounts ----
// The passcode itself is never saved, only a scrambled form (PBKDF2) that cannot be read back.
async function scramble(passcode, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", iterations: ROUNDS, salt: Uint8Array.from(salt) }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function checkNew(name, passcode) {
  if (!name.trim()) return "Type a name or nickname.";
  if (accounts().some((a) => a !== me() && sameName(a.name, name))) return "This name is already used on this phone. Log in, or pick another name.";
  if (!/^\d{4,8}$/.test(passcode)) return "Use 4 to 8 numbers for the passcode.";
  return "";
}

function add(fields) {
  const account = { id: newId(), settings: { ...FIRST_SETTINGS }, runs: [], safetyOk: null, checked: null, ...fields };
  const method = localStorage.getItem(OLD_METHOD);
  if (method) Object.assign(account, { triedStay: true }).settings.method = method;   // picked in version 7
  data.accounts.push(account);
  data.current = account.id;
  bringOldLog(account);
  save();
}

export async function signUp(name, passcode) {
  const salt = [...crypto.getRandomValues(new Uint8Array(16))], hash = await scramble(passcode, salt);
  const guest = me();
  if (guest && !guest.hash) { Object.assign(guest, { name: name.trim(), salt, hash }); return save(); }   // keeps the runs
  add({ name: name.trim(), salt, hash });
}

export function useAsGuest() {
  const guest = data.accounts.find((a) => !a.hash);
  if (!guest) return add({ name: "" });
  data.current = guest.id;
  save();
}

// Gives back "" when the log in worked, or what went wrong.
export async function logIn(id, passcode) {
  const account = data.accounts.find((a) => a.id === id);
  if (!account) return "Pick your name first.";
  const left = Math.ceil(((account.waitUntil || 0) - Date.now()) / 1000);
  if (left > 0) return `Too many wrong tries. Wait ${left} seconds.`;
  if (await scramble(passcode, account.salt) !== account.hash) {
    account.wrong = (account.wrong || 0) + 1;
    if (account.wrong >= 5) { account.wrong = 0; account.waitUntil = Date.now() + 30000; }
    save();
    return "Wrong passcode. Try again.";
  }
  delete account.wrong;
  delete account.waitUntil;
  data.current = id;
  save();
  return "";
}

export function logOut() { data.current = null; save(); }

export function deleteAccount(id) {
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.current === id) data.current = null;
  save();
}

// ---- Runs ----
// The log from older versions becomes one run, so no alert is lost.
function bringOldLog(account) {
  try {
    const old = JSON.parse(localStorage.getItem(OLD_LOG)) || [];
    if (old.length) {
      account.runs.push({ id: newId(), start: old[0].time, end: old.at(-1).time, old: true, alerts: old });
    }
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
