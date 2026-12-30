// The screens: sound check, run, history, settings and privacy.
import * as ear from "./listener.js?v=10";
import * as store from "./store.js?v=10";
import * as art from "./art.js?v=10";

const $ = (id) => document.getElementById(id);
const all = (selector, inside = document) => [...inside.querySelectorAll(selector)];
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
const settings = () => store.me().settings;

let screen = "", run = null, ticker, lastTick = 0, lastSave = 0, shownRun = null;

// ---- Moving between screens ----
const TABS = ["home", "history", "settings", "privacy"], OPEN_TO_ALL = ["privacy", "licenses"];
const SCREENS = all("[data-screen]").map((s) => s.dataset.screen);

function allowed(name) {
  if (run) return "run";
  if (!store.me().safetyOk) return OPEN_TO_ALL.includes(name) ? name : "safety";
  return !SCREENS.includes(name) || ["run", "safety", "loading"].includes(name) ? "home" : name;
}

function go(name) {
  if (location.hash === `#${name}`) showScreen(); else location.hash = name;
}

function showScreen() {
  const [wanted, id] = location.hash.slice(1).split("/");
  let name = allowed(wanted);
  if (name === "summary" && !store.findRun(id)) name = "history";
  const old = screen;
  if (screen === "check" && name !== "check") leaveCheck();
  screen = name;
  for (const s of all("[data-screen]")) s.hidden = s.dataset.screen !== name;
  $("tabs").hidden = !TABS.includes(name) || !store.me().safetyOk;
  for (const a of all("#tabs a")) a.setAttribute("aria-current", a.hash === `#${name}` ? "page" : "false");
  document.body.classList.toggle("running", name === "run");
  if (name === "run") art.startWave($("wave")); else art.stopWave();
  ({ check: drawCheck, home: drawHome, history: drawHistory, settings: drawSettings,
    summary: () => drawSummary(id), info: drawInfo, privacy: drawPrivacy, licenses: drawPrivacy })[name]?.();
  setTheme();
  if (old !== name) {
    scrollTo(0, 0);
    document.querySelector(`[data-screen="${name}"] h1`)?.focus({ preventScroll: true });
  }
}
addEventListener("hashchange", showScreen);

// A question with a clear way out. Gives back true for yes.
function ask(title, text, yes) {
  $("askTitle").textContent = title;
  $("askText").textContent = text;
  $("askYes").textContent = yes;
  $("ask").showModal();
  $("askNo").focus();
  return new Promise((done) => {
    const close = (answer) => { $("ask").close(); done(answer); };
    $("askYes").onclick = () => close(true);
    $("askNo").onclick = () => close(false);
    $("ask").oncancel = () => done(false);
  });
}

