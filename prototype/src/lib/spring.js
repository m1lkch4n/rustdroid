// Damped harmonic oscillator used by the 2.5D scene, rail liquid pill and voxels.
// Semi-implicit Euler; dt is clamped by callers (<= 34 ms).

export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(min, max, value) {
  const t = clamp((value - min) / (max - min || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

export class Spring {
  constructor(value = 0, k = 80, z = 0.6) {
    this.x = value;
    this.v = 0;
    this.k = k;
    this.z = z;
    this.target = value;
  }

  kick(dv) {
    this.v += dv;
    return this;
  }

  snap(value) {
    this.x = value;
    this.v = 0;
    this.target = value;
    return this;
  }

  // dampOverride lets reduced-motion run the same spring critically damped.
  step(dt, target = this.target, dampOverride = null) {
    this.target = target;
    const z = dampOverride == null ? this.z : Math.max(this.z, dampOverride);
    const c = 2 * z * Math.sqrt(this.k);
    const a = this.k * (this.target - this.x) - c * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
    return this.x;
  }
}
