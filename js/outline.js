// Where the rat is: an alpha mask of the resting photo plus, for every point
// outside it, the nearest point on the fur and how far away it is. Used to
// decide whether the hand is on the rat and where it should settle.

const ASPECT = 935 / 1517;

export class Outline {
  constructor(pixels, width, height, threshold = 48) {
    // Work on a reduced grid; 4 px of photo per cell is plenty for hit tests.
    const cell = 4;
    const W = this.w = Math.ceil(width / cell), H = this.h = Math.ceil(height / cell);
    const inside = this.inside = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const px = Math.min(width - 1, x * cell + 2), py = Math.min(height - 1, y * cell + 2);
      inside[y * W + x] = pixels[4 * (py * width + px) + 3] >= threshold ? 1 : 0;
    }
    // Nearest inside cell for each cell, by two raster sweeps (8 neighbours).
    const nearX = this.nearX = new Int16Array(W * H).fill(-1);
    const nearY = this.nearY = new Int16Array(W * H).fill(-1);
    const dist = new Float32Array(W * H).fill(1e9);
    for (let i = 0; i < W * H; i++) if (inside[i]) { nearX[i] = i % W; nearY[i] = (i / W) | 0; dist[i] = 0; }
    const relax = (x, y, nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) return;
      const j = ny * W + nx; if (nearX[j] < 0) return;
      const i = y * W + x;
      const dx = x - nearX[j], dy = y - nearY[j];
      const d = dx * dx + dy * dy;
      if (d < dist[i]) { dist[i] = d; nearX[i] = nearX[j]; nearY[i] = nearY[j]; }
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      relax(x, y, x - 1, y); relax(x, y, x, y - 1); relax(x, y, x - 1, y - 1); relax(x, y, x + 1, y - 1);
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      relax(x, y, x + 1, y); relax(x, y, x, y + 1); relax(x, y, x + 1, y + 1); relax(x, y, x - 1, y + 1);
    }
    // Vertical extent of the coat per column, for spine/edge queries.
    this.top = new Float32Array(W).fill(-1); this.bottom = new Float32Array(W).fill(-1);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) if (inside[y * W + x]) { if (this.top[x] < 0) this.top[x] = y; this.bottom[x] = y; }
    }
  }

  cellOf(u, v) {
    const x = Math.floor(u * this.w), y = Math.floor(v * this.h);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return -1;
    return y * this.w + x;
  }

  contains(u, v) {
    const i = this.cellOf(u, v);
    return i >= 0 && this.inside[i] === 1;
  }

  // Nearest point on the coat in normalised photo coordinates, with the
  // distance measured in photo widths. Points off the grid are clamped first.
  nearest(u, v) {
    const cu = Math.min(.9999, Math.max(0, u)), cv = Math.min(.9999, Math.max(0, v));
    const i = this.cellOf(cu, cv);
    if (i < 0 || this.nearX[i] < 0) return null;
    const nu = (this.nearX[i] + .5) / this.w, nv = (this.nearY[i] + .5) / this.h;
    const dx = u - nu, dy = (v - nv) * ASPECT;
    const d = Math.hypot(dx, dy);
    return { u: nu, v: nv, distance: d, nx: d ? dx / d : 0, ny: d ? dy / d : 0 };
  }

  // Top and bottom fur edge (normalised v) for a column, or null.
  span(u) {
    const x = Math.floor(Math.min(.9999, Math.max(0, u)) * this.w);
    if (this.top[x] < 0) return null;
    return { top: this.top[x] / this.h, bottom: (this.bottom[x] + 1) / this.h };
  }
}
