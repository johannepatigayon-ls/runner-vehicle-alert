import { AlertLogic, boost, loudnessOf, resample } from "./logic.js";
import { AudioClassifier } from "./vendor/audio_bundle.mjs";

const $ = (id) => document.getElementById(id);
const MODEL_SIZE = 15600;   // YAMNet input: 0.975 seconds at 16000 Hz
const LOG_KEY = "vehicle-alert-log";

let config, classifier, logic;
let context, stream, wakeLock, watchdog;
let buffer = new Float32Array(0);
let running = false, lastSound = 0, alertTimer, holdTimer;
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
function beep(notes) {
  if (!context || context.state !== "running") return;
  let at = context.currentTime + 0.01;
  for (const hz of notes) {
    const tone = context.createOscillator(), gain = context.createGain();
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(Number($("volume").value), at + 0.01);
    gain.gain.setValueAtTime(Number($("volume").value), at + 0.12);
    gain.gain.linearRampToValueAtTime(0, at + 0.15);
    tone.connect(gain).connect(context.destination);
    tone.start(at);
    tone.stop(at + 0.16);
    at += 0.17;
  }
}
const vehicleBeep = () => beep([1000, 1500, 1000]);
const stoppedBeep = () => beep([500, 350, 250]);   // low tones = not listening

// ---- Detection ----
function onSound(piece) {
  if (!running) return;
  lastSound = performance.now();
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
  alertTimer = setTimeout(() => running && showListening(), 2000);
  log.push({ time: new Date().toISOString(), class: name, score: Number(score.toFixed(3)) });
  log = log.slice(-2000);
  localStorage.setItem(LOG_KEY, JSON.stringify(log));
  showLog();
}

const showListening = () => show("on", "LISTENING", "Extra warning only. Look around.");

// ---- Start and stop ----
async function loadModel() {
  const base = new URL("./vendor/wasm/", location.href).href;
  classifier = await AudioClassifier.createFromOptions(
    { wasmLoaderPath: base + "audio_wasm_internal.js", wasmBinaryPath: base + "audio_wasm_internal.wasm" },
    { baseOptions: { modelAssetPath: "models/yamnet.tflite" }, maxResults: -1 });
}

async function openMic() {
  stream?.getTracks().forEach((t) => t.stop());
  const chosen = $("mic").value;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      // These phone filters are made for calls and would remove traffic sounds.
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      ...(chosen && { deviceId: { exact: chosen } }),
    },
  });
  const track = stream.getAudioTracks()[0];
  track.onended = () => failed("The microphone stopped.");
  const tap = new AudioWorkletNode(context, "mic-tap", { channelCount: 1, channelCountMode: "explicit" });
  tap.port.onmessage = (e) => onSound(e.data);
  context.createMediaStreamSource(stream).connect(tap).connect(context.destination);  // tap is silent
  buffer = new Float32Array(0);
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  const current = track.getSettings().deviceId;
  $("mic").replaceChildren(...mics.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId, false, d.deviceId === current)));
  $("micRow").hidden = mics.length < 2;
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
  show("off", "STARTING", "Loading the sound model...");
  try {
    if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
    context = new AudioContext();
    await context.resume();
    await context.audioWorklet.addModule("mic-worklet.js");
    if (!classifier) await loadModel();
    logic = new AlertLogic(config, settings());
    await openMic();
    await keepScreenOn();
    lastSound = performance.now();
    running = true;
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

async function stop() {
  running = false;
  clearInterval(watchdog);
  clearTimeout(alertTimer);
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  await wakeLock?.release().catch(() => {});
  if (context && context.state !== "closed") await context.close();
  stream = wakeLock = undefined;
  buffer = new Float32Array(0);
  $("start").hidden = $("why").hidden = false;
  $("stop").hidden = $("screen").hidden = true;
  show("off", "OFF", "Not listening");
}

// Tell the runner when listening breaks. A silent failure would be the worst case.
function failed(reason) {
  if (!running) return;
  clearTimeout(alertTimer);
  stoppedBeep();
  show("error", "NOT LISTENING", reason);
}

let recovering = false;
async function checkSound() {
  if (performance.now() - lastSound < 2500 || recovering) return;
  failed("No sound from the mic. Trying again...");
  if (document.hidden) return;
  recovering = true;
  try {
    await context.resume();
    await openMic();
    lastSound = performance.now();
    showListening();
  } catch (e) { failed(e.message); }
  recovering = false;
}

document.addEventListener("visibilitychange", async () => {
  if (!running) return;
  if (document.hidden) return failed("Come back to this page to keep listening.");
  await keepScreenOn();
  await context.resume();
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
$("mic").onchange = () => running && openMic().catch((e) => failed(e.message));
$("start").onclick = start;
$("test").onclick = async () => {
  if (!running) { context = new AudioContext(); await context.resume(); }
  vehicleBeep();
};

// Hold for one second, so sweat or an armband does not stop it by accident.
const endHold = () => { clearTimeout(holdTimer); $("stop").classList.remove("holding"); };
$("stop").onpointerdown = () => {
  $("stop").classList.add("holding");
  holdTimer = setTimeout(() => { endHold(); stop(); }, 1000);
};
for (const e of ["pointerup", "pointerleave", "pointercancel"]) $("stop").addEventListener(e, endHold);
$("stop").oncontextmenu = (e) => e.preventDefault();

$("save").onclick = () => {
  const rows = log.map((r) => `${r.time},"${r.class}",${r.score}`);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([["time,detected_class,score", ...rows].join("\n")], { type: "text/csv" }));
  link.download = "vehicle-alert-log.csv";
  link.click();
};
$("clear").onclick = () => {
  if (!confirm("Delete the whole log?")) return;
  log = [];
  localStorage.removeItem(LOG_KEY);
  showLog();
};

showLog();
$("start").disabled = true;
config = await (await fetch("config.json")).json();
$("cooldown").value = String(config.cooldown_seconds);
$("start").disabled = false;
navigator.serviceWorker?.register("sw.js").catch(() => {});
