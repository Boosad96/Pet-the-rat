// The rat: its photo stretched over a fine grid that is pushed around by the
// hand. Pressing dents and darkens the coat, stroking drags the fur along and
// leaves a fading trail, the head turns a little under the hand, the chest
// breathes and the ears twitch now and then.
import { Mesh, gridIndices } from './gl.js';
import { Outline } from './outline.js';
import { Tail, tailRadii, TAIL_PHOTO } from './tail.js';
import { clamp, smoothstep, approach, bell, gauss2, spring } from './util.js';

const ASPECT = 935 / 1517;
const NX = 72, NY = 44;
const SPINE = .48;
const HEAD_LINE = .282;                   // left of this the hand is on the head

// Rat landmarks in photo coordinates.
const EARS = [
  { u: .220, v: .380, ru: .030, rv: .045, pivotU: .238, pivotV: .425 },
  { u: .245, v: .535, ru: .032, rv: .045, pivotU: .250, pivotV: .497 },
];
const NECK = { u: .27, v: .484 };

const skullAt = u => 1 - smoothstep(.22, .34, u);
// How much the body (not the head) widens with the "thickness" slider.
function bodyWidthWeight(u) {
  return (.18 * smoothstep(.13, .2, u) + .37 * smoothstep(.2, .3, u) + .45 * smoothstep(.27, .44, u)) * (1 - smoothstep(.57, .745, u));
}

