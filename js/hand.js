// The hands: an open hand that strokes and a closed hand that holds the tail.
// Each is a photo on a grid split at the wrist, so the hand and the forearm
// can turn separately (the arm always comes from a shoulder below the
// screen) and the fingers can flex, spread and trail behind the movement.
import { Mesh, gridIndices } from './gl.js';
import { smoothstep, approach } from './util.js';

// Photo landmarks in image pixels (both photos have the arm pointing down).
export const OPEN = {
  src: 'img/hands/open.webp', width: 494, height: 2890,
  anchor: [280, 275],             // where the hand rests on the coat (under the knuckles)
  wrist: [250, 600],
  knuckles: 290,                  // fingers are above this row
  tips: [[206, 70], [266, 60], [322, 108], [381, 196], [64, 222]],
  weights: [.14, .19, .18, .1, .065], palmWeight: .325,
  span: 275,                      // knuckle width in pixels
  cuff: 640,                      // top of the sleeve
  sleeve: .74,                    // the knitted sleeve is drawn a little slimmer
  tilt: -.52,                     // resting hand angle (fingers to the upper left)
};
export const GRIP = {
  src: 'img/hands/grip.webp', width: 431, height: 2592,
  anchor: [222, 150],             // where the tail runs through the fist
  wrist: [205, 455],
  knuckles: 0,
  span: 300,
  cuff: 490,
  sleeve: .72,
  tilt: 0,
};

const COLS = 14;

function rowsFor(spec) {
  // dense rows over the hand, sparse along the sleeve
  const rows = [];
  for (let y = 0; y < spec.wrist[1] + 120; y += 24) rows.push(y);
  for (let y = rows.at(-1) + 60; y < spec.height; y += 90) rows.push(y);
  rows.push(spec.height);
  return rows;
}

export class Hand {
  constructor(renderer, spec, image) {
    this.spec = spec; this.image = image;
    this.texture = renderer.image(image);
    this.rows = rowsFor(spec);
    const c = document.createElement('canvas'); c.width = 64; c.height = Math.round(64 * spec.height / spec.width);
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(image, 0, 0, c.width, c.height);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const filled = (x0, y0, x1, y1) => {
      const sx = c.width / spec.width, sy = c.height / spec.height;
      for (let y = Math.max(0, Math.floor(y0 * sy) - 1); y <= Math.min(c.height - 1, Math.ceil(y1 * sy) + 1); y++)
        for (let x = Math.max(0, Math.floor(x0 * sx) - 1); x <= Math.min(c.width - 1, Math.ceil(x1 * sx) + 1); x++)
          if (px[4 * (y * c.width + x) + 3] > 2) return true;
      return false;
    };
    const R = this.rows.length - 1;
    this.mesh = new Mesh(renderer.gl, (COLS + 1) * (R + 1), gridIndices(COLS, R, (col, row) =>
      filled(col * spec.width / COLS, this.rows[row], (col + 1) * spec.width / COLS, this.rows[row + 1])));
    this.pose = { x: 0, y: 0, scale: 1, hand: 0, arm: 0, curl: 0, spread: 0, slipX: 0, slipY: 0 };
  }

  // Map an image point to the screen using the current pose.
  place(ix, iy, out = [0, 0]) {
    const s = this.spec, p = this.pose;
    let dx = ix - s.wrist[0], dy = iy - s.wrist[1];
    // fingers: curl shortens them toward the knuckles, spread fans them out,
    // slip lets the tips lag behind the movement
    if (iy < s.knuckles) {
      const f = (s.knuckles - iy) / s.knuckles;
      dy += (s.knuckles - iy) * p.curl * .3 * f;
      dx += (ix - s.anchor[0]) * p.spread * f;
      dx += p.slipX * f * f; dy += p.slipY * f * f;
    }
    if (s.sleeve) dx *= 1 - (1 - s.sleeve) * smoothstep(s.cuff - 30, s.cuff + 60, iy);
    const k = smoothstep(s.wrist[1] - 50, s.wrist[1] + 70, iy);   // 0 hand, 1 forearm
    const a = p.hand + (p.arm - p.hand) * k;
    const c = Math.cos(a), sn = Math.sin(a);
    out[0] = p.x + (c * dx - sn * dy) * p.scale;
    out[1] = p.y + (sn * dx + c * dy) * p.scale;
    return out;
  }

  // Position so that image point `pin` lands on (x, y).
  pin(x, y, pin = this.spec.anchor) {
    this.pose.x = 0; this.pose.y = 0;
    const q = this.place(pin[0], pin[1]);
    this.pose.x = x - q[0]; this.pose.y = y - q[1];
  }

  build() {
    const s = this.spec, d = this.mesh.data, q = [0, 0];
    let k = 0;
    for (let r = 0; r < this.rows.length; r++) {
      const iy = this.rows[r];
      for (let c = 0; c <= COLS; c++) {
        const ix = c * s.width / COLS;
        this.place(ix, iy, q);
        d[k] = q[0]; d[k + 1] = q[1]; d[k + 2] = ix / s.width; d[k + 3] = iy / s.height; d[k + 4] = 0; d[k + 5] = 0;
        k += 6;
      }
    }
    this.mesh.upload();
  }

  // Contact points (screen px) for the fingers and palm.
  pads() {
    const s = this.spec, out = [];
    s.tips.forEach(([x, y], i) => {
      // a little behind each fingertip, where the finger pad touches
      const px = x + (s.anchor[0] - x) * .22, py = y + (s.anchor[1] - y) * .22;
      const q = this.place(px, py);
      out.push({ x: q[0], y: q[1], weight: s.weights[i] });
    });
    const q = this.place(...s.anchor);
    out.push({ x: q[0], y: q[1], weight: s.palmWeight, palm: true });
    return out;
  }

  // What the renderer needs to draw this hand.
  layer(alpha = 1) { return { mesh: this.mesh, image: this.texture, alpha }; }
}

export { approach };
