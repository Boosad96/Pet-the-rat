// Pet the Rat — page controller: layout, input, the hand's state machine and
// the per-frame simulation and drawing.
import { Renderer } from './renderer.js';
import { Rat } from './rat.js';
import { Hand, OPEN, GRIP } from './hand.js';
import { RatSound } from './sound.js';
import { clamp, smoothstep, ease, approach } from './util.js';

const $ = s => document.querySelector(s);
const stage = $('#stage'), canvas = $('#scene'), viewer = $('#viewer'), retry = $('#retry');
const soundButton = $('#sound'), expand = $('#expand'), themeButton = $('#theme'), notice = $('#notice');
const root = document.documentElement;
const swatches = [...document.querySelectorAll('[data-rat]')];
const names = Object.fromEntries(swatches.map(b => [b.dataset.rat, b.getAttribute('aria-label')]));
const touchScreen = matchMedia('(pointer: coarse), (hover: none) and (any-pointer: coarse)');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const portrait = matchMedia('(orientation: portrait)');
const calmer = () => reduceMotion.matches && !touchScreen.matches;
const ASPECT = 935 / 1517;
const HOME = { u: .40, v: .555 };
const RESTING_PRESSURE = .9;
const HAND_SPAN = .128;           // knuckle width as a share of the hand reference width

// ---------------------------------------------------------------- theme
let night = root.dataset.theme === 'dark';
themeButton.setAttribute('aria-checked', String(night));
themeButton.addEventListener('click', () => {
  night = !night;
  const theme = night ? 'dark' : 'light';
  root.dataset.theme = theme;
  themeButton.setAttribute('aria-checked', String(night));
  $('meta[name="theme-color"]').content = night ? '#101722' : '#fbf5ec';
  try { localStorage.setItem('pet-the-cat-theme', theme); } catch {}
  const url = new URL(location.href);
  if (url.searchParams.has('theme')) { url.searchParams.set('theme', theme); try { history.replaceState(null, '', url); } catch {} }
  dirty = true;
});

// ---------------------------------------------------------------- size sliders
const SIZE_STEPS = [65, 72, 79, 86, 93, 100, 103, 106, 108, 111, 114];
const WIDTH_STEPS = [80, 84, 88, 92, 96, 100, 108, 116, 124, 132, 140];
const SIZE_KEY = 'pet-the-rat.size';
const sizeToggle = $('#proportions-toggle'), sizePanel = $('#proportions-panel');
const sizeInput = $('#rat-size'), widthInput = $('#rat-width');
let ratScale = 1;
function nearestStep(value, steps) {
  if (!Number.isFinite(value)) return 5;
  let best = 0;
  steps.forEach((s, i) => { if (Math.abs(s - value) < Math.abs(steps[best] - value)) best = i; });
  return best;
}
function applySizes() {
  const size = SIZE_STEPS[sizeInput.value], width = WIDTH_STEPS[widthInput.value];
  sizeInput.setAttribute('aria-valuetext', size + '%');
  widthInput.setAttribute('aria-valuetext', width + '%');
  ratScale = size / 100;
  rat?.setThickness(width / 100);
  layout();
}
function saveSizes() {
  try { localStorage.setItem(SIZE_KEY, JSON.stringify({ size: SIZE_STEPS[sizeInput.value], width: WIDTH_STEPS[widthInput.value] })); } catch {}
}
function openSizes(open) {
  sizePanel.hidden = !open;
  sizeToggle.setAttribute('aria-expanded', String(open));
  if (!open) saveSizes();
}
sizeToggle.addEventListener('click', e => {
  openSizes(sizePanel.hidden);
  if (!sizePanel.hidden && e.detail === 0) sizeInput.focus();
});
const closeIfOutside = e => {
  if (!sizePanel.hidden && !sizePanel.contains(e.target) && !sizeToggle.contains(e.target)) openSizes(false);
};
document.addEventListener('pointerdown', closeIfOutside, true);
document.addEventListener('focusin', closeIfOutside);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || sizePanel.hidden) return;
  e.preventDefault(); e.stopImmediatePropagation();
  openSizes(false); sizeToggle.focus({ preventScroll: true });
}, true);
for (const input of [sizeInput, widthInput]) {
  input.addEventListener('input', applySizes);
  input.addEventListener('change', saveSizes);
}
window.addEventListener('pagehide', saveSizes);
{
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SIZE_KEY)); } catch {}
  sizeInput.value = nearestStep(saved?.size, SIZE_STEPS);
  widthInput.value = nearestStep(saved?.width, WIDTH_STEPS);
}

