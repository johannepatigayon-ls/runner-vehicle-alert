import { AlertLogic, boost, headsetToUse, isPhoneMic, loudnessOf, resample } from "./logic.js?v=7";
import { atMost, ChosenOutput, Player, wait } from "./sound.js?v=7";
import { AudioClassifier } from "./vendor/mediapipe-1.1.1/audio_bundle.mjs";

const VERSION = "7";   // also change ?v= below, in index.html and in sw.js
const $ = (id) => document.getElementById(id);
const MODEL_SIZE = 15600;   // YAMNet input: 0.975 seconds at 16000 Hz
const LOG_KEY = "vehicle-alert-log";

let config, classifier, logic;
let context, stream, source, tap, wakeLock, watchdog;
let buffer = new Float32Array(0);
let running = false, lastSound = 0, alertTimer, holdTimer;
let recovering = false;   // true while the mic is being opened again
let pickedMic = "", knownMics = "", micName = "";
let headsetOut = null;    // the headset, if the phone lists one as an output
let method = localStorage.getItem("vehicle-alert-method") || "short";   // how to reach the headset
let chosen;               // used by method "stay"
let steps = [], reopened = 0, micTurn = 0, alertUntil = 0;
const player = new Player();
let log = readLog();

function readLog() {
  try { return JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch { return []; }
}

function show(kind, state, detail) {
  $("status").className = kind;
  $("state").textContent = state;
  $("detail").textContent = detail;
}

// ---- Sound out ----
const isIPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);
const reasonOf = (e) => e.name === "NotAllowedError"
  ? "Safari blocked the mic. Hold Stop, then start again and allow the mic." : e.message;

// Tells the iPhone what we are doing: "playback" or "play-and-record".
function setSession(type) {
  if (navigator.audioSession) navigator.audioSession.type = type;
}

// While its own mic is open, an iPhone sends all sound to its speaker, even with a headset
// plugged in (https://bugs.webkit.org/show_bug.cgi?id=337594). Closing the mic brings the
// sound back to the headset. The three ways to beep are:
//   stay  = keep the mic on and choose the headset (no pause, but not every iPhone obeys)
//   short = close the mic, beep in the headset, open the mic again
//   long  = the same with more waiting, for slow adapters
const headsetProblem = () => isIPhone && isPhoneMic(micName) && headsetOut !== null;
const methodNow = () => !headsetProblem() ? "direct" : method === "stay" && !chosen ? "short" : method;

const isPhoneSpeaker = (label) => /speaker|receiver/i.test(label);
async function outputs() {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput");
}
async function outputNow() {
  const all = await outputs();
  return ((all.find((d) => d.deviceId === "default") || all[0])?.label || "").replace(/^Default - /, "");
}

// Waits until the iPhone says that sound has left its speaker, and stays that way.
async function leaveSpeaker() {
  for (const type of ["playback", "auto"]) {
    setSession(type);
    player.silence();                     // the phone only moves a sound that is playing
    for (let i = 0, good = 0; i < 15 && running; i++) {
      await wait(100);
      const label = await outputNow();
      if (!label && i > 10) return;       // this phone does not tell us
      good = label && !isPhoneSpeaker(label) ? good + 1 : 0;
      if (good === 3) return;
    }
  }
}

let queue = Promise.resolve();
const playSound = (name) => (queue = queue.then(() => playNow(name)).catch(() => {}));

