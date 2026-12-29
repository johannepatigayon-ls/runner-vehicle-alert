import { AlertLogic, boost, headsetToUse, isPhoneMic, loudnessOf, resample } from "./logic.js?v=6";
import { AudioClassifier } from "./vendor/mediapipe-1.1.1/audio_bundle.mjs";

const VERSION = "6";   // also change ?v= below, in index.html and in sw.js
const $ = (id) => document.getElementById(id);
const MODEL_SIZE = 15600;   // YAMNet input: 0.975 seconds at 16000 Hz
const LOG_KEY = "vehicle-alert-log";

let config, classifier, logic;
let context, stream, source, tap, wakeLock, watchdog;
let buffer = new Float32Array(0);
let running = false, lastSound = 0, alertTimer, holdTimer;
let recovering = false;   // true while the mic is being opened again
let pickedMic = "", knownMics = "", micName = "";
let headsetOut = false, lastBeep = "none yet";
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
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const isIPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);

// Tells the iPhone what we are doing: "playback" or "play-and-record".
function setSession(type) {
  if (navigator.audioSession) navigator.audioSession.type = type;
}

async function beep(notes) {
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
  await wait(notes.length * 170 + 60);
}

// While its own mic is open, an iPhone sends all sound to its speaker, even with a headset
// plugged in (https://bugs.webkit.org/show_bug.cgi?id=337594). Closing the mic brings the
// sound back to the headset. So we close the mic, beep, then open the mic again.
const pausesMic = () => isIPhone && isPhoneMic(micName) && headsetOut;

async function outputs() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audiooutput");
}
const isPhoneSpeaker = (label) => /speaker|receiver/i.test(label);

// Waits until the iPhone says that sound no longer goes to its speaker.
async function leaveSpeaker() {
  const began = performance.now();
  let label = "";
  for (const type of ["playback", "auto"]) {
    await context.suspend();
    setSession(type);
    await context.resume();
    for (let i = 0; i < 12; i++) {
      await wait(100);
      const all = await outputs();
      label = (all.find((d) => d.deviceId === "default") || all[0])?.label || "";
      if (label && !isPhoneSpeaker(label)) {
        await wait(100);
        return `${label} after ${Math.round(performance.now() - began)} ms (${type})`;
      }
      if (!label && i > 5) return "not known";   // this phone does not tell us
    }
  }
  return `${label} (did not leave the speaker)`;
}

const reasonOf = (e) => e.name === "NotAllowedError"
  ? "Safari blocked the mic. Hold Stop, then start again and allow the mic." : e.message;

async function soundBeep(notes) {
  if (!running || recovering) return beep(notes);
  if (!pausesMic()) { lastBeep = "mic stayed on"; return beep(notes); }
  recovering = true;
  try {
    closeMic();
    lastBeep = await leaveSpeaker();
    if (running) await beep(notes);
    if (running) await openMic();
    lastSound = performance.now();
  } catch (e) {
    failed(reasonOf(e));
  }
  if (!running) { closeMic(); setSession("auto"); }   // Stop was pressed during the beep
  recovering = false;
}
const vehicleBeep = () => soundBeep([1000, 1500, 1000]);
const stoppedBeep = () => beep([500, 350, 250]);   // low tones = not listening

// ---- Detection ----
function onSound(piece) {
  if (!running) return;
  lastSound = performance.now();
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
  alertTimer = setTimeout(() => running && showListening(), 2000);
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

async function openMic() {
  closeMic();
  setSession("play-and-record");
  try {
    stream = await askForMic(pickedMic);
  } catch (e) {
    if (!pickedMic || e.name === "NotAllowedError") throw e;
    pickedMic = "";                       // the picked mic was unplugged
    stream = await askForMic("");
  }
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
  headsetOut = !outs.length || outs.some((d) => d.deviceId !== "default" && !isPhoneSpeaker(d.label));
  showMic(mics);
}

function showMic(mics) {
  const phone = isPhoneMic(micName);
  $("micNow").className = phone ? "phone" : "headset";
  $("micTitle").textContent = phone ? "USING IPHONE MIC" : "USING HEADSET OR OTHER MIC";
  $("micName").textContent = phone && mics.length < 2
    ? `${micName}. ${
      !headsetOut ? "No headset found, so the beep uses the speaker."
      : lastBeep.includes("did not leave") ? "The last beep was still on the speaker."
      : "The mic pauses so the beep can go to your headset."}` : micName;
  $("micNow").hidden = false;
  showSoundInfo();
}

// Helps to find sound problems from a screenshot.
async function showSoundInfo() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const names = (kind) => devices.filter((d) => d.kind === kind).map((d) => d.label || "no name").join(", ") || "none";
  $("soundInfo").textContent = [
    `Mic in use: ${micName}`, `Mics found: ${names("audioinput")}`, `Outputs found: ${names("audiooutput")}`,
    `Beep method: ${pausesMic() ? "pause mic" : "keep mic on"}`, `Last beep: ${lastBeep}`, `Sound mode: ${navigator.audioSession?.type || "not available"}`,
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
  show("off", "STARTING", "Loading the sound model...");
  try {
    if (context && context.state !== "closed") await context.close();   // left over from Test beep
    context = new AudioContext();
    await context.resume();
    await context.audioWorklet.addModule(`mic-worklet.js?v=${VERSION}`);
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
  stoppedBeep();
  show("error", "NOT LISTENING", reason);
}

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
  } catch (e) { failed(reasonOf(e)); }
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
$("mic").onchange = () => {
  pickedMic = $("mic").value;
  if (running) openMic().catch((e) => failed(reasonOf(e)));
};
// Headset plugged in or pulled out: open the mic again so the phone uses the new one.
navigator.mediaDevices?.addEventListener("devicechange", async () => {
  if (!running || recovering || idsOf(await listMics()) === knownMics) return;
  recovering = true;
  try { await context.resume(); await openMic(); showListening(); } catch (e) { failed(reasonOf(e)); }
  recovering = false;
});
$("start").onclick = start;
$("test").onclick = async () => {
  if (!context || context.state === "closed") context = new AudioContext();
  await context.resume();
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