// ---------------------------------------------------------------- scene state
let renderer, rat, openHand, gripHand, roomTexture;
let view = null, ready = false, dirty = true, selected = null, loadTicket = 0;
const wanted = new URLSearchParams(location.search).get('rat');
selected = Object.hasOwn(names, wanted) ? wanted : 'kuro';

// hand state
let mode = 'rest';              // rest | stroke | withdraw | away | let-go
let modeAge = 0, from = { ...HOME }, fromHeight = 0, retreatTo = 0;
let pad = { ...HOME }, target = { ...HOME };
let pressure = RESTING_PRESSURE, altitude = 0, vx = 0, vy = 0, tuck = 0;
let lastInput = null, operator = null;
// pointer state
let pointerId = null, down = false, over = false, force = null, lastPointer = null;
let keyboard = false, keyTime = 0, keyTailStart = null;
let area = 'back', slippedOff = false, backToBody = false;
// grip hand blending
let change = { held: false, amount: 0, t: 1, from: 0, duration: .28 };
let gripAngle = 0;

function layout() {
  const box = stage.getBoundingClientRect();
  const sideways = viewer.classList.contains('landscape') && portrait.matches;
  const r = sideways ? { width: box.height, height: box.width } : box;
  if (r.width < 1 || r.height < 1) return;
  const dpr = Math.min(devicePixelRatio || 1, 1.7, 2350 / Math.max(r.width, r.height));
  const crop = Number(getComputedStyle(stage).getPropertyValue('--top-crop')) || 0;
  const framed = r.height / (1 - crop);
  const zoom = Math.max(r.width / 1517, framed / 935);
  const roomW = 1517 * zoom, roomH = 935 * zoom, roomX = (r.width - roomW) / 2;
  const roomY = (framed - roomH) / 2 - (framed - r.height);
  const baseW = roomW * .831, baseH = roomH * .831;
  const w = baseW * ratScale, h = baseH * ratScale;
  view = {
    width: r.width, height: r.height, dpr, roomX, roomY, roomW, roomH, baseW,
    x: roomX + roomW * .006 + (baseW - w) * .46, y: roomY + (roomH - baseH) * .49 + (baseH - h) * .51, w, h,
    handWidth: baseW * .895,
    touchLift: Math.min(Math.min(62, framed * .215) + 40, r.height * .18),
  };
  if (ready && lastPointer && !keyboard && (down || over)) { route(toPhoto(lastPointer)); if (mode === 'stroke') pad = { ...target }; }
  dirty = true;
}
new ResizeObserver(layout).observe(stage);

function toPhoto(e, liftScale = 1) {
  const r = stage.getBoundingClientRect();
  const sideways = viewer.classList.contains('landscape') && portrait.matches;
  const x = sideways ? e.clientY - r.top : e.clientX - r.left;
  const y = sideways ? r.right - e.clientX : e.clientY - r.top;
  const lift = (e.pointerType === 'touch' ? view.touchLift : 0) * liftScale;
  return { u: (x - view.x) / view.w, v: (y - view.y - lift) / view.h };
}

// ---------------------------------------------------------------- loading
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img); img.onerror = reject;
    img.src = src;
  });
}