async function playNow(name) {
  const began = performance.now();
  const step = (text) => steps.push(`${Math.round(performance.now() - began)} ms ${text}`);
  const volume = Number($("volume").value), way = methodNow();
  steps = [`${name}, method ${way}`];
  // A warning means the mic is broken, so it always goes the safe way, with the mic closed.
  if (!running || way === "direct" || (way === "stay" && name !== "warning")) {
    await (running && way === "stay" ? chosen : player).play(name, volume);
    step(`beep ended on ${await outputNow() || "unknown"}`);
    return showSoundInfo();
  }
  recovering = true;
  const extra = way === "long" ? 1000 : 0;
  let problem;
  try {
    closeMic();
    await atMost(500, context.suspend());
    step("mic off");
    await leaveSpeaker();
    await wait(extra);
    step(`sound on ${await outputNow() || "unknown"}`);
    if (running) await player.play(name, volume);
    step(`beep ended on ${await outputNow() || "unknown"}`);
    await wait(350 + extra);              // the last note must leave the headset before the mic opens
    player.stop();
    if (running && name !== "warning") {
      await Promise.race([listenAgain(), wait(9000).then(() => { throw new Error("The mic did not come back."); })]);
      step("mic on, sound is coming in");
    }
  } catch (e) { problem = e; step(`problem: ${e.message}`); }
  if (name === "warning") lastSound = 0;  // checkSound opens the mic again
  if (!running) { closeMic(); setSession("auto"); }   // Stop was pressed during the beep
  recovering = false;
  if (problem) failed(reasonOf(problem));
  else if (running && name !== "warning" && performance.now() >= alertUntil) showListening();
  showSoundInfo();
}
const vehicleBeep = () => playSound("vehicle");

// ---- Detection ----
function onSound(piece) {
  // An interrupted iPhone mic sends pure zeros. That does not count as sound.
  if (loudnessOf(piece) > 0) lastSound = performance.now();
  if (!running || recovering) return;
  $("level").value = Math.min(1, Math.sqrt(loudnessOf(piece) * 4));
  const joined = new Float32Array(buffer.length + piece.length);
  joined.set(buffer);
  joined.set(piece, buffer.length);
  buffer = joined;
  const size = Math.round(MODEL_SIZE / 16000 * context.sampleRate);
  // If the phone was too slow, skip old sound so alerts are never late.
  if (buffer.length > size * 3) buffer = buffer.slice(-size);
  if (buffer.length < size) return;
  const window = resample(buffer.subarray(0, size), context.sampleRate, MODEL_SIZE);
  buffer = buffer.slice(size >> 1);
  const categories = classifier.classify(boost(window, config), 16000)[0].classifications[0].categories;
  const scores = Object.fromEntries(categories.map((c) => [c.categoryName, c.score]));
  const result = logic.update(scores, loudnessOf(window), performance.now() / 1000);
  if (result.alert) onAlert(result);
}

function onAlert({ name, score }) {
  vehicleBeep();
  show("alert", "VEHICLE NEARBY", `${name} (${score.toFixed(2)})`);
  clearTimeout(alertTimer);
  alertUntil = performance.now() + 2000;
  alertTimer = setTimeout(() => {
    if (!running) return;
    if (recovering) show("off", "MIC PAUSED", "Turning the mic back on...");
    else showListening();
  }, 2000);
  log.push({ time: new Date().toISOString(), class: name, score: Number(score.toFixed(3)), mic: micName });
  log = log.slice(-2000);
  localStorage.setItem(LOG_KEY, JSON.stringify(log));
  showLog();
}

const showListening = () => show("on", "LISTENING", "Extra warning only. Look around.");

// ---- Start and stop ----
async function loadModel() {
  const base = new URL("./vendor/mediapipe-1.1.1/", location.href).href;
  classifier = await AudioClassifier.createFromOptions(
    { wasmLoaderPath: base + "audio_wasm_internal.js", wasmBinaryPath: base + "audio_wasm_internal.wasm" },
    { baseOptions: { modelAssetPath: "models/yamnet.tflite" }, maxResults: -1 });
}

function askForMic(deviceId) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      // These phone filters are made for calls and would remove traffic sounds.
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      ...(deviceId && { deviceId: { exact: deviceId } }),
    },
  });
}

const listMics = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
const idsOf = (mics) => mics.map((d) => d.deviceId).sort().join();

