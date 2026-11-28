// The rat's tail: a chain of short segments laid along the resting curve.
// It can be gripped and drawn out straight, the grip slides toward the tip as
// the hand keeps pulling, and after letting go it waits a moment and then
// curls back (sometimes with a quick swish).
import { clamp, smoothstep, ease, approach, bell } from './util.js';

const ASPECT = 935 / 1517;        // photo height / width
const PHOTO_WIDTH = 1517;          // tail photo pixels per tail-space unit
const SEGMENTS = 28;
const MAX_YAW = Math.PI / 12;      // how far off horizontal a pulled tail may point

// Resting centre line of the tail in photo coordinates (u, v).
export const REST_PATH = [[.725, .49], [.77, .495], [.82, .505], [.87, .525], [.91, .56], [.935, .61], [.94, .665],
  [.925, .715], [.89, .755], [.84, .78], [.78, .795], [.715, .80], [.65, .80], [.59, .795]];

function resample(path) {
  const pts = path.map(([u, v]) => [u, v * ASPECT]);
  const lengths = [0];
  for (let i = 1; i < pts.length; i++) lengths.push(lengths[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = lengths.at(-1), out = [];
  let j = 1;
  for (let i = 0; i <= SEGMENTS; i++) {
    const s = total * i / SEGMENTS;
    while (j < pts.length - 1 && s > lengths[j]) j++;
    const f = (s - lengths[j - 1]) / (lengths[j] - lengths[j - 1]);
    out.push([pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * f, pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * f]);
  }
  return { points: out, total };
}

export class Tail {
  constructor() {
    const { points, total } = resample(REST_PATH);
    this.length = total;
    this.segment = total / SEGMENTS;
    this.root = { x: points[0][0], y: points[0][1] };
    this.restDown = [];
    for (let i = 0; i < SEGMENTS; i++) {
      let a = Math.atan2(points[i + 1][1] - points[i][1], points[i + 1][0] - points[i][0]);
      // keep the curl continuous (no jump at ±π) so poses blend the right way round
      if (i) while (a - this.restDown[i - 1] > Math.PI) a -= 2 * Math.PI;
      if (i) while (a - this.restDown[i - 1] < -Math.PI) a += 2 * Math.PI;
      this.restDown.push(a);
    }
    // A mirrored pose that curls up past the rump instead of down.
    this.restUp = this.restDown.map((a, i) => {
      const k = i / SEGMENTS, bend = smoothstep(.06, .4, k);
      return a + (-a * 2) * bend * .98;
    });
    // Segments next to the body barely bend; the rest is free.
    this.stiffRoot = Array.from({ length: SEGMENTS }, (_, i) => smoothstep(0, .13, i / SEGMENTS));
    this.x = new Float32Array(SEGMENTS + 1); this.y = new Float32Array(SEGMENTS + 1);
    this.width = new Float32Array(SEGMENTS + 1).fill(1);
    this.reset();
  }

  reset() {
    this.up = false;
    this.rest = this.restDown;
    this.angles = this.rest.slice();
    this.grip = null;          // active hold
    this.amount = 0;           // 0..1 how firmly the tail is held (for blending the grip hand)
    this.held = 0;
    this.at = .2;
    this.slide = 0;
    this.released = null;      // pose captured at release while it waits to curl back
    this.releaseAge = 9;
    this.releasePoint = null;
    this.width.fill(1);
    this.layout();
  }

  setPhotoProfile(radii) { this.radii = radii; }

  layout() {
    let x = this.root.x, y = this.root.y;
    for (let i = 0; i <= SEGMENTS; i++) {
      this.x[i] = x; this.y[i] = y;
      if (i < SEGMENTS) { x += Math.cos(this.angles[i]) * this.segment; y += Math.sin(this.angles[i]) * this.segment; }
    }
  }

  // Point at fraction s of the length, in photo coordinates (u, v), with tangent.
  point(s) {
    const t = clamp(s) * SEGMENTS, i = Math.min(SEGMENTS - 1, Math.floor(t)), f = t - i;
    const x = this.x[i] + (this.x[i + 1] - this.x[i]) * f, y = this.y[i] + (this.y[i + 1] - this.y[i]) * f;
    const a = this.angles[i];
    const r = this.radiusAt(s);
    return { u: x, v: y / ASPECT, tx: Math.cos(a), ty: Math.sin(a), at: clamp(s), radius: r * (this.width[i] * (1 - f) + this.width[i + 1] * f) };
  }

  radiusAt(s) {
    if (!this.radii) return .012;
    const t = clamp(s) * (this.radii.length - 1), i = Math.min(this.radii.length - 2, Math.floor(t)), f = t - i;
    return this.radii[i] + (this.radii[i + 1] - this.radii[i]) * f;
  }

  // Closest point of the tail to (u, v); distance in photo widths.
  closest(u, v, from = 0, to = 1) {
    const py = v * ASPECT;
    let best = Infinity, at = 0;
    for (let i = 0; i < SEGMENTS; i++) {
      const s0 = i / SEGMENTS, s1 = (i + 1) / SEGMENTS;
      if (s1 < from || s0 > to) continue;
      const ax = this.x[i], ay = this.y[i], dx = this.x[i + 1] - ax, dy = this.y[i + 1] - ay;
      let f = ((u - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy);
      f = clamp(f, Math.max(0, (from - s0) * SEGMENTS), Math.min(1, (to - s0) * SEGMENTS));
      const d = Math.hypot(u - ax - dx * f, py - ay - dy * f);
      if (d < best) { best = d; at = (i + f) / SEGMENTS; }
    }
    const p = this.point(at);
    p.distance = best;
    return p;
  }

  grab(p, at, fromBody = false) {
    this.released = null; this.releasePoint = null;
    // Taken from the body, the hand keeps whatever height it had above or
    // below the tail instead of yanking the tail to the pointer.
    const q = this.point(at), dy = (p.v - q.v) * ASPECT;
    const keepY = fromBody ? dy - clamp(dy, -q.radius, q.radius) : 0;
    this.grip = {
      startAt: at, startX: q.u, farthestAt: at, farthestX: q.u, keepY,
      pointerX: p.u, pointerY: p.v * ASPECT - keepY, open: 0, yaw: 0, pastTip: false,
      startAngles: this.angles.slice(),
    };
    this.at = at; this.slide = 0;
  }

  drag(p) {
    const g = this.grip; if (!g) return;
    g.pointerX = p.u; g.pointerY = p.v * ASPECT - g.keepY;
  }

  release() {
    if (!this.grip) return;
    this.releasePoint = this.gripPoint();
    this.released = { angles: this.angles.slice(), delay: Math.random() < .1 ? 0 : 1.05 + Math.random() * .55, curl: 0, duration: 0, swish: null };
    this.releaseAge = 0;
    this.grip = null;
  }

  gripPoint() {
    if (!this.grip && this.releasePoint) return this.releasePoint;
    return this.point(this.at);
  }

  slipped() { return !!(this.grip && this.grip.pastTip && this.at > .994); }

  // x of the grip if the chain up to it were laid along `yaw` with opening `open`.
  update(dt) {
    const g = this.grip;
    this.amount = approach(this.amount, g ? 1 : 0, dt, g ? .06 : .075);
    this.releaseAge += dt;
    if (g) this.followHand(dt);
    else this.relax(dt);
    this.layout();
  }

  followHand(dt) {
    const g = this.grip, root = this.root;
    const yaw = clamp(Math.atan2(g.pointerY - root.y, Math.max(.001, g.pointerX - root.x)), -MAX_YAW, MAX_YAW);
    g.yaw = yaw;
    const pull = g.pointerX - g.startX;
    // Opening grows as the hand pulls away from where it took hold.
    const reach = .05 + .075 * (1 - g.startAt);
    g.open = Math.max(g.open, ease(pull / reach));
    if (pull < -.002 && g.farthestAt <= g.startAt + .001) g.open = Math.max(0, g.open - dt * 4);
    // Where along the tail the hand is: slides toward the tip while pulling on,
    // slides back toward the root when the hand returns.
    const straight = this.length * Math.cos(yaw);
    let wanted;
    if (g.pointerX >= g.farthestX) {
      const tipX = root.x + straight;
      wanted = g.open > .98 ? clamp((g.pointerX - root.x) / straight) : g.startAt;
      wanted = Math.max(wanted, g.startAt);
      g.pastTip = g.pointerX > tipX + .028;
      if (g.pastTip) wanted = 1;
      g.farthestX = Math.min(g.pointerX, tipX); g.farthestAt = Math.max(g.farthestAt, wanted);
    } else {
      wanted = clamp(g.farthestAt + (g.pointerX - g.farthestX) / straight, .06, 1);
      g.pastTip = false;
    }
    const before = this.at;
    this.at = approach(this.at, wanted, dt, .03 + .02 * (1 - this.amount));
    this.slide = approach(this.slide, clamp((this.at - before) * this.length / dt, -.9, .9), dt, .06);
    // Pose: segments up to (and a little past) the grip swing round to point at
    // the hand; the rest keep their curl and trail behind.
    const lift = .3 * Math.tanh((g.pointerY - (root.y + Math.sin(yaw) * this.at * this.length)) / .05);
    for (let i = 0; i < SEGMENTS; i++) {
      const k = (i + .5) / SEGMENTS;
      const ahead = smoothstep(0, .44, k - g.farthestAt);
      const weight = g.open * (1 - .94 * ahead) * this.stiffRoot[i];
      const curled = g.startAngles[i];
      const near = bell((k - this.at) / .12);
      const goal = curled + (clamp(yaw + lift * near * .25, -MAX_YAW, MAX_YAW) - curled) * weight;
      const offset = k - this.at;
      const tau = offset < 0 ? .016 : .03 + .06 * smoothstep(0, .3, offset);
      this.angles[i] = approach(this.angles[i], goal, dt, tau);
      const pad = bell((offset + .01 * Math.tanh(this.slide * 4)) / .07);
      const width = 1 - this.amount * (.15 + .08 * this.held) * pad;
      this.width[i] = approach(this.width[i], width, dt, .05);
    }
    this.width[SEGMENTS] = this.width[SEGMENTS - 1];
  }

  relax(dt) {
    this.slide = approach(this.slide, 0, dt, .14);
    for (let i = 0; i <= SEGMENTS; i++) this.width[i] = approach(this.width[i], 1, dt, .1);
    const r = this.released;
    if (!r) return;
    if (!r.duration && this.releaseAge >= r.delay) {
      const quick = r.delay === 0;
      this.up = quick ? this.up : Math.random() < .5;
      this.rest = this.up ? this.restUp : this.restDown;
      r.duration = quick ? 1.3 : 1.45 + .85 * Math.random();
      r.swish = quick ? swishBeats(Math.random() < .25 ? 3 : 2) : { turn: (Math.random() < .3 ? -.45 : 1) * (.2 + .1 * Math.random()), lag: .3 };
    }
    if (!r.duration) return;
    r.curl += dt;
    const t = r.curl / r.duration;
    for (let i = 0; i < SEGMENTS; i++) {
      const k = (i + .5) / SEGMENTS;
      const progress = ease((t - .2 * (1 - k)) / .8);
      let angle = r.angles[i] + (this.rest[i] - r.angles[i]) * progress;
      if (r.swish.beats) {
        const lift = swishAt(r.swish.beats, r.curl - k * .15) * smoothstep(.03, .35, k);
        const away = (this.up ? 1 : -1) * (.25 + .6 * k);
        angle += (away) * lift * (1 - progress * .5);
      } else {
        const f = clamp((r.curl - k * r.swish.lag) / r.duration);
        angle += (this.up ? -1 : 1) * r.swish.turn * Math.sin(f * Math.PI) ** 2 * smoothstep(.02, .9, k);
      }
      this.angles[i] = angle;
    }
    if (r.curl >= r.duration + .4) { this.released = null; this.angles = this.rest.slice(); }
  }

  moving() { return !!(this.grip || this.released || this.amount > .002); }
}

function swishBeats(count) {
  const beats = []; let start = 0;
  for (let i = 0; i < count; i++) {
    const length = (i ? .85 : 1.05) + .3 * Math.random();
    beats.push({ start, length, attack: .4 + .14 * Math.random(), peak: [.9, .75, .5][i] + .1 * Math.random() });
    start += length;
  }
  return { beats };
}

function swishAt(beats, time) {
  for (const b of beats.beats ?? beats) {
    if (time < b.start) return 0;
    const f = (time - b.start) / b.length;
    if (f < 1) return b.peak * (f < b.attack ? ease(f / b.attack) : 1 - ease((f - b.attack) / (1 - b.attack)));
  }
  return 0;
}

// Measures the tail photo: half thickness along its length, in photo widths.
export function tailRadii(pixels, width, height, length) {
  const out = [];
  for (let i = 0; i <= 40; i++) {
    const x = Math.min(width - 1, Math.round(20 + PHOTO_WIDTH * length * i / 40));
    let top = height >> 1, bottom = height >> 1;
    while (top > 0 && pixels[(top * width + x) * 4 + 3] > 85) top--;
    while (bottom < height - 1 && pixels[(bottom * width + x) * 4 + 3] > 85) bottom++;
    out.push(clamp((bottom - top) / (2 * PHOTO_WIDTH), .003, .03));
  }
  return out;
}

export const TAIL_PHOTO = { originX: 20, centreY: 100, scale: PHOTO_WIDTH, segments: SEGMENTS };