function resetHand() {
  slippedOff = false; backToBody = false; area = 'back'; keyTailStart = null; operator = null; lastInput = null;
  pointerId = null; down = true; keyboard = false; mode = 'rest'; pad = { ...HOME }; target = { ...HOME }; tuck = 0; lastPointer = null;
  force = null; pressure = RESTING_PRESSURE; altitude = 0; vx = 0; vy = 0;
  change = { held: false, amount: 0, t: 1, from: 0, duration: .28 };
  setOver(true);
}

async function choose(id) {
  selected = id;
  const ticket = ++loadTicket;
  try {
    const [body, tail] = await Promise.all([loadImage(`img/rats/${id}.webp`), loadImage(`img/rats/${id}-tail.webp`)]);
    if (ticket !== loadTicket) return;
    rat.setPhotos(body, tail);
    resetHand();
    stage.dataset.selected = id;
    stage.setAttribute('aria-label', `Pet the ${names[id]} rat`);
    for (const b of swatches) b.setAttribute('aria-pressed', String(b.dataset.rat === id));
    notice.textContent = `${names[id]} selected`;
    retry.hidden = true; dirty = true;
  } catch {
    if (ticket === loadTicket) { retry.hidden = false; notice.textContent = 'Could not load the rat.'; }
  }
}

async function start() {
  retry.hidden = true;
  try {
    if (!renderer) renderer = new Renderer(canvas);
    const [room, open, grip] = await Promise.all([loadImage('img/rats/room.webp'), loadImage(OPEN.src), loadImage(GRIP.src)]);
    roomTexture = renderer.image(room);
    openHand = new Hand(renderer, OPEN, open);
    gripHand = new Hand(renderer, GRIP, grip);
    rat = new Rat(renderer);
    rat.setThickness(WIDTH_STEPS[widthInput.value] / 100);
    let id;
    do { id = selected; await choose(id); } while (id !== selected);
    ready = true; stage.dataset.ready = 'true';
    applySizes();
  } catch (e) {
    console.warn('start failed: ' + (e && e.stack || e));
    retry.hidden = false; notice.textContent = 'Press reload to try again.';
  }
}
retry.addEventListener('click', () => ready ? choose(selected) : start());
for (const b of swatches) b.addEventListener('click', () => ready ? choose(b.dataset.rat) : (selected = b.dataset.rat));

// ---------------------------------------------------------------- input routing
function setOver(value) {
  over = value;
  stage.dataset.over = String(value);
  stage.dataset.pressed = String(down && value);
}

function track(p) {
  if (mode !== 'stroke') {
    pad = { ...p }; lastInput = operator; vx = 0; vy = 0; tuck = 0;
    if (mode !== 'rest') { altitude = .77; pressure = 0; }   // landing from above
  }
  target = p; mode = 'stroke';
}

function withdraw() {
  if (mode === 'away' || mode === 'withdraw') return;
  mode = 'withdraw'; modeAge = 0; from = { ...pad }; fromHeight = altitude;
  retreatTo = (view.height - view.y) / view.h + .36;
}

function margins(holding) {
  const w = view.w;
  return holding
    ? [clamp(w * .087, 34, 72) / w, clamp(w * .17, 58, 149) / w]
    : [clamp(w * .05, 21, 44) / w, clamp(w * .125, 43, 112) / w];
}

function reachRat(p, holding) {
  const [m, upper] = margins(holding);
  return rat.reach(p, m, upper);
}