function closeMic() {
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  if (tap) {
    // Without this, the old connection keeps sending silence and spoils the new sound.
    tap.port.onmessage = null;
    source.disconnect();
    tap.disconnect();
  }
  stream = source = tap = undefined;
  buffer = new Float32Array(0);
}

async function newContext() {
  chosen?.stop();
  chosen = undefined;
  if (context && context.state !== "closed") await atMost(1000, context.close());
  context = new AudioContext();
  await atMost(1000, context.resume());
  await context.audioWorklet.addModule(`mic-worklet.js?v=${VERSION}`);
}

// Opens the mic and makes sure that sound really comes in. If the iPhone interrupted
// the sound system, it starts over with a new one.
async function listenAgain() {
  for (let attempt = 0; attempt < 3 && running; attempt++) {
    if (attempt) { reopened++; await newContext(); }
    await openMic();
    await atMost(1000, context.resume());
    lastSound = 0;
    for (let i = 0; i < 30; i++) {
      if (lastSound) return;
      await wait(50);
    }
  }
  if (running) throw new Error("No sound from the mic. Trying again...");
}

async function openMic() {
  closeMic();
  setSession("play-and-record");
  const turn = ++micTurn;
  let next;
  try {
    next = await askForMic(pickedMic);
  } catch (e) {
    if (!pickedMic || e.name === "NotAllowedError") throw e;
    pickedMic = "";                       // the picked mic was unplugged
    next = await askForMic("");
  }
  if (turn !== micTurn || !running) {     // too late: Stop was pressed, or a newer try took over
    next.getTracks().forEach((t) => t.stop());
    throw new Error("The mic was not needed anymore.");
  }
  stream = next;
  let mics = await listMics();
  const headset = !pickedMic && headsetToUse(mics, stream.getAudioTracks()[0].label);
  if (headset) {
    // Close the iPhone mic first, then ask for the headset. The beep should follow it.
    const phoneMic = stream;
    phoneMic.getTracks().forEach((t) => t.stop());
    stream = await askForMic(headset.deviceId).catch(() => askForMic(""));
    mics = await listMics();
  }
  const track = stream.getAudioTracks()[0];
  track.onended = () => failed("The microphone stopped.");
  tap = new AudioWorkletNode(context, "mic-tap", { channelCount: 1, channelCountMode: "explicit" });
  tap.port.onmessage = (e) => onSound(e.data);
  source = context.createMediaStreamSource(stream);
  source.connect(tap).connect(context.destination);   // tap makes no sound
  buffer = new Float32Array(0);
  knownMics = idsOf(mics);
  const current = track.getSettings().deviceId;
  $("mic").replaceChildren(...mics.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId, false, d.deviceId === current)));
  $("micRow").hidden = mics.length < 2;
  micName = track.label || "Unknown mic";
  const outs = await outputs();
  // If the phone lists no outputs, act as if there is a headset.
  headsetOut = outs.length ? outs.find((d) => d.deviceId !== "default" && !isPhoneSpeaker(d.label)) || null : {};
  showMic(mics);
}

function showMic(mics) {
  const phone = isPhoneMic(micName);
  $("micNow").className = phone ? "phone" : "headset";
  $("micTitle").textContent = phone ? "USING IPHONE MIC" : "USING HEADSET OR OTHER MIC";
  $("micName").textContent = phone && mics.length < 2
    ? `${micName}. ${
      headsetOut ? "The beep goes to your headset." : "No headset found, so the beep uses the speaker."}` : micName;
  $("micNow").hidden = false;
  $("methods").hidden = !headsetProblem();
  showSoundInfo();
}