// ---- Words for time ----
const clock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds)), two = (n) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
const secondsOf = (r) => (Date.parse(r.end) - Date.parse(r.start)) / 1000;
const dayOf = (time) => new Date(time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const countOf = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const describe = (r) => `${r.old ? "First tests" : clock(secondsOf(r))}, ${countOf(r.alerts.length, "alert")}`;

const today = () => {
  const day = new Date().toDateString();
  return store.me().runs.reduce((sum, r) => sum + r.alerts.filter((a) => new Date(a.time).toDateString() === day).length, 0);
};

// ---- First visit and data ----
$("erase").onclick = async () => {
  if (await ask("Delete all your data?", `This deletes your settings and ${countOf(store.me().runs.length, "run")} from this phone. You cannot undo this.`, "Delete my data")) {
    store.eraseAll();
    go("safety");
  }
};
function drawPrivacy() {
  const first = !store.me().safetyOk;
  $("privacyBack").hidden = $("erase").hidden = false;
  if (first) $("erase").hidden = true; else $("privacyBack").hidden = true;
  $("licensesBack").href = first ? "#privacy" : "#settings";
}
$("safetyOk").onclick = () => {
  const account = store.me();
  account.safetyOk = new Date().toISOString();
  store.save();
  navigator.storage?.persist?.().catch(() => {});   // ask the browser to keep the data longer
  go(account.checked ? "home" : "check");
};

// ---- Sound check ----
let tried = new Set(), loud = 0, oldMethod = "";
function step(n) {
  for (const d of all("[data-step]")) d.hidden = d.dataset.step !== String(n);
  all(".steps li").forEach((li, i) => {
    li.className = i + 1 < n ? "done" : "";
    li.setAttribute("aria-current", i + 1 === n ? "step" : "false");
  });
}
// Without a clear "In my headset", the app keeps the way that it used before.
function leaveCheck() {
  ear.stop();
  if (oldMethod) { settings().method = oldMethod; store.save(); }
}
function drawCheck() {
  ear.stop();
  tried = new Set();
  oldMethod = settings().method;
  $("micOn").disabled = false;
  $("micOn").textContent = "Turn on the mic";
  $("checkProblem")?.remove();
  drawSeconds();
  step(1);
}
$("micOn").onclick = async () => {
  $("micOn").disabled = true;
  $("micOn").textContent = "Turning on...";
  $("checkProblem")?.remove();
  const ok = await ear.start(false);
  if (screen !== "check") return ear.stop();
  $("micOn").disabled = false;
  $("micOn").textContent = "Turn on the mic";
  if (!ok) return $("micOn").before(make("p", { id: "checkProblem", className: "problem", role: "alert", textContent: lastState.detail }));
  loud = 0;
  $("micNext").disabled = true;
  $("micNext").textContent = "Waiting for sound...";
  step(2);
};
$("micNext").onclick = () => { step(3); askBeep("Play the beep", "Listen for three short tones in your headset."); };

function askBeep(title, help) {
  $("beepAsk").textContent = title;
  $("beepHelp").textContent = help;
  $("beepPlay").hidden = false;
  $("beepAnswers").hidden = true;
}
async function playCheck() {
  $("beepPlay").hidden = $("beepAnswers").hidden = true;
  $("beepAsk").textContent = "Playing...";
  const account = store.me();
  if (!account.triedStay && ear.now().headsetProblem) {
    // The first time, try the best way: the one that never pauses the mic.
    account.triedStay = true;
    account.settings.method = "stay";
    if (!await ear.useMethod()) account.settings.method = "short";
    store.save();
  }
  const ok = await ear.testBeep();
  if (screen !== "check") return;
  if (!ok) return askBeep("The beep did not play", "Tap Play beep to try again.");
  $("beepAsk").textContent = "Where did you hear it?";
  $("beepHelp").textContent = "Pick where the whole beep came from.";
  $("beepAnswers").hidden = false;
}
$("checkBeep").onclick = $("beepAgain").onclick = playCheck;
$("beepAnswers").addEventListener("click", async (e) => {
  const answer = e.target.value;
  if (!answer) return;
  const account = store.me(), state = ear.now();
  if (answer === "yes") {
    account.checked = new Date().toISOString();
    account.pauses = state.pausing;
    oldMethod = "";
    store.save();
    return go("home");
  }
  if (answer === "none" && account.settings.volume < 10) setVolume(Math.min(10, account.settings.volume + 2));
  tried.add(account.settings.method);
  const next = state.headsetProblem && ["stay", "short", "long"].find((m) => !tried.has(m));
  if (next) {
    account.settings.method = next;
    store.save();
    const allowed = await ear.useMethod();
    if (!allowed) { tried.add("stay"); account.settings.method = tried.has("short") ? "long" : "short"; store.save(); }
    askBeep("Let's try another way", "The app changed how it sends the beep. Play it again.");
  } else {
    tried = new Set();
    askBeep("Check your headset", answer === "none"
      ? "Turn up your phone's volume buttons, push the plug in all the way, then play it again."
      : "Unplug the headset, plug it in again, then play the beep. If it stays on the speaker, check for an iPhone update.");
  }
});

// ---- Home ----
function drawHome() { $("startProblem").textContent ||= ""; drawBadge(); }

// Says only what the phone really tells us. A tap opens the sound check.
async function drawBadge() {
  const mic = await navigator.permissions?.query({ name: "microphone" }).then((p) => p.state, () => "") || "";
  const outs = (await navigator.mediaDevices?.enumerateDevices().catch(() => []) || [])
    .filter((d) => d.kind === "audiooutput" && d.label && !["default", "communications"].includes(d.deviceId));
  const onPhone = /iPhone|iPad|Android/.test(navigator.userAgent);
  const headset = outs.some((d) => onPhone ? !/speaker|receiver|earpiece/i.test(d.label) : /head|ear|buds|airpods/i.test(d.label));
  const fresh = Date.now() - Date.parse(store.me().checked || 0) < 12 * 3600 * 1000;
  const [text, good] = mic === "denied" ? ["Mic is blocked. Tap for help", false]
    : headset ? [`Headset connected${mic === "granted" ? " \u2022 Mic ready" : ""}`, true]
    : outs.length && onPhone ? ["No headset found. Plug it in", false]
    : fresh ? ["Sound check passed", true] : ["Tap for sound check", false];
  $("badgeText").textContent = text;
  $("badgeIcon").setAttribute("href", good ? "#i-check" : "#i-sound");
  $("badge").classList.toggle("todo", !good);
}
navigator.mediaDevices?.addEventListener("devicechange", () => { if (screen === "home") drawBadge(); });

// ---- Run ----
let lastState = {};
const NAMES = {
  "Motor vehicle (road)": "Vehicle", "Vehicle horn, car horn, honking": "Horn", "Car passing by": "Car passing",
  "Air horn, truck horn": "Truck horn", "Traffic noise, roadway noise": "Traffic", "Accelerating, revving, vroom": "Revving engine",
};
const LISTEN_FOR = "Listening for vehicles: Car \u2022 Motorcycle \u2022 Bus \u2022 Horn";
const view = document.querySelector('[data-screen="run"]');

function showMode(kind, title, detail) {
  view.className = kind;
  $("mode").textContent = kind === "on" ? "Audio monitoring active" : title;
  $("listenFor").textContent = kind === "on" ? LISTEN_FOR : detail;
  if (kind !== "on") { art.setLevel(0); $("amb").textContent = "--"; }
  setTheme();
}
function setTheme() {   // the phone's own bar follows the alert color
  const kind = screen === "run" ? view.className : "";
  document.querySelector("[name=theme-color]").content = { alert: "#ffc700", error: "#ff5e3a" }[kind] || "#0b0e14";
}
ear.on.state = (state) => {
  lastState = state;
  $("state").textContent = state.title;
  $("detail").textContent = state.detail;
  if (state.kind === "alert") {
    const name = state.detail.replace("Sounds like: ", ""), s = ear.now();
    $("found").textContent = `${NAMES[name] || name} detected`;
    $("beeping").textContent = s.headsetProblem ? "Beeping in wired headset..." : "Beeping...";
  }
  if (state.kind === "error") { $("brokenTitle").textContent = state.title; $("brokenText").textContent = state.detail; }
  showMode(state.kind, state.title, state.detail);
};
// Hides the yellow screen early. The beep and the listening go on as usual.
$("dismiss").onclick = () => {
  if (ear.now().pausing) showMode("off", "Mic paused", "Playing the beep in your headset..."); else showMode("on");
};

let lastAmb = 0;
ear.on.level = (value) => {
  for (const m of all(".level")) m.value = value;
  if (screen === "run" && view.className === "on") {
    art.setLevel(value);
    if (performance.now() - lastAmb > 500) {   // a rough guess, because a phone mic is not a sound meter
      lastAmb = performance.now();
      $("amb").textContent = `~${Math.round(Math.max(20, 120 + 20 * Math.log10(Math.max(value * value / 4, 1e-6))))} dB`;
    }
  }
  if (screen === "check" && value > 0.1 && ++loud === 3) {
    $("micNext").disabled = false;
    $("micNext").textContent = "Mic works. Next";
  }
};
ear.on.changed = () => {
  const s = ear.now();
  $("micUsed").textContent = s.micName ? `Using: ${s.micName}` : "";
  $("keepOpen").textContent = s.screenOn
    ? "Keep this page open. Do not lock the phone."
    : "The screen may turn off, which stops listening. Set Auto-Lock to Never for this run.";
  if (screen === "info") drawInfo();
};
ear.on.alert = (alert) => {
  if (!run) return;
  run.alerts.push(alert);
  saveRun();
  drawFacts();
};

function drawFacts() {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(run.start)) / 1000)), two = (n) => String(n).padStart(2, "0"), alerts = today();
  $("time").textContent = `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  $("count").textContent = alerts;
  $("countWord").textContent = `alert${alerts === 1 ? "" : "s"} today`;
}
function saveRun() {
  run.end = new Date().toISOString();
  lastSave = performance.now();
  store.save();
}
function tick() {
  if (!run) return;
  const time = performance.now();
  if (ear.now().hearing) run.heard += Math.min(2, (time - lastTick) / 1000);
  lastTick = time;
  drawFacts();
  if (time - lastSave > 5000) saveRun();   // a run is not lost if the browser closes
}

$("start").onclick = async () => {
  if (run) return;
  $("startProblem").textContent = "";
  const starting = ear.start();           // first, while the tap still counts
  run = store.newRun();
  lastTick = lastSave = performance.now();
  ticker = setInterval(tick, 250);
  drawFacts();
  $("keepOpen").textContent = "";
  go("run");
  const mine = run, ok = await starting;
  if (run !== mine) return;               // Stop was pressed while starting
  if (ok) {
    store.me().pauses = ear.now().pausing;
    return store.save();
  }
  clearInterval(ticker);
  store.deleteRun(run.id);
  run = null;
  go("home");
  $("startProblem").textContent = `${lastState.title}. ${lastState.detail}`;
};

async function endRun() {
  if (!run) return;
  clearInterval(ticker);
  tick();
  saveRun();
  const { id } = run;
  run = null;
  await ear.stop();
  go(`summary/${id}`);
}
// Hold for two seconds, so sweat or an armband does not stop it by accident.
let holdTimer;
const endHold = () => { clearTimeout(holdTimer); $("stop").classList.remove("holding"); };
$("stop").onpointerdown = (e) => {
  $("stop").setPointerCapture?.(e.pointerId);   // an alert on top must not cancel the hold
  $("stop").classList.add("holding");
  holdTimer = setTimeout(() => { endHold(); endRun(); }, 2000);
};
for (const e of ["pointerup", "pointerleave", "pointercancel"]) $("stop").addEventListener(e, endHold);
$("stop").oncontextmenu = (e) => e.preventDefault();
$("stop").onclick = (e) => { if (e.detail === 0) endRun(); };   // keyboard and VoiceOver

// Shows right away that the tap worked, because the beep can take a second to come.
async function test() {
  const text = $("test").querySelector("span");
  text.textContent = "Beeping...";
  $("test").setAttribute("aria-busy", "true");
  $("testNote").textContent = "";
  const ok = await ear.testBeep();
  text.textContent = "Test headset beep";
  $("test").removeAttribute("aria-busy");
  if (!ok) $("testNote").textContent = "The beep did not play. Tap again. If it keeps failing, do the sound check.";
}
$("test").onclick = test;
$("runBeep").onclick = async () => {
  const ok = await ear.testBeep();
  if (!ok && run) $("listenFor").textContent = "The test beep did not play. Tap the sound icon again.";
};

// ---- History and summary ----
function drawHistory() {
  const runs = [...store.me().runs].reverse();
  $("noRuns").hidden = runs.length > 0;
  $("historyCount").textContent = `${countOf(runs.length, "run")} saved`;
  $("runs").hidden = $("saveAll").hidden = !runs.length;
  $("runs").replaceChildren(...runs.map((r) => {
    const row = make("a", { className: "row", href: `#summary/${r.id}` },
      make("span", {}, make("b", { textContent: dayOf(r.start) }), make("small", { textContent: describe(r) })));
    row.insertAdjacentHTML("afterbegin", '<svg aria-hidden="true"><use href="#i-run"/></svg>');
    row.insertAdjacentHTML("beforeend", '<svg class="next" aria-hidden="true"><use href="#i-next"/></svg>');
    return row;
  }));
}

