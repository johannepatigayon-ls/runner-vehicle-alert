// Draws the sound ring and the moving wave. It only shows things. It never touches the sound.
const NS = "http://www.w3.org/2000/svg";
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const mix = (a, b, t) => `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * t)).join()})`;
const BLUE = [47, 164, 220], TEAL = [0, 229, 163];

function add(svg, tag, props) {
  const el = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(props)) el.setAttribute(name, value);
  svg.append(el);
}

// Ticks around a circle. "half" lights only the right side, like a gauge that turns.
export function drawRing(svg, half) {
  const count = 160, from = half ? 117 : 113;
  for (let i = 0; i < count; i++) {
    const a = 2 * Math.PI * i / count, x = Math.sin(a), y = -Math.cos(a), lit = !half || i <= count / 2;
    const peak = Math.abs(Math.cos(4 * a)) ** 5, small = Math.abs(Math.sin(11 * a + 1));
    let size = half ? 9 + 7 * peak + 5 * small : 6 + 20 * peak + 6 * small;
    if (half && i % (count / 2) === 0) size = 28;
    if (!lit) size *= 0.7;
    add(svg, "path", {
      d: `M${150 + from * x} ${150 + from * y}L${150 + (from + size) * x} ${150 + (from + size) * y}`,
      stroke: lit ? mix(BLUE, TEAL, Math.min(1, (x + 1) / 1.5)) : "#4a596b", "stroke-width": 2.4,
    });
  }
  if (half) add(svg, "path", { d: "M150 40A110 110 0 0 1 150 260", stroke: "#00e5a3", "stroke-width": 3.5 });
  else for (const [r, w] of [[108.5, 3.5], [102.5, 1.2]]) add(svg, "circle", { cx: 150, cy: 150, r, stroke: "url(#teal)", "stroke-width": w });
}

// The wave under the ring. Its height follows the real sound level.
let level = 0, shown = 0, timer = 0, phase = 0;
export const setLevel = (value) => { level = value; };

export function startWave(canvas) {
  stopWave();
  const pen = canvas.getContext("2d");
  const draw = () => {
    const sharp = Math.min(3, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== Math.round(w * sharp)) { canvas.width = Math.round(w * sharp); canvas.height = Math.round(h * sharp); }
    pen.setTransform(sharp, 0, 0, sharp, 0, 0);
    pen.clearRect(0, 0, w, h);
    shown += (level - shown) * 0.25;
    if (!calm.matches) phase += 0.09;
    const tall = (0.30 + 0.70 * Math.min(1, shown * 2)) * h * 0.46;
    const at = (x, k, p) => tall * Math.sin(Math.PI * x / w) ** 2 * Math.sin(x / w * k + p);
    const line = (k, p, size, color, fill) => {
      pen.beginPath();
      for (let x = 0; x <= w; x += 4) pen.lineTo(x, h / 2 + at(x, k, p) * size);
      if (fill) { for (let x = w; x >= 0; x -= 4) pen.lineTo(x, h / 2 - at(x, k, p) * size); pen.fillStyle = fill; pen.fill(); }
      pen.strokeStyle = color; pen.lineWidth = 2; pen.stroke();
    };
    line(13, -phase * 0.7, 0.75, "#9d6bff", "rgba(157,107,255,.14)");
    line(9, phase * 0.8 + 2, 0.55, "#2fa4dc");
    line(17, phase, 1, "#00e5a3", "rgba(0,229,163,.16)");
    pen.fillStyle = "#00e5a3";
    pen.fillRect(0, h / 2 - 1, w, 2);
    for (const [place, k, p, size, color] of [[0.28, 13, -phase * 0.7, 0.75, "#9d6bff"], [0.42, 17, phase, 1, "#00e5a3"], [0.66, 17, phase, 1, "#00e5a3"], [0.76, 13, -phase * 0.7, 0.75, "#9d6bff"]]) {
      pen.beginPath(); pen.arc(place * w, h / 2 + at(place * w, k, p) * size, 4, 0, 7); pen.fillStyle = color; pen.fill();
    }
  };
  draw();
  timer = setInterval(draw, 60);     // slow enough to save battery
}
export function stopWave() { clearInterval(timer); level = shown = 0; }