// Helps to find sound problems from a screenshot.
async function showSoundInfo() {
  for (const b of $("methods").querySelectorAll("button")) b.setAttribute("aria-pressed", b.value === methodNow());
  const devices = await navigator.mediaDevices.enumerateDevices();
  const names = (kind) => devices.filter((d) => d.kind === kind).map((d) => d.label || "no name").join(", ") || "none";
  $("soundInfo").textContent = [
    `Mic in use: ${micName}`, `Mics found: ${names("audioinput")}`, `Outputs found: ${names("audiooutput")}`,
    `Version: ${VERSION}`, `Beep method: ${methodNow()} (picked: ${method})`, `Last sound: ${steps.join("; ") || "none yet"}`,
    `Mic restarts: ${reopened}`, `Sound mode: ${navigator.audioSession?.type || "not available"}, ${context?.state}`,
    `Rate: ${context?.sampleRate}`, `Browser: ${navigator.userAgent}`].join("\n");
}

async function keepScreenOn() {
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    $("screen").textContent = "Keep this page open and the screen on. Listening stops if you lock the phone or switch apps.";
  } catch {
    $("screen").textContent = "This phone did not let the page keep the screen on. Set Auto-Lock to Never while you run, then change it back.";
  }
}

async function start() {
  $("start").disabled = true;
  player.silence();                       // must be first, while the tap still counts
  show("off", "STARTING", "Loading the sound model...");
  try {
    await atMost(1000, queue);            // let an old beep finish first
    player.silence();
    await newContext();
    if (!classifier) await loadModel();
    logic = new AlertLogic(config, settings());
    running = recovering = true;          // no alerts yet
    await listenAgain();
    if (method === "stay" && headsetProblem()) await chooseHeadset().catch(() => {});
    recovering = false;
    await keepScreenOn();
    watchdog = setInterval(checkSound, 1000);
    showListening();
    vehicleBeep();
    $("start").hidden = $("why").hidden = true;
    $("stop").hidden = $("screen").hidden = false;
  } catch (e) {
    await stop();
    show("error", "COULD NOT START", e.name === "NotAllowedError" ? "Please allow the microphone, then try again." : e.message);
  }
  $("start").disabled = false;
}

// Sends sound to the headset while the mic stays on. Safari allows this only after a tap.
async function chooseHeadset() {
  const next = chosen || new ChosenOutput(context);
  chosen = undefined;                     // if this fails, method "short" is used
  try { await next.use(headsetOut.deviceId); } catch (e) { next.stop(); throw e; }
  chosen = next;
}

async function stop() {
  running = recovering = false;
  micTurn++;
  player.stop();
  chosen?.stop();
  chosen = undefined;
  clearInterval(watchdog);
  clearTimeout(alertTimer);
  closeMic();
  await wakeLock?.release().catch(() => {});
  if (context && context.state !== "closed") await context.close();
  wakeLock = undefined;
  setSession("auto");
  $("micNow").hidden = $("micRow").hidden = true;
  buffer = new Float32Array(0);
  $("start").hidden = $("why").hidden = false;
  $("stop").hidden = $("screen").hidden = true;
  show("off", "OFF", "Not listening");
}

// Tell the runner when listening breaks. A silent failure would be the worst case.
function failed(reason) {
  if (!running) return;
  clearTimeout(alertTimer);
  playSound("warning");
  show("error", "NOT LISTENING", reason);
}

async function checkSound() {
  if (performance.now() - lastSound < 2500 || recovering || document.hidden) return;
  recovering = true;
  let problem;
  show("off", "RECONNECTING", "No sound from the mic. Trying again...");
  try { await listenAgain(); } catch (e) { problem = e; }
  recovering = false;
  if (problem) failed(reasonOf(problem)); else if (running) showListening();
}

document.addEventListener("visibilitychange", async () => {
  if (!running) return;
  if (document.hidden) return failed("Come back to this page to keep listening.");
  await keepScreenOn();
  await atMost(1000, context.resume());
  if (performance.now() - lastSound < 2500) showListening();   // if not, checkSound repairs it
});

// ---- Settings and log ----
function settings() {
  return {
    threshold: config.threshold * { high: 0.7, normal: 1, low: 1.5 }[$("sensitivity").value],
    cooldown_seconds: Number($("cooldown").value),
  };
}

