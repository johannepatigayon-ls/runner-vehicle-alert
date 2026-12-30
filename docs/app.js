// The screens: accounts, sound check, run, history and settings.
import * as ear from "./listener.js?v=9";
import * as store from "./store.js?v=9";

const $ = (id) => document.getElementById(id);
const all = (selector, inside = document) => [...inside.querySelectorAll(selector)];
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
const settings = () => store.me()?.settings || store.FIRST_SETTINGS;

let screen = "", run = null, ticker, lastTick = 0, lastSave = 0, shownRun = null;

// ---- Moving between screens ----
const TABS = ["home", "history", "settings"], OPEN_TO_ALL = ["welcome", "signup", "login", "privacy"];

function allowed(name) {
  const account = store.me();
  if (run) return "run";
  if (!account) return OPEN_TO_ALL.includes(name) ? name : store.accounts().length ? "login" : "welcome";
  if (!account.safetyOk) return "safety";
  if (["", "welcome", "login", "run", "safety", "loading"].includes(name)) return "home";
  return name === "signup" && account.hash ? "settings" : name;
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
  $("tabs").hidden = !TABS.includes(name);
  for (const a of all("#tabs a")) a.setAttribute("aria-current", a.hash === `#${name}` ? "page" : "false");
  document.body.classList.toggle("running", name === "run");
  ({ login: drawLogin, signup: drawSignup, check: drawCheck, home: drawHome, history: drawHistory,
    settings: drawSettings, summary: () => drawSummary(id), info: drawInfo, privacy: drawPrivacy })[name]?.();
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
const describe = (r) => `${r.old ? "Tests before accounts" : clock(secondsOf(r))}, ${countOf(r.alerts.length, "alert")}`;

// ---- Accounts ----
async function withButton(form, work) {   // no double taps while the passcode is checked
  const button = form.querySelector("button.button");
  button.disabled = true;
  try { await work(); } finally { button.disabled = false; }
}

function drawSignup() {
  $("signupProblem").textContent = "";
  document.querySelector('[data-screen="signup"] .back').href = store.me() ? "#settings" : "#welcome";
}
$("signupForm").onsubmit = (e) => {
  e.preventDefault();
  withButton(e.target, async () => {
    const problem = store.checkNew($("newName").value, $("newPass").value);
    $("signupProblem").textContent = problem;
    if (problem) return;
    await store.signUp($("newName").value, $("newPass").value);
    e.target.reset();
    go(store.me().safetyOk ? "settings" : "safety");
  });
};

function drawLogin() {
  const people = store.accounts();
  $("loginForm").hidden = $("forgot").hidden = !people.length;
  $("loginProblem").textContent = $("pass").value = "";
  $("names").replaceChildren(...people.map((a, i) =>
    make("label", { className: "row pick" }, make("input", { type: "radio", name: "who", value: a.id, checked: i === 0 }), a.name)));
  document.querySelector("#noAccounts")?.remove();
  if (!people.length) {
    $("loginForm").before(make("div", { id: "noAccounts" },
      make("p", { textContent: "There is no account on this phone yet. Accounts are saved on the phone where they were made." }),
      make("a", { className: "button", href: "#signup", textContent: "Create account" })));
  }
}
const picked = () => document.querySelector("[name=who]:checked")?.value;
$("loginForm").onsubmit = (e) => {
  e.preventDefault();
  withButton(e.target, async () => {
    const problem = await store.logIn(picked(), $("pass").value);
    $("loginProblem").textContent = problem;
    $("pass").value = "";
    if (problem) $("pass").focus(); else go("home");
  });
};
$("forgot").onclick = async () => {
  const account = store.accounts().find((a) => a.id === picked());
  if (await ask("Forgot your passcode?",
    `It cannot be reset, because it is saved only on this phone in a scrambled form. You can delete the account "${account.name}" with its ${countOf(account.runs.length, "run")}, then make a new one.`,
    "Delete this account")) { store.deleteAccount(account.id); showScreen(); }
};
$("guest").onclick = () => { store.useAsGuest(); go("home"); };
$("logout").onclick = () => { store.logOut(); go(store.accounts().length ? "login" : "welcome"); };
$("erase").onclick = async () => {
  if (await ask("Delete all your data?", `This deletes your account, settings and ${countOf(store.me().runs.length, "run")} from this phone. You cannot undo this.`, "Delete my data")) {
    store.deleteAccount(store.me().id);
    go("welcome");
  }
};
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
function drawHome() {
  const account = store.me(), last = account.runs.at(-1);
  $("hello").textContent = account.name ? `Ready, ${account.name}?` : "Ready to run?";
  $("checkedWhen").textContent = account.checked ? `Passed ${dayOf(account.checked)}. Do it again before each run.` : "Not done yet. Do this before your run.";
  $("checkRow").classList.toggle("todo", !account.checked);
  $("lastRun").hidden = !last;
  if (last) {
    $("lastRun").href = `#summary/${last.id}`;
    $("lastRun").querySelector("small").textContent = `${dayOf(last.start)}: ${describe(last)}`;
  }
}

// ---- Run ----
let lastState = {};
const SIGNS = { on: ["circle", "i-headset"], alert: ["triangle", "i-car"], error: ["octagon", "i-mic-off"], off: ["circle", "i-pause"] };
ear.on.state = (state) => {
  lastState = state;
  const [shape, picture] = SIGNS[state.kind];
  document.querySelector('[data-screen="run"]').className = state.kind;
  $("sign").className = `sign ${shape}`;
  $("picture").setAttribute("href", `#${picture}`);
  $("state").textContent = state.title;
  $("detail").textContent = state.detail;
};
ear.on.level = (value) => {
  for (const m of all(".level")) m.value = value;
  if (screen === "check" && value > 0.1 && ++loud === 3) {
    $("micNext").disabled = false;
    $("micNext").textContent = "Mic works. Next";
  }
};
ear.on.changed = () => {
  const s = ear.now();
  $("micUsed").textContent = s.micName ? `Using: ${s.micName}` : "";
  $("keepOpen").textContent = s.screenOn
    ? "Keep this page open. Listening stops if you lock the phone or switch apps."
    : "Your phone may turn the screen off, which stops listening. Set Auto-Lock to Never for this run.";
  if (screen === "info") drawInfo();
};
ear.on.alert = (alert) => {
  if (!run) return;
  run.alerts.push(alert);
  saveRun();
  drawFacts();
};

function drawFacts() {
  $("time").textContent = clock((Date.now() - Date.parse(run.start)) / 1000);
  $("count").textContent = run.alerts.length;
  $("countWord").textContent = run.alerts.length === 1 ? "alert" : "alerts";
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
// Hold for one second, so sweat or an armband does not stop it by accident.
let holdTimer;
const endHold = () => { clearTimeout(holdTimer); $("stop").classList.remove("holding"); };
$("stop").onpointerdown = () => {
  $("stop").classList.add("holding");
  holdTimer = setTimeout(() => { endHold(); endRun(); }, 1000);
};
for (const e of ["pointerup", "pointerleave", "pointercancel"]) $("stop").addEventListener(e, endHold);
$("stop").oncontextmenu = (e) => e.preventDefault();
$("stop").onclick = (e) => { if (e.detail === 0) endRun(); };   // keyboard and VoiceOver

// Shows right away that the tap worked, because the beep can take a second to come.
async function test(button, note) {
  const text = button.dataset.text ||= button.textContent;
  button.textContent = "Beeping...";
  button.setAttribute("aria-busy", "true");
  if (note) note.textContent = "";
  const ok = await ear.testBeep();
  button.textContent = text;
  button.removeAttribute("aria-busy");
  if (!ok && note) note.textContent = "The beep did not play. Tap again. If it keeps failing, do the sound check.";
  return ok;
}
$("runBeep").onclick = async () => {
  const ok = await test($("runBeep"));
  if (!ok && run) $("detail").textContent = "The test beep did not play. Tap Test beep again.";
};
$("test").onclick = () => test($("test"), $("testNote"));

// ---- History and summary ----
function drawHistory() {
  const runs = [...store.me().runs].reverse();
  $("noRuns").hidden = runs.length > 0;
  $("runs").hidden = $("saveAll").hidden = !runs.length;
  $("runs").replaceChildren(...runs.map((r) => {
    const row = make("a", { className: "row", href: `#summary/${r.id}` },
      make("span", {}, make("b", { textContent: dayOf(r.start) }), make("small", { textContent: describe(r) })));
    row.insertAdjacentHTML("beforeend", '<svg aria-hidden="true"><use href="#i-next"/></svg>');
    return row;
  }));
}

function drawSummary(id) {
  const r = shownRun = store.findRun(id), wrong = r.alerts.filter((a) => a.wrong).length;
  $("runTitle").textContent = r.old ? "Tests before accounts" : dayOf(r.start);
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
    input.onchange = () => { settings()[id] = value; store.save(); drawSettings(); };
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
    label.querySelector("output").textContent = settings().volume;
  }
}
for (const slider of all(".volume input")) {
  slider.oninput = () => setVolume(Number(slider.value));
  slider.onchange = () => (screen === "settings" ? test($("test"), $("testNote")) : $("beepAnswers").hidden || playCheck());
}

function drawSettings() {
  const account = store.me(), s = settings();
  drawVolume();
  for (const id of ["seconds", "sensitivity"]) for (const i of all("input", $(id))) i.checked = i.value === String(s[id]);
  $("secondsHelp").textContent = s.seconds < 4 && account.pauses
    ? "With your headset, the fastest is about 4 seconds, because the iPhone must pause its mic for each beep."
    : `If a vehicle keeps making sound, you hear another beep after about ${s.seconds} seconds.`;
  $("sensitivityHelp").textContent = {
    low: "Fewer false alarms, but it misses more vehicles.", normal: "Good for most roads.",
    high: "Finds more vehicles, but gives more false alarms." }[s.sensitivity];
  $("account").textContent = account.hash ? account.name : "Using the app without an account";
  $("makeAccount").hidden = Boolean(account.hash);
  $("logout").hidden = !account.hash;
  $("version").textContent = `Version ${ear.VERSION}`;
}
async function drawInfo() { $("soundInfo").textContent = await ear.soundInfo(); }
function drawPrivacy() {
  document.querySelector('[data-screen="privacy"] .back').href = store.me() ? "#settings" : "#welcome";
}

// ---- Start of the page ----
// Links opened inside Messenger, Facebook and similar apps use a limited browser.
$("inApp").hidden = !/FBAN|FBAV|FB_IAB|Messenger|Instagram|TikTok|Line\//i.test(navigator.userAgent);
drawVolume();
try {
  await ear.setUp(settings);
  showScreen();
} catch {
  $("loading").textContent = "The app did not load fully. Check your internet and reload.";
}
navigator.serviceWorker?.register("sw.js").catch(() => {});
