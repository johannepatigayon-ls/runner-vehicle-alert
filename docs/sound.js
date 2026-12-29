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

// Makes a small WAV file in memory. It starts with a short silence, because
// headset adapters can cut the first moment of a sound.
function makeWav(name, volume) {
  const notes = SOUNDS[name];
  const seconds = notes.length ? LEAD + notes.length * NOTE + 0.1 : 1;
  const count = Math.round(seconds * RATE);
  const data = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (at, s) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); data.setUint32(4, 36 + count * 2, true); text(8, "WAVEfmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, RATE, true); data.setUint32(28, RATE * 2, true);
  data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  text(36, "data"); data.setUint32(40, count * 2, true);
  notes.forEach((hz, n) => {
    const first = Math.round((LEAD + n * NOTE) * RATE), size = Math.round(0.15 * RATE), fade = 0.01 * RATE;
    for (let i = 0; i < size; i++) {
      const edge = Math.min(1, i / fade, (size - i) / fade);
      data.setInt16(44 + (first + i) * 2, Math.sin(2 * Math.PI * hz * i / RATE) * edge * volume * 32000, true);
    }
  });
  return URL.createObjectURL(new Blob([data], { type: "audio/wav" }));
}

// A normal audio player. Unlike Web Audio, it tells us when the sound has really ended.
export class Player {
  constructor() { this.audio = new Audio(); this.files = {}; }

  load(name, volume) {
    this.audio.dataset.sound = name;
    this.audio.src = this.files[name + volume] ||= makeWav(name, volume);
    this.audio.loop = name === "silence";
  }
  // Safari only lets us play later if the first play happens inside a tap.
  silence() {
    this.load("silence", 0);
    return this.audio.play().catch(() => {});
  }
  async play(name, volume) {
    this.load(name, volume);
    await atMost(2000, this.audio.play());
    // Look at the player itself, because a phone can lose the "ended" event.
    for (let i = 0; i < 80 && !this.audio.ended; i++) await wait(30);
  }
  stop() { this.audio.pause(); }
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
    let at = this.context.currentTime + 0.1;
    for (const hz of SOUNDS[name]) {
      const tone = this.context.createOscillator(), gain = this.context.createGain();
      tone.frequency.value = hz;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume / 2, at + 0.01);
      gain.gain.setValueAtTime(volume / 2, at + 0.14);
      gain.gain.linearRampToValueAtTime(0, at + 0.15);
      tone.connect(gain);
      this.outs.forEach((o) => gain.connect(o));
      tone.start(at);
      tone.stop(at + 0.16);
      at += NOTE;
    }
    await wait(SOUNDS[name].length * NOTE * 1000 + 300);
  }
  stop() { this.audio.pause(); this.audio.srcObject = null; }
}