function showLog() {
  $("count").textContent = log.length;
  $("log").replaceChildren(...log.slice(-30).reverse().map((r) => {
    const li = document.createElement("li");
    li.textContent = `${new Date(r.time).toLocaleTimeString()}  ${r.class}  ${r.score.toFixed(2)}`;
    return li;
  }));
}

for (const id of ["sensitivity", "cooldown"]) {
  $(id).onchange = () => { if (logic) logic.change(settings()); };
}
$("mic").onchange = () => {
  pickedMic = $("mic").value;
  if (running && !recovering) listenAgain().catch((e) => failed(reasonOf(e)));
};
// Headset plugged in or pulled out: open the mic again so the phone uses the new one.
navigator.mediaDevices?.addEventListener("devicechange", async () => {
  if (!running || recovering || idsOf(await listMics()) === knownMics) return;
  recovering = true;
  let problem;
  try { await listenAgain(); } catch (e) { problem = e; }
  recovering = false;
  if (problem) failed(reasonOf(problem)); else if (running) showListening();
});
$("start").onclick = start;
$("test").onclick = () => {
  if (recovering) return;
  if (!running) player.silence();
  vehicleBeep();
};
// Headset sound test: each button picks a method, then beeps with it.
for (const b of $("methods").querySelectorAll("button")) {
  b.onclick = async () => {
    if (!running) return;
    if (recovering) { $("methodNote").textContent = "The mic is paused now. Wait for LISTENING, then tap again."; return; }
    method = b.value;
    localStorage.setItem("vehicle-alert-method", method);
    $("methodNote").textContent = "";
    if (method === "stay") {
      try { await chooseHeadset(); }
      catch (e) { $("methodNote").textContent = `This iPhone did not allow A (${e.name}). Try B.`; return showSoundInfo(); }
    }
    await vehicleBeep();
    if (method === "stay" && isPhoneSpeaker(await outputNow())) {
      $("methodNote").textContent = "Your iPhone says A is still on the speaker. If you heard it there, tap B.";
    }
  };
}

// Hold for one second, so sweat or an armband does not stop it by accident.
const endHold = () => { clearTimeout(holdTimer); $("stop").classList.remove("holding"); };
$("stop").onpointerdown = () => {
  $("stop").classList.add("holding");
  holdTimer = setTimeout(() => { endHold(); stop(); }, 1000);
};
for (const e of ["pointerup", "pointerleave", "pointercancel"]) $("stop").addEventListener(e, endHold);
$("stop").oncontextmenu = (e) => e.preventDefault();

$("save").onclick = () => {
  const two = (n) => String(n).padStart(2, "0");
  const local = (t) => {   // phone time, not UTC
    const d = new Date(t);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  };
  const text = (v) => `"${String(v || "").replaceAll('"', '""')}"`;
  const rows = log.map((r) => `${local(r.time)},${text(r.class)},${r.score},${text(r.mic)}`);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([["time,detected_class,score,microphone", ...rows].join("\n")], { type: "text/csv" }));
  link.download = "vehicle-alert-log.csv";
  link.click();
};
$("clear").onclick = () => {
  if (!confirm("Delete the whole log?")) return;
  log = [];
  localStorage.removeItem(LOG_KEY);
  showLog();
};

// Links opened inside Messenger, Facebook and similar apps use a limited browser.
$("inApp").hidden = !/FBAN|FBAV|FB_IAB|Messenger|Instagram|TikTok|Line\//i.test(navigator.userAgent);
$("version").textContent = `Version ${VERSION}`;
showLog();
try {
  config = await (await fetch(`config.json?v=${VERSION}`)).json();
  $("cooldown").value = String(config.cooldown_seconds);
  show("off", "OFF", "Not listening");
  $("start").disabled = false;            // the button is off until everything is ready
} catch {
  show("error", "NOT READY", "The page did not load fully. Check your internet and reload.");
}
navigator.serviceWorker?.register("sw.js").catch(() => {});
