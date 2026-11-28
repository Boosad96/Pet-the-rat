export const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const ease = x => { x = clamp(x); return x * x * (3 - 2 * x); };
// Exponential approach of `value` toward `target` with time constant `tau` seconds.
export const approach = (value, target, dt, tau) => value + (target - value) * (1 - Math.exp(-dt / tau));
export const bell = x => Math.exp(-x * x);
export const gauss2 = (x, y) => Math.exp(-x * x - y * y);
// Damped spring integrated in small steps; state holds value and velocity.
export function spring(state, key, target, dt, hz, damping) {
  const steps = Math.max(1, Math.ceil(dt * 150)), h = dt / steps, w = 2 * Math.PI * hz, v = key + 'V';
  for (let i = 0; i < steps; i++) {
    state[v] += (w * w * (target - state[key]) - 2 * damping * w * state[v]) * h;
    state[key] += state[v] * h;
  }
}