function tailCatch(p, fromBody) {
  const tail = rat.tail;
  // Sliding off the rump, the hand picks up the first half of the tail only:
  // the near part, not the end that curls back under the body.
  if (fromBody && p.u <= tail.point(.54).u + .018) {
    const near = tail.closest(p.u, p.v, rat.tailExit().at, .54);
    const above = clamp((near.v - p.v) * ASPECT / Math.max(.001, near.distance));
    const [m] = margins(true);
    const lower = Math.min(.103, m * 1.2), upper = Math.min(.17, margins(true)[1]);
    // the root of the tail is thick with fur, so it can be caught a bit further off
    const girth = near.radius + .01 * Math.max(0, 1 - near.at / .54);
    if (near.distance <= girth + lower + (upper - lower) * ease(above)) return near;
  }
  const near = tail.closest(p.u, p.v);
  const [m] = margins(fromBody);
  const reach = fromBody ? Math.min(.087, m) : Math.min(.05, m * .7);
  if (near.at <= .075 || near.distance > near.radius + reach) return null;
  const spot = rat.unmap(p.u, p.v);
  if (!spot.zone) return near;
  // over the coat itself: only when right on the tail where it leaves the rump
  if (near.at < .27 && near.distance < near.radius + .002) {
    const edge = rat.outline.nearest(spot.u, spot.v);
    if (edge && edge.distance < .018) return near;
  }
  return null;
}

function route(p) {
  const fromBody = over && mode === 'stroke' && area !== 'tail';
  operator = { u: p.u, v: p.v };
  const tail = rat.tail, baseU = rat.tailBaseU();
  if (p.u < baseU && (tail.grip || slippedOff)) {
    if (tail.grip) lastInput = operator;
    tail.release(); backToBody = true; slippedOff = false;
  }
  if (slippedOff) {
    const near = tail.closest(p.u, p.v);
    if (!rat.unmap(p.u, p.v).zone && !(tail.releaseAge > .18 && near.at > .08 && near.distance < near.radius)) {
      setOver(false); if (mode !== 'let-go') withdraw(); return;
    }
    slippedOff = false;
  }
  if (!tail.grip && p.u >= baseU + (backToBody ? .014 : 0)) {
    const near = tailCatch(p, fromBody);
    if (near) { tail.grab(p, near.at, fromBody); backToBody = false; if (fromBody) lastInput = tail.gripPoint(); }
  }
  if (tail.grip) {
    tail.drag(p); area = 'tail'; setOver(true); track(tail.gripPoint()); return;
  }
  let contact = reachRat(p, over);
  // On a short phone stage the lifted touch point can sit above the rat on the
  // first touch; try progressively less lift before giving up.
  if (!contact && lastPointer && lastPointer.pointerType === 'touch') {
    for (const k of [.55, .3, 0]) {
      const q = toPhoto(lastPointer, k);
      contact = reachRat(q, over);
      if (contact) break;
    }
  }
  if (!contact) { setOver(false); withdraw(); return; }
  area = contact.zone; setOver(true); track(contact);
}

