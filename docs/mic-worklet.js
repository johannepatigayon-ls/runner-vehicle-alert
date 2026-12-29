// Passes mic sound to app.js in small pieces. Nothing is stored.
class MicTap extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(2048); this.used = 0; }
  process(inputs) {
    const sound = inputs[0][0];
    if (sound) {
      this.buffer.set(sound, this.used);
      this.used += sound.length;
      if (this.used >= this.buffer.length) {
        this.port.postMessage(this.buffer.slice());
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("mic-tap", MicTap);
