// Listens to the mic, finds vehicles and beeps. It knows nothing about the screens.
import { AlertLogic, boost, headsetToUse, isPhoneMic, loudnessOf, resample } from "./logic.js?v=10";
import { atMost, ChosenOutput, Player, wait } from "./sound.js?v=10";
import { AudioClassifier } from "./vendor/mediapipe-1.1.1/audio_bundle.mjs";

export const VERSION = "10";   // also change ?v= above, in app.js, in index.html and in sw.js
const MODEL_SIZE = 15600;     // YAMNet input: 0.975 seconds at 16000 Hz
const PAUSED_GAP = 4;         // with a mic pause, beeps cannot come faster than this (seconds)

// app.js fills these in to hear what happens here.
export const on = { state() {}, level() {}, alert() {}, changed() {} };

let config, settings;         // settings() gives { sensitivity, seconds, volume, method }
let classifier, logic;
let context, stream, source, tap, wakeLock, watchdog, alertTimer;
let buffer = new Float32Array(0);
let running = false, detecting = false, lastSound = 0, alertUntil = 0;
let recovering = false;       // true while the mic is closed or being opened again
let pickedMic = "", mics = [], micId = "", micName = "", screenOn = false;
let headsetOut = null;        // the headset, if the phone lists one as an output
let chosen;                   // used by method "stay"
let steps = [], reopened = 0, micTurn = 0, startTurn = 0, played = 0, unplayed = 0;
const player = new Player();

export async function setUp(getSettings) {
  settings = getSettings;
  config = await (await fetch(`config.json?v=${VERSION}`)).json();
}

// Read only, for the settings screen.
export const thresholdNow = () => limits().threshold;

const show = (kind, title, detail) => on.state({ kind, title, detail });
const showListening = () => show("on", "Listening", "Extra warning only. Look around.");

export const now = () => ({
  running, detecting, screenOn, mics, micId, micName,
  hearing: running && !recovering && !document.hidden && performance.now() - lastSound < 2500,
  pausing: ["short", "long"].includes(methodNow()),
  headsetProblem: headsetProblem(), hasHeadset: headsetOut !== null, phoneMic: isPhoneMic(micName),
});

// ---- Sound out ----
const isIPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);
const reasonOf = (e) => e.name === "NotAllowedError"
  ? "The phone blocked the mic. Stop, then start again and allow the mic." : e.message;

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
function methodNow() {
  const { method } = settings();
  return !headsetProblem() ? "direct" : method === "stay" && !chosen ? "short" : method;
}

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

// One sound at a time. Each call gives back true if the whole sound was played.
let queue = Promise.resolve(), waitingTest = null;
const playSound = (name) => (queue = queue.then(() => playNow(name)).catch(() => false));

async function playNow(name) {
  const began = performance.now();
  const step = (text) => steps.push(`${Math.round(performance.now() - began)} ms ${text}`);
  const { volume } = settings();
  // If the mic is just being repaired, wait for it. The beep is late then, but not lost.
  for (let i = 0; i < 60 && recovering && running && name !== "warning"; i++) await wait(100);
  const way = methodNow();
  steps = [`${name}, volume ${volume}, method ${way}`];
  let ok = false;
  // A warning means the mic is broken, so it always goes the safe way, with the mic closed.
  if (!running || way === "direct" || (way === "stay" && name !== "warning")) {
    ok = await (running && way === "stay" ? chosen : player).play(name, volume);
    step(`beep ${ok ? "ended" : "failed"} on ${await outputNow() || "unknown"}`);
    if (!ok && way === "stay" && running) { chosen?.stop(); chosen = undefined; return playNow(name); }
    return count(ok);
  }
  recovering = true;
  const extra = way === "long" ? 1000 : 0;
  let problem;
  try {
    if (performance.now() >= alertUntil) show("off", "Mic paused", "Playing the beep in your headset...");
    closeMic();
    await atMost(500, context.suspend());
    step("mic off");
    await leaveSpeaker();
    await wait(extra);
    step(`sound on ${await outputNow() || "unknown"}`);
    if (running) ok = await player.play(name, volume);
    step(`beep ${ok ? "ended" : "failed"} on ${await outputNow() || "unknown"}`);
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
  return count(ok);
}

function count(ok) {
  if (ok) played++; else if (running) unplayed++;   // Stop also cuts a beep, and that is fine
  on.changed();
  return ok;
}

// Must be called inside a tap. Extra taps join the test beep that is already on its way.
export function testBeep() {
  player.silence();
  return waitingTest ||= playSound("vehicle").finally(() => { waitingTest = null; });
}

// ---- Detection ----
function onSound(piece) {
  // An interrupted iPhone mic sends pure zeros. That does not count as sound.
  if (loudnessOf(piece) > 0) lastSound = performance.now();
  if (!running || recovering) return;
  on.level(Math.min(1, Math.sqrt(loudnessOf(piece) * 4)));
  if (!detecting) return;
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
  logic.change(limits());                 // settings can change during a run
  const result = logic.update(scores, loudnessOf(window), performance.now() / 1000);
  if (result.alert) onAlert(result);
}

function limits() {
  const { sensitivity, seconds } = settings();
  return {
    threshold: config.threshold * { high: 0.7, normal: 1, low: 1.5 }[sensitivity],
    cooldown_seconds: now().pausing ? Math.max(PAUSED_GAP, seconds) : seconds,
  };
}

function onAlert({ name, score }) {
  alertUntil = performance.now() + 2000;
  playSound("vehicle").then((ok) => {
    if (!ok && running) show("error", "BEEP FAILED", "A vehicle was heard, but the beep did not play. Look around.");
  });
  show("alert", "VEHICLE NEARBY", `Sounds like: ${name}`);
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => {
    if (!running) return;
    if (recovering) show("off", "Mic paused", "Turning the mic back on...");
    else showListening();
  }, 2000);
  on.alert({ time: new Date().toISOString(), class: name, score: Number(score.toFixed(3)), mic: micName });
}