function handlePointer(e) {
  down = true;
  lastPointer = { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
  const sensed = e.pressure > 0 && (e.pointerType === 'pen' || (e.pointerType === 'touch' && Math.abs(e.pressure - .5) > .018));
  force = sensed ? clamp(e.pressure) : null;
  route(toPhoto(lastPointer));
}

function letGo() {
  rat.tail.release(); slippedOff = false; pointerId = null; down = false; keyboard = false;
  lastPointer = null; setOver(false); withdraw();
}

for (const type of ['pointerenter', 'pointermove']) stage.addEventListener(type, e => {
  if (!ready || keyboard || e.target.closest('button') || (pointerId !== null && pointerId !== e.pointerId)) return;
  if (e.pointerType !== 'touch' || pointerId === e.pointerId) handlePointer(e);
});
stage.addEventListener('pointerdown', e => {
  if (!ready || pointerId !== null || e.target.closest('button') || e.button !== 0) return;
  keyboard = false;
  if (e.pointerType !== 'mouse') {
    pointerId = e.pointerId;
    try { stage.setPointerCapture(pointerId); } catch {}
  }
  handlePointer(e); e.preventDefault();
});
stage.addEventListener('pointerup', e => {
  if (!ready) return;
  if (e.pointerType === 'mouse') { if (!keyboard && pointerId === null) handlePointer(e); }
  else if (e.pointerId === pointerId) letGo();
});
for (const type of ['pointercancel', 'lostpointercapture']) stage.addEventListener(type, e => {
  if (e.pointerId === pointerId || (!keyboard && e.pointerType === 'mouse' && pointerId === null)) letGo();
});
stage.addEventListener('pointerleave', e => {
  if (!keyboard && pointerId === null && e.pointerType !== 'touch') letGo();
});
stage.addEventListener('keydown', e => {
  if (!ready || e.target !== stage || !['Enter', ' ', 't', 'T'].includes(e.key)) return;
  e.preventDefault();
  if (e.repeat || keyboard || pointerId !== null) return;
  if (down) letGo();
  lastPointer = null; keyboard = e.key.toLowerCase() === 't' ? 'tail' : 'back';
  down = true; keyTime = 0; force = null; slippedOff = false;
  if (keyboard === 'tail') { keyTailStart = rat.tail.point(.185); route(keyTailStart); }
  else { setOver(true); operator = { u: .235, v: .55 }; track(operator); }
});
stage.addEventListener('keyup', e => {
  if ((keyboard === 'back' && ['Enter', ' '].includes(e.key)) || (keyboard === 'tail' && e.key.toLowerCase() === 't')) { letGo(); e.preventDefault(); }
});
stage.addEventListener('blur', () => { if (keyboard) letGo(); });
window.addEventListener('blur', () => { if (ready) letGo(); });
window.addEventListener('scroll', () => { if (ready && lastPointer && !keyboard && (down || over)) route(toPhoto(lastPointer)); }, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden && ready) { letGo(); sound.update(0, true); } });

// ---------------------------------------------------------------- simulation
function simulate(dt) {
  modeAge += dt;
  if (keyboard) {
    keyTime += dt;
    if (keyboard === 'tail') {
      const f = ease(keyTime / 2.55), t = rat.tail, len = Math.min(t.length + .034, .42);
      const tipU = t.root.x + len * .923, tipV = (t.root.y + len * .385) / ASPECT;
      route({ u: keyTailStart.u + (tipU - keyTailStart.u) * f, v: keyTailStart.v + (tipV - keyTailStart.v) * f });
      if (keyTime >= 2.68) letGo();
    } else {
      target = { u: .235 + .4 * (.5 - .5 * Math.cos(keyTime * 1.7)), v: .55 + .046 * Math.sin(keyTime * 1.7) };
    }
  }
  const tail = rat.tail;
  if (tail.slipped()) {
    slippedOff = true; tail.release(); setOver(false);
    pad = { ...tail.releasePoint }; target = { ...pad }; mode = 'let-go'; modeAge = 0;
  }
  const held = tail.grip ? tail.gripPoint() : null;
  const input = held ?? (keyboard === 'back' ? target : operator);
  let wantPressure = 0, height = 0;
  if (mode === 'rest') wantPressure = RESTING_PRESSURE;
  else if (mode === 'stroke') {
    pad = held ?? { ...target };
    wantPressure = force === null ? RESTING_PRESSURE : .86 + .13 * force;
  } else if (mode === 'let-go') {
    height = .46; if (modeAge > .155) withdraw();
  } else if (mode === 'withdraw') {
    const t = clamp(modeAge / (calmer() ? .18 : .34)), f = ease(t);
    pad.u = from.u + .026 * f; pad.v = from.v + (retreatTo - from.v) * f;
    height = fromHeight + (1 - fromHeight) * f;
    if (t === 1) mode = 'away';
  } else height = 1;
  pressure = approach(pressure, wantPressure, dt, wantPressure > pressure ? .037 : .06);
  altitude = approach(altitude, height, dt, height > altitude ? .076 : .055);
  const moving = mode === 'stroke' && lastInput && input;
  const dx = moving ? clamp((input.u - lastInput.u) / dt, -1.5, 1.5) : 0;
  const dy = moving ? clamp((input.v - lastInput.v) / dt, -1.6, 1.6) : 0;
  lastInput = mode === 'stroke' ? input : null;
  vx = approach(vx, dx, dt, .057); vy = approach(vy, dy, dt, .057);
  tuck = approach(tuck, mode === 'stroke' ? Math.tanh(8.3 * (vx * .63 + vy * .53)) : 0, dt, .09);
}

