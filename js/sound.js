// A contented rat: soft bursts of "bruxing" (gentle teeth chattering) over a
// quiet breathy bed, synthesised once into a looping buffer. Louder the
// firmer the stroke, silent when muted or when the page is hidden.

function seeded(seed) {
  return () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
}

function chatterClip(ctx) {
  const rate = 24000, seconds = 8, n = rate * seconds;
  const buffer = ctx.createBuffer(1, n, rate), out = buffer.getChannelData(0);
  const rnd = seeded(20261128);
  // breath bed: band-limited noise rising and falling with each breath
  let lp = 0, hp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const breath = .5 + .5 * Math.sin(2 * Math.PI * t / 1.6 - 1);
    const white = rnd() * 2 - 1;
    lp += .09 * (white - lp); hp = lp - hp * .2;
    out[i] = hp * .05 * (.25 + .75 * breath * breath);
  }
  // chattering: bursts of tiny clicks, each a short ringing tick
  let t = .15;
  while (t < seconds - .4) {
    const burst = .55 + rnd() * 1.1, clicksPerSecond = 9 + rnd() * 6;
    const end = Math.min(seconds - .3, t + burst);
    while (t < end) {
      const start = Math.floor(t * rate), freq = 2600 + rnd() * 1300, decay = .0016 + rnd() * .0012;
      const level = (.14 + rnd() * .12) * Math.sin(Math.PI * (1 - (end - t) / burst)) ** .5;
      const ring = Math.floor(decay * 6 * rate);
      for (let k = 0; k < ring && start + k < n; k++) {
        const s = k / rate;
        out[start + k] += level * Math.exp(-s / decay) * (Math.sin(2 * Math.PI * freq * s) * .7 + (rnd() * 2 - 1) * .3);
      }
      t += (1 / clicksPerSecond) * (.75 + rnd() * .5);
    }
    t += .25 + rnd() * .55;
  }
  // a couple of soft, short squeaks
  for (const at of [2.3, 6.1]) {
    const len = .11, start = Math.floor(at * rate);
    for (let k = 0; k < len * rate; k++) {
      const s = k / rate, f = 2100 + 900 * Math.sin(Math.PI * s / len);
      const env = Math.sin(Math.PI * s / len) ** 2;
      out[start + k] += .05 * env * Math.sin(2 * Math.PI * f * s + 3 * Math.sin(2 * Math.PI * 40 * s));
    }
  }
  // fade the loop seam
  const fade = Math.floor(.05 * rate);
  for (let i = 0; i < fade; i++) { const g = i / fade; out[i] *= g; out[n - 1 - i] *= g; }
  return buffer;
}

export class RatSound {
  constructor() { this.enabled = false; this.level = -1; }

  async toggle() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) throw new Error('no audio');
      this.ctx = new AudioCtx();
      const src = this.ctx.createBufferSource();
      const recorded = this.clip ? await this.decode() : null;
      src.buffer = recorded || chatterClip(this.ctx);
      src.loop = true;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
      const tone = this.ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = recorded ? 3400 : 5200;
      src.connect(tone).connect(this.gain).connect(this.ctx.destination);
      src.start();
    }
    await this.ctx.resume();
    this.enabled = !this.enabled;
    this.update(0, true);
    return this.enabled;
  }

  // Optional recorded clip (URL); falls back to the synthesised one.
  useClip(url) { this.clip = url; }
  async decode() {
    try {
      const data = await (await fetch(this.clip)).arrayBuffer();
      return await this.ctx.decodeAudioData(data);
    } catch { return null; }
  }

  update(pressure, now = false) {
    if (!this.ctx || !this.gain) return;
    const level = this.enabled && !document.hidden ? .05 + .58 * pressure : 0;
    if (now || Math.abs(level - this.level) > .008) {
      this.level = level;
      this.gain.gain.setTargetAtTime(level, this.ctx.currentTime, now ? .1 : .24);
    }
  }
}