// ---- Mic ----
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
const idsOf = (list) => list.map((d) => d.deviceId).sort().join();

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
  mics = await listMics();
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
  micId = track.getSettings().deviceId;
  micName = track.label || "Unknown mic";
  const outs = await outputs();
  // If the phone lists no outputs, act as if there is a headset.
  headsetOut = outs.length ? outs.find((d) => d.deviceId !== "default" && !isPhoneSpeaker(d.label)) || null : {};
  on.changed();
}

async function repair(quiet) {
  recovering = true;
  let problem;
  if (!quiet) show("off", "Reconnecting", "No sound from the mic. Trying again...");
  try { await listenAgain(); } catch (e) { problem = e; }
  recovering = false;
  if (problem) failed(reasonOf(problem)); else if (running) showListening();
}

export function pickMic(id) {
  pickedMic = id;
  if (running && !recovering) repair(true);
}

// Sends sound to the headset while the mic stays on. Safari allows this only after a tap.
async function chooseHeadset() {
  const next = chosen || new ChosenOutput(context);
  chosen = undefined;                     // if this fails, method "short" is used
  try { await next.use(headsetOut.deviceId); } catch (e) { next.stop(); throw e; }
  chosen = next;
}

// Call this inside a tap, after changing the method in the settings.
// Gives back false when this phone does not allow the method.
export async function useMethod() {
  if (!running || settings().method !== "stay" || !headsetProblem()) return true;
  try { await chooseHeadset(); return true; } catch { return false; }
}

// ---- Start and stop ----
async function keepScreenOn() {
  try { wakeLock = await navigator.wakeLock.request("screen"); screenOn = true; }
  catch { screenOn = false; }
  on.changed();
}

// Must be called inside a tap. With detect = false it only opens the mic, for the sound check.
export async function start(detect = true) {
  player.silence();                       // must be first, while the tap still counts
  const turn = ++startTurn;
  show("off", "Starting", detect ? "Loading the sound model..." : "Turning on the mic...");
  try {
    await atMost(1500, queue);            // let an old beep finish first
    player.silence();
    await newContext();
    if (detect && !classifier) await loadModel();
    if (turn !== startTurn) return false; // Stop was pressed while loading
    logic = new AlertLogic(config);
    detecting = detect;
    running = recovering = true;          // no alerts yet
    played = unplayed = 0;
    await listenAgain();
    if (turn !== startTurn) return false;
    await useMethod();
    recovering = false;
    await keepScreenOn();
    watchdog = setInterval(checkSound, 1000);
    showListening();
    if (detect) playSound("vehicle");
    return true;
  } catch (e) {
    if (turn !== startTurn) return false;
    await stop();
    show("error", "Could not start", e.name === "NotAllowedError"
      ? "The microphone is blocked. Allow it for this page in your browser settings, then try again." : e.message);
    return false;
  }
}

export async function stop() {
  running = recovering = detecting = false;
  micTurn++;
  startTurn++;
  player.stop();
  chosen?.stop();
  chosen = undefined;
  clearInterval(watchdog);
  clearTimeout(alertTimer);
  alertUntil = 0;
  closeMic();
  await wakeLock?.release().catch(() => {});
  if (context && context.state !== "closed") await atMost(1000, context.close());
  wakeLock = undefined;
  setSession("auto");
}

// Tell the runner when listening breaks. A silent failure would be the worst case.
function failed(reason) {
  if (!running) return;
  clearTimeout(alertTimer);
  if (detecting) playSound("warning");
  show("error", "NOT LISTENING", reason);
}

function checkSound() {
  if (performance.now() - lastSound < 2500 || recovering || document.hidden) return;
  repair();
}

document.addEventListener("visibilitychange", async () => {
  if (!running) return;
  if (document.hidden) return failed("Come back to this page to keep listening.");
  await keepScreenOn();
  await atMost(1000, context.resume());
  if (performance.now() - lastSound < 2500) showListening();   // if not, checkSound repairs it
});

// Headset plugged in or pulled out: open the mic again so the phone uses the new one.
navigator.mediaDevices?.addEventListener("devicechange", async () => {
  if (!running || recovering || idsOf(await listMics()) === idsOf(mics)) return;
  if (!recovering) repair(true);
});

// Helps to find sound problems from a screenshot.
export async function soundInfo() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const names = (kind) => devices.filter((d) => d.kind === kind).map((d) => d.label || "no name").join(", ") || "none";
  const s = settings();
  return [
    `Version: ${VERSION}`, `Mic in use: ${micName || "not started"}`, `Mics found: ${names("audioinput")}`,
    `Outputs found: ${names("audiooutput")}`, `Beep method: ${methodNow()} (picked: ${s.method})`,
    `Settings: volume ${s.volume}, every ${s.seconds} s, ${s.sensitivity}`,
    `Beeps played: ${played}, failed: ${unplayed}`, `Last sound: ${steps.join("; ") || "none yet"}`,
    `Mic restarts: ${reopened}`, `Sound mode: ${navigator.audioSession?.type || "not available"}, ${context?.state}`,
    `Rate: ${context?.sampleRate}`, `Browser: ${navigator.userAgent}`].join("\n");
}