// Pose the open hand at screen point (x, y).
function poseOpenHand(x, y, onRat) {
  const s = openHand.pose, w = view.width;
  const motionX = Math.tanh(4.6 * vx), motionY = Math.tanh(3.9 * vy);
  const yaw = .45 * smoothstep(.75, .94, x / w) + .17 * motionX - .058 * motionY;
  s.scale = view.handWidth * HAND_SPAN / OPEN.span * (1 + .034 * altitude);
  // The forearm swings from leaning in (hand near the head) to upright (hand
  // over the rump); the hand turns in a little further along the back.
  const along = (x - view.x) / view.w;
  const high = Math.max(0, .5 - (y - view.y) / view.h);   // hand reaching up the back
  const arm = -.479 + .88 * (along - .233) - .6 * high;
  s.arm = clamp(arm, -.8, .5) + .1 * motionX;
  s.hand = OPEN.tilt + yaw - .04 + .22 * (along - .233) - .9 * Math.max(0, along - .62);
  const bearing = smoothstep(.04, .54, pressure) * (1 - .89 * altitude);
  const firm = smoothstep(.5, .98, pressure);
  s.curl = clamp(.3 * firm * bearing + .55 * Math.max(0, tuck) - .2 * Math.max(0, -tuck) + .3 * altitude, -.2, 1);
  s.spread = .05 * bearing * (1 - .6 * Math.max(0, tuck)) - .04 * altitude;
  s.slipX = -22 * motionX * bearing; s.slipY = -17 * motionY * bearing;
  openHand.pin(x, y);
  seatFingers(onRat);
  // when the palm is pressed down it sinks a touch into the coat
  if (onRat) {
    const sink = Math.min(view.h * .013, (rat.s.load * .042) * view.h * .36) * (1 - altitude);
    s.y += sink;
  }
}

// Near the edge of the coat the hand slides back in so the fingertips rest on
// the fur instead of hanging out over the cushion.
let seat = null, frameDt = 1 / 60;
function seatFingers(onRat) {
  const s = openHand.pose;
  let dx = 0, dy = 0;
  if (onRat && mode !== 'rest' && rat.outline) {
    // keep every fingertip a little inside the top and bottom edge of the coat
    const inset = view.w * .021 / view.h;
    let down = 0, up = 0;
    for (let i = 0; i < 4; i++) {
      const q = openHand.place(...OPEN.tips[i]);
      const r = rat.unmap((q[0] - view.x) / view.w, (q[1] - view.y) / view.h);
      const span = rat.outline.span(r.u);
      if (!span) continue;
      const k = rat.widthScale(r.u);
      down = Math.max(down, (span.top + inset - r.v) * k);
      up = Math.max(up, (r.v - span.bottom + inset) * k);
    }
    dy = clamp(down > 0 ? down : -up, -.14 * view.w / view.h, .14 * view.w / view.h) * view.h;
    if (down > 0 && up > 0) dy = 0;
  }
  const moved = seat ? Math.hypot(s.x - seat.px, s.y - seat.py) : Infinity;
  const k = moved > view.w * .12 ? 1 : 1 - Math.exp(-frameDt / .063);
  const sx = seat ? seat.x + (dx - seat.x) * k : dx, sy = seat ? seat.y + (dy - seat.y) * k : dy;
  seat = { x: sx, y: sy, px: s.x, py: s.y };
  s.x += sx; s.y += sy;
}

