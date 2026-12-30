// Plays the beeps.
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// Some iPhone sound calls never answer when the phone is busy, so never wait forever.
export const atMost = (ms, promise) => Promise.race([promise, wait(ms)]);

const SOUNDS = {
  silence: [],
  vehicle: [1000, 1500, 1000],
  warning: [500, 350, 250],   // low tones = not listening
};
const NOTE = 0.17, LEAD = 0.25, RATE = 44100;

// Volume 1 to 10. Each step is 3 dB, which is a change that people can hear.
export const gainOf = (volume) => 10 ** ((volume - 10) * 3 / 20);

// Makes the sound. It starts with a short silence, because headset adapters can cut
// the first moment of a sound. The second tone (3 x hz) makes it easier to hear outside.
function makeSound(name, volume) {
  const notes = SOUNDS[name];
  const seconds = notes.length ? LEAD + notes.length * NOTE + 0.1 : 1;
  const sound = new Float32Array(Math.round(seconds * RATE));
  notes.forEach((hz, n) => {
    const first = Math.round((LEAD + n * NOTE) * RATE), size = Math.round(0.15 * RATE), fade = 0.01 * RATE;
    for (let i = 0; i < size; i++) {
      const edge = Math.min(1, i / fade, (size - i) / fade), turn = 2 * Math.PI * hz * i / RATE;
      sound[first + i] = (Math.sin(turn) + Math.sin(3 * turn) / 3) * edge * gainOf(volume);
    }
  });
  return sound;
}

function makeWav(name, volume) {
  const sound = makeSound(name, volume), count = sound.length;
  const data = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (at, s) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); data.setUint32(4, 36 + count * 2, true); text(8, "WAVEfmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, RATE, true); data.setUint32(28, RATE * 2, true);
  data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  text(36, "data"); data.setUint32(40, count * 2, true);
  sound.forEach((x, i) => data.setInt16(44 + i * 2, x * 32000, true));
  return URL.createObjectURL(new Blob([data], { type: "audio/wav" }));
}

// A normal audio player. Unlike Web Audio, it tells us when the sound has really ended.
export class Player {
  constructor() { this.audio = new Audio(); this.files = {}; this.busy = false; }

  load(name, volume) {
    this.audio.dataset.sound = name;
    this.audio.src = this.files[name + volume] ||= makeWav(name, volume);
    this.audio.loop = name === "silence";
  }
  // Safari only lets us play later if the first play happens inside a tap.
  // It must never replace a beep that is still playing.
  silence() {
    if (this.busy) return;
    this.load("silence", 1);
    this.audio.play().catch(() => {});
  }
  // Returns true only when the whole sound was played.
  async play(name, volume) {
    this.busy = true;
    try {
      for (let attempt = 0; attempt < 2 && this.busy; attempt++) {
        this.load(name, volume);
        const started = await atMost(1500, this.audio.play().then(() => true, () => false));
        // Look at the player itself, because a phone can lose the "ended" event.
        for (let i = 0; started && this.busy && i < 60 && !this.audio.ended; i++) await wait(30);
        if (started && this.audio.ended) return true;
        if (this.audio.currentTime > LEAD) return false;   // partly heard, so do not repeat it
      }
      return false;
    } finally { this.busy = false; }
  }
  stop() { this.busy = false; this.audio.pause(); }
}

// Plays through a chosen output while the mic stays on. This is newer in Safari and may not
// work on every iPhone. It uses two tracks because Safari 27.2 ignores the choice with one.
export class ChosenOutput {
  constructor(context) {
    this.context = context;
    this.outs = [context.createMediaStreamDestination(), context.createMediaStreamDestination()];
    this.audio = new Audio();
    this.audio.dataset.sound = "silence";
    this.audio.srcObject = new MediaStream(this.outs.flatMap((o) => o.stream.getAudioTracks()));
  }
  // Must be called inside a tap.
  async use(deviceId) {
    await this.audio.setSinkId(deviceId);
    await atMost(2000, this.audio.play());
  }
  async play(name, volume) {
    if (this.context.state !== "running" || this.audio.paused) return false;
    const sound = makeSound(name, volume).map((x) => x / 2);   // two tracks are added together
    const file = this.context.createBuffer(1, sound.length, RATE), tone = this.context.createBufferSource();
    file.copyToChannel(sound, 0);
    tone.buffer = file;
    this.outs.forEach((o) => tone.connect(o));
    tone.start();
    await wait(file.duration * 1000 + 200);
    return this.context.state === "running";
  }
  stop() { this.audio.pause(); this.audio.srcObject = null; }
}