function drawSummary(id) {
  const r = shownRun = store.findRun(id), wrong = r.alerts.filter((a) => a.wrong).length;
  $("runTitle").textContent = r.old ? "First tests" : dayOf(r.start);
  const facts = [["Alerts", r.alerts.length], ["False alarms", wrong]];
  if (!r.old) facts.unshift(["Time", clock(secondsOf(r))], ["Mic was listening", clock(r.heard)]);
  $("totals").replaceChildren(...facts.map(([name, value]) =>
    make("div", {}, make("dt", { textContent: name }), make("dd", { textContent: value }))));
  $("alertsHelp").hidden = $("alerts").hidden = !r.alerts.length;
  $("alertsTitle").textContent = r.alerts.length ? "Alerts" : "No alerts in this run";
  $("alerts").replaceChildren(...r.alerts.map((a) => {
    const mark = make("button", { className: "mark", textContent: a.wrong ? "Marked false" : "False alarm" });
    mark.setAttribute("aria-pressed", Boolean(a.wrong));
    mark.onclick = () => {
      a.wrong = !a.wrong;
      store.save();
      const place = [...$("alerts").children].indexOf(mark.parentElement);
      drawSummary(id);
      $("alerts").children[place].querySelector("button").focus({ preventScroll: true });
    };
    const time = new Date(a.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    return make("div", { className: "row" }, make("span", {}, make("b", { textContent: time }), make("small", { textContent: a.class })), mark);
  }));
}

function download(runs, name) {
  const link = make("a", { download: name, href: URL.createObjectURL(new Blob([store.csvOf(runs)], { type: "text/csv" })) });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
$("saveAll").onclick = () => download(store.me().runs, "vehicle-alert-log.csv");
$("saveRun").onclick = () => download([shownRun], `vehicle-alert-run-${shownRun.start.slice(0, 10)}.csv`);
$("deleteRun").onclick = async () => {
  if (await ask("Delete this run?", "This deletes its time and alerts from this phone. You cannot undo this.", "Delete run")) {
    store.deleteRun(shownRun.id);
    go("history");
  }
};

// ---- Settings ----
function choices(id, options) {
  $(id).replaceChildren(...options.map(([value, text]) => {
    const input = make("input", { type: "radio", name: id, value });
    input.onchange = () => { settings()[id] = value; store.save(); if (id === "seconds") drawSeconds(); else drawSettings(); };
    return make("label", {}, input, make("span", { textContent: text }));
  }));
}
choices("seconds", [[2, "2 s"], [4, "4 s"], [6, "6 s"], [10, "10 s"]]);
choices("sensitivity", [["low", "Low"], ["normal", "Normal"], ["high", "High"]]);

function setVolume(value) {
  settings().volume = value;
  store.save();
  drawVolume();
}
function drawVolume() {
  for (const label of all(".volume")) {
    label.querySelector("input").value = settings().volume;
    label.querySelector("output").textContent = `(${settings().volume * 10}%)`;
    label.querySelector("input").style.setProperty("--fill", `${(settings().volume - 1) / 9 * 100}%`);
  }
}
for (const slider of all(".volume input")) {
  slider.oninput = () => setVolume(Number(slider.value));
  slider.onchange = () => (screen === "settings" ? test() : $("beepAnswers").hidden || playCheck());
}

const mark = (id) => { for (const i of all("input", $(id))) i.checked = i.value === String(settings()[id]); };

function drawSeconds() {
  mark("seconds");
  $("secondsHelp").textContent = settings().seconds < 4 && store.me().pauses
    ? "With your headset, the fastest is about 4 seconds, because the iPhone must pause its mic for each beep."
    : `If a vehicle keeps making sound, you hear another beep after about ${settings().seconds} seconds.`;
}

async function drawSettings() {
  const picked = settings().sensitivity, runs = store.me().runs.length;
  drawVolume();
  mark("sensitivity");
  $("threshold").textContent = `${ear.thresholdNow().toFixed(2)} threshold`;
  $("sensitivityHelp").textContent = {
    low: "Fewer false alarms, but it misses more vehicles.", normal: "Good for most roads.",
    high: "Finds more vehicles, but gives more false alarms." }[picked];
  $("savedCount").textContent = `${countOf(runs, "run")} saved (CSV Export)`;
  const saved = await caches?.open(`vehicle-alert-${ear.VERSION}`).then((c) => c.match("models/yamnet.tflite")).catch(() => null);
  $("version").textContent = `v${ear.VERSION}.0 \u2022 ${saved ? "Offline Ready" : "Needs internet"}`;
}
async function drawInfo() { $("soundInfo").textContent = await ear.soundInfo(); }

// ---- Start of the page ----
// Links opened inside Messenger, Facebook and similar apps use a limited browser.
$("inApp").hidden = !/FBAN|FBAV|FB_IAB|Messenger|Instagram|TikTok|Line\//i.test(navigator.userAgent);
const device = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "Android" : "Computer";
for (const p of all(".device")) p.textContent = `${device} \u2022 ${/Safari/.test(navigator.userAgent) && device.startsWith("iP") ? "Safari PWA" : "Web app"}`;
art.drawRing($("homeRing"));
art.drawRing($("liveRing"), true);
drawVolume();
try {
  await ear.setUp(settings);
  showScreen();
} catch {
  $("loading").textContent = "The app did not load fully. Check your internet and reload.";
}
navigator.serviceWorker?.register("sw.js").catch(() => {});