function poseGripHand(x, y, gp, dt) {
  const s = gripHand.pose;
  const goal = .24 * gp.ty + .026 * Math.tanh(rat.tail.slide * 4);
  gripAngle = rat.tail.amount < .07 ? goal : approach(gripAngle, goal, dt, .09);
  s.scale = view.handWidth * HAND_SPAN / OPEN.span * 1.1;
  s.hand = gripAngle;
  s.arm = .53 * gripAngle + .12 * ease((gp.u - .79) / .2);
  s.curl = 0; s.spread = 0; s.slipX = 0; s.slipY = 0;
  // sit the fist on top of the tail so it covers it
  gripHand.pin(x, y);
}

function updateChange(held, dt) {
  if (held !== change.held) {
    change = { held, amount: change.amount, from: change.amount, t: 0, duration: held ? .29 : .26 };
  }
  if (change.t < 1) {
    change.t = clamp(change.t + dt / change.duration);
    const f = ease(change.t);
    change.amount = change.from + ((held ? 1 : 0) - change.from) * f;
  } else change.amount = held ? 1 : 0;
  return ease((change.amount - .28) / .48);
}

// ---------------------------------------------------------------- drawing
const sound = new RatSound();
function draw(dt) {
  frameDt = dt;
  const visible = mode !== 'away';
  const touching = mode === 'rest' || mode === 'stroke';
  const tail = rat.tail;
  const onRat = touching && area !== 'tail' && !tail.grip;
  let x = view.x + view.w * pad.u, y = view.y + view.h * pad.v;
  let input = null, blend = 0;
  const held = !!tail.grip;
  if (visible) {
    blend = updateChange(held, dt);
    const gp = tail.gripPoint();
    const gx = view.x + view.w * gp.u, gy = view.y + view.h * gp.v;
    // during the change the open hand travels to the grip and back
    const k = change.amount;
    const ox = held || change.t < 1 ? x + (gx - x) * k : x, oy = held || change.t < 1 ? y + (gy - y) * k : y;
    poseOpenHand(ox, oy, onRat);
    if (held || change.amount > 0) poseGripHand(gx + (x - gx) * (1 - k), gy + (y - gy) * (1 - k), gp, dt);
    if (held) {
      const t = tail.point(tail.at);
      input = { u: t.u, v: t.v, zone: 'tail', pressure: pressure * .74, dx: vx, dy: vy, axisX: t.tx, axisY: t.ty, length: .029, width: t.radius * .76, pads: [] };
    } else if (onRat) {
      input = rat.contact(view, openHand.pads(), pressure * (1 - altitude), vx, vy);
    }
  } else change = { held: false, amount: 0, t: 1, from: 0, duration: .28 };
  if (tail.amount < .002 && !tail.grip) backToBody = false;

  rat.step(dt, input, calmer());
  rat.build(view, dt);

  renderer.begin(view);
  renderer.drawImage(roomTexture, view.roomX, view.roomY, view.roomW, view.roomH);
  const ratLayers = rat.layers();
  renderer.shadow(ratLayers, {
    scale: .28, blur: Math.max(.8, view.w * .00135) / .28 * .55, color: [.22, .137, .086],
    layers: [{ alpha: .29, dx: view.w * .0018, dy: view.h * .007 }],
  });
  renderer.drawMeshes(ratLayers);
  if (visible) {
    const hands = [];
    if (blend < 1) { openHand.build(); hands.push(openHand.layer(1 - blend)); }
    if (blend > 0) { gripHand.build(); hands.push(gripHand.layer(blend)); }
    const w = view.width;
    const a = blend > 0 ? 0 : altitude;
    renderer.shadow(hands, {
      scale: .34, blur: Math.max(.72, w * .0013) / .34 * .55, color: [.216, .153, .114],
      layers: [{ alpha: .21, dx: w * (.003 + .004 * a), dy: w * (.004 + .008 * a) }, { alpha: .28 * (1 - a), dx: w * .0008, dy: w * .00155 }],
    });
    renderer.drawMeshes(hands);
  }
  if (night) renderer.moonlight();
  sound.update(input?.pressure ?? 0);
}

