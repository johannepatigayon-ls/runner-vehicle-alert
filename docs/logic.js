// Decides when to alert. detector.py (AlertLogic) follows the same rules.
export class AlertLogic {
  constructor(config, changes = {}) {
    this.config = { ...config, ...changes };
    this.recent = [];
    this.lastAlert = null;
  }

  change(changes) { Object.assign(this.config, changes); }

  // scores: { "Car": 0.4, ... }, now: seconds
  update(scores, loudness, now) {
    const c = this.config;
    let name = "", best = -1, score = 0;
    for (const label of c.watched_classes) {
      score += scores[label];
      if (scores[label] > best) { name = label; best = scores[label]; }
    }
    score = Math.min(1, score);
    const hit = score >= c.threshold && loudness >= c.min_loudness;
    this.recent = [...this.recent, hit].slice(-c.hits_window);
    const cooling = this.lastAlert !== null && now - this.lastAlert < c.cooldown_seconds;
    const alert = hit && this.recent.filter(Boolean).length >= c.hits_needed && !cooling;
    if (alert) this.lastAlert = now;
    return { alert, name, score };
  }
}

export function loudnessOf(sound) {
  let sum = 0;
  for (const x of sound) sum += x * x;
  return Math.sqrt(sum / sound.length);
}

// Makes quiet sound louder, because YAMNet misses quiet vehicles. The boost has a limit.
export function boost(sound, config) {
  const gain = Math.min(config.max_boost, config.target_loudness / Math.max(loudnessOf(sound), 1e-6));
  return sound.map((x) => Math.max(-1, Math.min(1, x * gain)));
}

// Changes sound from the phone's rate (usually 48000) to the 16000 that YAMNet needs.
const kernels = new Map();   // filter weights are reused, which saves battery

function kernelFor(step, fraction) {
  const key = `${step}|${fraction.toFixed(6)}`;
  if (!kernels.has(key)) {
    const cut = 0.95 / step, reach = Math.ceil(16 * step);
    const weights = new Float32Array(2 * reach + 1);
    for (let k = -reach; k <= reach; k++) {
      const x = k - fraction, a = Math.PI * x * cut;
      if (Math.abs(x) < reach) {
        weights[k + reach] = (x === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos(Math.PI * x / reach));
      }
    }
    kernels.set(key, { reach, weights });
  }
  return kernels.get(key);
}

export function resample(input, fromRate, size, toRate = 16000) {
  if (fromRate === toRate) return input.slice(0, size);
  const step = fromRate / toRate;
  const out = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const center = Math.floor(i * step + 1e-9);
    const { reach, weights } = kernelFor(step, Math.max(0, i * step - center));
    const from = Math.max(0, center - reach), to = Math.min(input.length - 1, center + reach);
    let sum = 0, total = 0;
    for (let j = from; j <= to; j++) {
      const weight = weights[j - center + reach];
      sum += input[j] * weight;
      total += weight;
    }
    out[i] = sum / (total || 1);
  }
  return out;
}

// Names the iPhone gives to its own microphone.
export const isPhoneMic = (label) => /iphone|ipad|built-?in/i.test(label);

// Returns the headset mic to switch to, or null when the current mic is already fine.
// Safari often starts with the iPhone mic, and that also sends the beep to the speaker.
export function headsetToUse(mics, currentLabel) {
  if (!isPhoneMic(currentLabel)) return null;
  return mics.find((d) => d.label && !isPhoneMic(d.label)) || null;
}