export class Rat {
  constructor(renderer) {
    this.renderer = renderer;
    this.tail = new Tail();
    this.count = (NX + 1) * (NY + 1);
    this.base = [];
    for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) this.base.push(this.restVertex(i / NX, j / NY));
    this.trail = new Float32Array(this.count);
    this.combX = new Float32Array(this.count);
    this.combY = new Float32Array(this.count);
    this.posU = new Float32Array(this.count);
    this.posV = new Float32Array(this.count);
    this.thickness = 1;
    this.time = Math.random() * 10;
    this.resetState();
  }

  restVertex(u, v) {
    const ear = EARS.map(e => gauss2((u - e.u) / e.ru, (v - e.v) / e.rv));
    return {
      u, v,
      head: (1 - smoothstep(.2, .36, u)) * (1 - smoothstep(.16, .26, Math.abs(v - SPINE))),
      chest: gauss2((u - .38) / .17, (v - SPINE) / .31),
      ear,
      travel: 1 - .34 * skullAt(u),
      spread: (v - SPINE) * bodyWidthWeight(u),
      pile: (.2 + .8 * smoothstep(.17, .34, u)) * (1 - smoothstep(.72, .8, u)) * (1 - Math.max(ear[0], ear[1])),
    };
  }

  resetState() {
    this.s = {
      u: .4, v: .5, active: false, held: 0,
      axisX: .5, axisY: .86, length: .045, width: .06, dirX: 1, dirY: 0, glide: 0, pads: [],
      load: 0, loadV: 0, bulk: 0, bulkV: 0, lift: 0, liftV: 0,
      shearX: 0, shearXV: 0, shearY: 0, shearYV: 0, shoulderX: 0, shoulderY: 0,
      head: 0, nap: 0, tail: 0,
    };
    this.trail.fill(0); this.combX.fill(0); this.combY.fill(0);
    this.tail.reset();
  }

  // Load a colour: body photo, tail photo.
  setPhotos(body, tailImage) {
    const r = this.renderer;
    const read = (img, w, h) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
      return g.getImageData(0, 0, w, h).data;
    };
    const W = body.naturalWidth, H = body.naturalHeight;
    const pixels = read(body, W, H);
    this.alphaAt = (u, v) => (u < 0 || v < 0 || u >= 1 || v >= 1) ? 0 : pixels[4 * ((v * H | 0) * W + (u * W | 0)) + 3];
    this.outline = new Outline(pixels, W, H);
    const tw = tailImage.naturalWidth, th = tailImage.naturalHeight;
    this.tail.setPhotoProfile(tailRadii(read(tailImage, tw, th), tw, th, this.tail.length));
    this.tailSize = { w: tw, h: th };
    // GPU resources
    const gl = r.gl;
    if (this.bodyTexture) { gl.deleteTexture(this.bodyTexture); gl.deleteTexture(this.tailTexture); gl.deleteTexture(this.detailTexture); }
    this.bodyTexture = r.image(body);
    this.tailTexture = r.image(tailImage);
    this.detailTexture = r.detail(furDetail(body));
    if (!this.mesh) {
      this.mesh = new Mesh(gl, this.count, new Uint16Array(6));
      const rows = (SEGMENTS => SEGMENTS + 2)(TAIL_PHOTO.segments);
      this.tailRows = rows;
      this.tailMesh = new Mesh(gl, rows * 3, gridIndices(2, rows - 1));
    }
    // Only draw grid cells that contain some fur.
    this.mesh.setIndices(gridIndices(NX, NY, (c, rr) => {
      for (let y = rr - 1; y <= rr + 2; y++) for (let x = c - 1; x <= c + 2; x++) {
        if (this.alphaAt((x + .5) / NX, (y + .5) / NY) > 0 || this.alphaAt(x / NX, y / NY) > 0) return true;
      }
      return false;
    }));
    this.resetState();
  }

  setThickness(value) { this.thickness = clamp(value, .8, 1.4); }
  widthScale(u) { return 1 + (this.thickness - 1) * bodyWidthWeight(u); }

  // Screen-independent hit testing ------------------------------------------
  // Photo coordinates of the resting coat under a point, undoing the width setting.
  unmap(u, v) {
    const s = this.widthScale(u);
    const rv = SPINE + (v - SPINE) / s;
    return { u, v: rv, zone: this.zoneAt(u, rv) };
  }
  zoneAt(u, v) { return this.outline && this.outline.contains(u, v) ? (u < HEAD_LINE ? 'head' : 'back') : null; }

  // Where the hand should rest for a pointer at p, or null if it is too far
  // off the rat. Margins are in photo widths; above the rat the hand may stray
  // further because the fingers reach ahead of the palm.
  reach(p, margin, upperMargin) {
    if (!this.outline) return null;
    const rest = this.unmap(p.u, p.v);
    if (rest.zone) return { u: p.u, v: p.v, zone: rest.zone };
    const near = this.outline.nearest(rest.u, rest.v);
    if (!near) return null;
    const above = smoothstep(.1, .8, -near.ny);
    const allowed = margin + (upperMargin - margin) * above;
    if (near.distance > allowed) return null;
    // settle just inside the edge
    const u = near.u - near.nx * .004, rv = near.v - near.ny * .004 / ASPECT;
    const s = this.widthScale(u);
    return { u, v: SPINE + (rv - SPINE) * s, zone: u < HEAD_LINE ? 'head' : 'back', snapped: true };
  }

  // Where the tail joins the body (moves with the coat and the width slider).
  // where the tail comes out from under the coat
  tailExit() {
    let lo = 0, hi = .5;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2, q = this.tail.point(mid);
      if (this.zoneAt(q.u, q.v)) lo = mid; else hi = mid;
    }
    return this.tail.point((lo + hi) / 2);
  }
  tailBaseU() {
    if (!this.outline) return this.tail.root.x + .01;
    const q = this.tailExit();
    return this.mesh ? this.coatU(q.u, q.v) : q.u;
  }
  // Where a resting point of the coat currently is (horizontal only).
  coatU(u, v) {
    const x = clamp(u, 0, 1) * NX, y = clamp(v, 0, 1) * NY;
    const i = Math.min(NX - 1, Math.floor(x)), j = Math.min(NY - 1, Math.floor(y)), fx = x - i, fy = y - j;
    const at = (a, b) => this.posU[b * (NX + 1) + a] - this.base[b * (NX + 1) + a].u;
    const d = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
    return u + d;
  }

  // Turns hand pads (screen points) into a contact patch on the coat.
  contact(view, pads, pressure, vx, vy) {
    let total = 0, u = 0, v = 0, skull = 0;
    const hits = [];
    for (const p of pads) {
      const pu = (p.x - view.x) / view.w, pv = (p.y - view.y) / view.h;
      const hit = this.unmap(pu, pv);
      const on = hit.zone ? 1 : 0;
      hits.push({ u: pu, v: pv, weight: p.weight, coverage: on, palm: p.palm });
      if (!on) continue;
      total += p.weight; u += p.weight * pu; v += p.weight * pv; skull += p.weight * skullAt(pu);
    }
    if (total < .04) return null;
    const palm = hits.find(h => h.palm) ?? hits.at(-1);
    const front = hits.filter(h => !h.palm);
    const fu = front.reduce((a, h) => a + h.u, 0) / front.length, fv = front.reduce((a, h) => a + h.v, 0) / front.length;
    const ax = palm.u - fu, ay = (palm.v - fv) * ASPECT, d = Math.max(.01, Math.hypot(ax, ay));
    const span = Math.hypot(front[0].u - front.at(-1).u, (front[0].v - front.at(-1).v) * ASPECT);
    u /= total; v /= total;
    return {
      u, v, skull: skull / total, pressure: pressure * Math.sqrt(Math.min(1, total)), dx: vx, dy: vy,
      zone: u < HEAD_LINE ? 'head' : 'back', axisX: ax / d, axisY: ay / d,
      length: clamp(d * .5, .03, .066), width: clamp(span * .43, .035, .079),
      pads: hits.filter(h => h.coverage),
    };
  }

  // Simulation ----------------------------------------------------------------
  step(dt, input, quiet) {
    const s = this.s;
    const p = input ? clamp(input.pressure) : 0, active = p > .025;
    const zone = active ? input.zone : null;
    const skull = active && zone !== 'tail' ? input.skull ?? skullAt(input.u) : 0;
    const give = 1 - .34 * skull;
    let pullX = 0, pullY = 0;
    if (active) {
      s.held += dt; s.u = input.u; s.v = input.v;
      s.axisX = input.axisX; s.axisY = input.axisY; s.length = input.length; s.width = input.width; s.pads = input.pads;
      const vx = clamp(input.dx, -.9, .9), vy = clamp(input.dy * ASPECT, -.9, .9), speed = Math.hypot(vx, vy);
      const moving = Math.tanh(6.6 * speed);
      if (speed > .006) { s.dirX = vx / speed; s.dirY = vy / speed; }
      s.glide = approach(s.glide, moving, dt, .07);
      const transfer = zone === 'tail' ? .16 : give;
      pullX = .04 * moving * s.dirX * p * transfer;
      pullY = .04 * moving * s.dirY * p * transfer / ASPECT;
      s.tail = approach(s.tail, zone === 'tail' ? p : 0, dt, .11);
    } else {
      s.held = 0; s.glide = approach(s.glide, 0, dt, .13); s.tail = approach(s.tail, 0, dt, .19);
    }
    spring(s, 'shearX', pullX, dt, 4.9, .8);
    spring(s, 'shearY', pullY, dt, 4.9, .8);
    const onBody = zone && zone !== 'tail' ? 1 : 0;
    s.shoulderX = approach(s.shoulderX, pullX * .42 * onBody, dt, .19);
    s.shoulderY = approach(s.shoulderY, pullY * .38 * onBody, dt, .21);
    s.active = active;
    s.head = approach(s.head, p * skull, dt, active ? .17 : .43);
    const yieldAmount = zone === 'tail' ? .38 : give;
    spring(s, 'load', yieldAmount * (.77 * Math.pow(p, .75) + .23 * smoothstep(.56, 1, p)), dt, 4.35, .83);
    spring(s, 'bulk', yieldAmount * p, dt, 2.65, .9);
    spring(s, 'lift', active ? yieldAmount * smoothstep(.19, .78, s.held) * Math.sqrt(p) : 0, dt, 2.75, .87);
    this.time += dt * (quiet ? .45 : 1);
    const t = this.time;
    s.breath = Math.sin(t * 1.7 - .2) + .12 * Math.sin(t * 3.4 - .5);
    // ear flicks: short sharp pulses at slightly different rhythms, plus a
    // twitch when the hand is right next to an ear
    const flick1 = Math.max(0, Math.sin(t * 1.02 - .7)) ** 36, flick2 = Math.max(0, Math.sin(t * .94 - 1.1)) ** 38;
    s.ear0 = .2 * flick1 + .18 * s.head * gauss2((s.u - EARS[0].u) / .07, (s.v - EARS[0].v) / .11);
    s.ear1 = -.16 * flick2 - .15 * s.head * gauss2((s.u - EARS[1].u) / .07, (s.v - EARS[1].v) / .1);
    s.headAngle = .045 * s.head * clamp((s.v - .486) / .104, -1, 1) + s.shoulderY * .67 + .004 * s.breath;
    const grainY = clamp((s.v - .47) * 2.1, -.46, .46);
    s.nap = s.glide * clamp(s.dirX + s.dirY * grainY + .67 * s.dirY * (1 - Math.abs(s.dirX)), -1, 1);
    this.tail.update(dt);
  }

  // Rest position of vertex `b` displaced by everything going on; returns
  // [u, v, shade, sheen] into out.
  displace(b, nap, out) {
    const s = this.s;
    let du = 0, dv = 0, shade = 0;
    // head turn about the neck
    if (b.head) {
      const rx = b.u - NECK.u, ry = (b.v - NECK.v) * ASPECT;
      const c = Math.cos(s.headAngle) - 1, sn = Math.sin(s.headAngle);
      du += b.head * (rx * c - ry * sn - .0015 * s.head);
      dv += b.head * ((rx * sn + ry * c) / ASPECT - .0014 * s.head);
    }
    // ears rotate about their bases
    for (let e = 0; e < 2; e++) {
      const w = b.ear[e]; if (w < .002) continue;
      const a = e ? s.ear1 : s.ear0, E = EARS[e];
      const rx = b.u - E.pivotU, ry = (b.v - E.pivotV) * ASPECT;
      du += w * (rx * (Math.cos(a) - 1) - ry * Math.sin(a));
      dv += w * (rx * Math.sin(a) + ry * (Math.cos(a) - 1)) / ASPECT;
    }
    // breathing swells the chest
    dv += (b.v - SPINE) * b.chest * s.breath * .022;
    du += (b.u - .44) * b.chest * s.breath * .007;
    shade += .018 * b.chest * s.breath;
    // the shoulders follow the stroke a little
    du += b.travel * b.chest * s.shoulderX * (.42 + .58 * b.head);
    dv += b.travel * b.chest * s.shoulderY * (.47 + .53 * b.head);
    let sheen = nap;
    if ((s.load > .001 || s.lift > .001) && Math.abs(b.u - s.u) < .3 && Math.abs(b.v - s.v) < .47) {
      const x = b.u - s.u, y = (b.v - s.v) * ASPECT;
      const along = x * s.axisX + y * s.axisY, across = -x * s.axisY + y * s.axisX;
      const patch = gauss2(along / (s.length + .045), across / (s.width + .018));
      const broad = gauss2(along / .16, across / .135);
      const front = x * s.dirX + y * s.dirY, side = -x * s.dirY + y * s.dirX;
      const wave = s.glide * gauss2((front - .068) / .04, side / (s.width + .02));
      let fingers = 0;
      if (Math.abs(x) < .13 && Math.abs(y) < .12) {
        for (const pad of s.pads) {
          const r = pad.palm ? .049 : .023;
          const fx = b.u - pad.u, fy = (b.v - pad.v) * ASPECT;
          if (Math.abs(fx) > 2 * r || Math.abs(fy) > 2 * r) continue;
          fingers = Math.max(fingers, gauss2(fx / r, fy / r));
        }
      }
      const press = .65 * patch + .35 * fingers;
      const drag = .8 * patch + .24 * fingers + .47 * wave;
      const rim = broad * (1 - press);
      du += b.travel * (drag * s.shearX + press * s.load * (-.003 - .15 * x) + .003 * broad * s.lift + rim * s.bulk * .11 * x);
      dv += b.travel * (drag * s.shearY + press * s.load * (.042 - .21 * y / ASPECT) + broad * (.009 * s.bulk - .014 * s.lift) + rim * s.bulk * .1 * y / ASPECT);
      const towardLight = clamp((-.8 * x - .6 * y) / .078, -1.1, 1.1);
      shade += s.load * (patch * (-.15 - .29 * towardLight) - .072 * fingers + rim * .105 * towardLight + wave * (.23 + .16 * towardLight));
      sheen += patch * s.nap * .34 + .15 * wave;
    }
    out[0] = b.u + du;
    out[1] = b.v + (this.thickness - 1) * b.spread + dv;
    out[2] = shade; out[3] = sheen;
  }

  // Advance the fur trail and write mesh vertices for this frame.
  build(view, dt) {
    const s = this.s, d = this.mesh.data, o = [0, 0, 0, 0];
    const fade = Math.exp(-dt / .84), relax = Math.exp(-dt / .43);
    const deposit = 1 - Math.exp(-dt * (13 + 15 * s.glide));
    const bodyStroke = s.active && s.tail < .5;
    let rootDu = 0, rootDv = 0, rootN = 0;
    for (let i = 0; i < this.count; i++) {
      const b = this.base[i];
      let nap = this.trail[i] * fade, cx = this.combX[i] * relax, cy = this.combY[i] * relax;
      if (bodyStroke && s.glide > .035) {
        const x = b.u - s.u, y = (b.v - s.v) * ASPECT;
        if (Math.abs(x) < .2 && Math.abs(y) < .18) {
          const mark = gauss2((x * s.axisX + y * s.axisY) / (s.length + .02), (-x * s.axisY + y * s.axisX) / (s.width + .014));
          const set = deposit * mark;
          nap += (s.nap * s.load * 1.65 - nap) * set;
          cx += (s.shearX * .46 - cx) * set; cy += (s.shearY * .46 - cy) * set;
        }
      }
      this.trail[i] = nap; this.combX[i] = cx; this.combY[i] = cy;
      this.displace(b, nap * b.pile, o);
      const U = o[0] + b.travel * cx, V = o[1] + b.travel * cy;
      this.posU[i] = U; this.posV[i] = V;
      if (Math.abs(b.u - .705) < .02 && Math.abs(b.v - .49) < .04) { rootDu += U - b.u - (this.thickness - 1) * 0; rootDv += V - b.v; rootN++; }
      const k = i * 6;
      d[k] = view.x + U * view.w; d[k + 1] = view.y + V * view.h;
      d[k + 2] = b.u; d[k + 3] = b.v; d[k + 4] = o[2]; d[k + 5] = o[3];
    }
    this.mesh.upload();
    this.rootShift = rootN ? [rootDu / rootN, rootDv / rootN] : [0, 0];
    this.buildTail(view);
  }

  buildTail(view) {
    const t = this.tail, d = this.tailMesh.data, P = TAIL_PHOTO, n = P.segments;
    const tw = this.tailSize.w, th = this.tailSize.h;
    const half = (th / 2) / P.scale;            // tail-space half height of the photo band
    const [su, sv] = this.rootShift;
    let row = 0;
    const put = (x, y, nx, ny, arcPx, width) => {
      for (let c = 0; c < 3; c++) {
        const side = (c - 1) * half * width;
        const k = (row * 3 + c) * 6;
        const U = x + nx * side + su, V = (y + ny * side) / ASPECT + sv;
        d[k] = view.x + U * view.w; d[k + 1] = view.y + V * view.h;
        d[k + 2] = arcPx / tw; d[k + 3] = c / 2; d[k + 4] = 0; d[k + 5] = 0;
      }
      row++;
    };
    // a short lead-in under the rump
    const a0 = t.angles[0];
    put(t.x[0] - Math.cos(a0) * P.originX / P.scale, t.y[0] - Math.sin(a0) * P.originX / P.scale, -Math.sin(a0), Math.cos(a0), 0, 1);
    for (let i = 0; i <= n; i++) {
      const a = i === 0 ? t.angles[0] : i === n ? t.angles[n - 1]
        : Math.atan2(Math.sin(t.angles[i - 1]) + Math.sin(t.angles[i]), Math.cos(t.angles[i - 1]) + Math.cos(t.angles[i]));
      put(t.x[i], t.y[i], -Math.sin(a), Math.cos(a), P.originX + P.scale * t.length * i / n + (i === n ? 12 : 0), t.width[i]);
    }
    this.tailMesh.upload();
  }

  layers(alpha = 1) {
    return [
      { mesh: this.tailMesh, image: this.tailTexture, alpha },
      { mesh: this.mesh, image: this.bodyTexture, detail: this.detailTexture, alpha },
    ];
  }
}

// Fine fur detail: brightness relative to its surroundings, which the shader
// uses to make individual hairs catch the light as the nap changes.
function furDetail(img) {
  const w = 760, h = Math.round(w * img.naturalHeight / img.naturalWidth);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) luma[i] = .25 * px[4 * i] + .62 * px[4 * i + 1] + .13 * px[4 * i + 2];
  const blur = boxBlur(boxBlur(luma, w, h, 3), w, h, 3);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = clamp(128 + 9 * (luma[i] - blur[i]) / (1 + .02 * blur[i]), 0, 255);
  return { width: w, height: h, data: out };
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n;
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