let last = 0;
function frame(ms) {
  requestAnimationFrame(frame);
  if (!ready || !view || document.hidden) { last = 0; return; }
  const elapsed = ms - last;
  // nothing moves while the hand is resting or away: 30 fps is plenty
  const idle = (mode === 'rest' || mode === 'away') && !rat.tail.moving() && !dirty;
  if (last && idle && elapsed < 32) return;
  const dt = last ? clamp(elapsed / 1000, .001, .075) : 1 / 60;
  last = ms; dirty = false;
  simulate(dt);
  draw(dt);
}

// ---------------------------------------------------------------- sound, fullscreen
soundButton.addEventListener('click', async () => {
  if (soundButton.disabled) return;
  soundButton.disabled = true;
  try { soundButton.setAttribute('aria-checked', String(await sound.toggle())); }
  catch { notice.textContent = 'Could not play sound.'; }
  finally { soundButton.disabled = false; }
});
if (window.RAT_SOUND_URL) sound.useClip(window.RAT_SOUND_URL);

const page = viewer.parentElement;
let lockedNatively = false;
function syncFullscreen() {
  const sideways = viewer.classList.contains('landscape');
  const on = sideways || document.fullscreenElement === viewer || viewer.classList.contains('is-full');
  const mobile = sideways || (!on && touchScreen.matches);
  expand.setAttribute('aria-pressed', String(on));
  expand.setAttribute('aria-label', mobile ? (on ? 'Exit landscape' : 'Enter landscape') : (on ? 'Exit fullscreen' : 'Enter fullscreen'));
  expand.querySelector('use').setAttribute('href', on ? '#i-exit' : mobile ? '#i-rotate' : '#i-full');
  root.classList.toggle('is-full-page', on);
  layout();
}
function leaveLandscape() {
  viewer.classList.remove('landscape');
  if (lockedNatively) { lockedNatively = false; try { screen.orientation?.unlock(); } catch {} }
  syncFullscreen();
}
expand.addEventListener('click', async () => {
  if (viewer.classList.contains('landscape')) {
    leaveLandscape();
    if (document.fullscreenElement === page) await document.exitFullscreen().catch(() => {});
  } else if (document.fullscreenElement === viewer) await document.exitFullscreen();
  else if (viewer.classList.contains('is-full')) viewer.classList.remove('is-full');
  else if (touchScreen.matches) {
    viewer.classList.add('landscape'); syncFullscreen();
    if (document.fullscreenEnabled && typeof screen.orientation?.lock === 'function') {
      try {
        await page.requestFullscreen();
        if (!viewer.classList.contains('landscape')) { if (document.fullscreenElement === page) await document.exitFullscreen(); return; }
        if (document.fullscreenElement === page) { lockedNatively = true; await screen.orientation.lock('landscape'); }
      } catch { /* the rotated layout works without a native lock */ }
    }
  } else {
    try { await viewer.requestFullscreen(); } catch { viewer.classList.add('is-full'); }
  }
  syncFullscreen();
});
document.addEventListener('fullscreenchange', () => {
  if (lockedNatively && document.fullscreenElement !== page) leaveLandscape(); else syncFullscreen();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (viewer.classList.contains('landscape')) { expand.click(); return; }
  if (viewer.classList.contains('is-full')) { viewer.classList.remove('is-full'); syncFullscreen(); }
});
portrait.addEventListener('change', syncFullscreen);
touchScreen.addEventListener('change', syncFullscreen);
syncFullscreen();
start();
requestAnimationFrame(frame);
// for automated checks
window.__petTheRat = { get state() { return { mode, pad, altitude, pressure, view, area, held: !!rat?.tail.grip, open: openHand && { ...openHand.pose }, grip: gripHand && { ...gripHand.pose } }; } };
