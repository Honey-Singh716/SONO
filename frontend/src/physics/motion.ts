/**
 * Reusable motion-physics primitives.
 * Semi-implicit Euler integration, spring-damper forces, gravity,
 * pairwise repulsion and angular momentum — all delta-time based so
 * behaviour is frame-rate independent.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Body {
  pos: Vec2;
  vel: Vec2;
  /** target the body springs toward */
  anchor: Vec2;
  /** current rendered angle */
  rot: number;
  /** angular velocity */
  vrot: number;
  /** target angle */
  rotTarget: number;
  /** 0..1 how settled the body is (drives opacity/scale polish) */
  settled: number;
  landed: boolean;
  mass: number;
  radius: number; // collision/repulsion radius (normalized units)
}

export interface PhysicsParams {
  gravity: number;       // px/s^2 equivalent in normalized space
  stiffness: number;     // spring toward anchor
  damping: number;       // velocity damping 0..1-ish
  repulsion: number;     // pairwise push strength
  maxSpeed: number;
  angularDamping: number;
}

export const DEFAULT_PHYSICS: PhysicsParams = {
  gravity: 900,
  stiffness: 60,
  damping: 0.86,
  repulsion: 0.9,
  maxSpeed: 4,
  angularDamping: 0.92,
};

/** scale physics feel by song tempo/intensity (0.5 slow .. 1.6 fast) */
export function physicsForSong(speed: number, intensity: number): PhysicsParams {
  const s = Math.min(1.7, Math.max(0.45, speed));
  const i = Math.min(1, Math.max(0.15, intensity));
  return {
    gravity: 900 * (0.6 + s * 0.45),
    stiffness: 60 * (0.7 + s * 0.5),
    damping: Math.min(0.94, 0.82 + s * 0.05),
    repulsion: 0.55 + i * 0.7,
    maxSpeed: 3 + s * 2.2,
    angularDamping: Math.min(0.95, 0.9 + s * 0.03),
  };
}

export function makeBody(x: number, y: number, radius: number): Body {
  return {
    pos: { x, y },
    vel: { x: 0, y: 0 },
    anchor: { x, y },
    rot: 0,
    vrot: 0,
    rotTarget: 0,
    settled: 0,
    landed: false,
    mass: 1,
    radius,
  };
}

/**
 * Advance one body by dt seconds.
 * Forces: gravity until landed, spring toward anchor, pairwise repulsion
 * applied externally via `repel()` before calling this.
 */
export function stepBody(b: Body, p: PhysicsParams, dt: number) {
  dt = Math.min(dt, 1 / 20); // clamp huge frames (tab switch)
  const k = 60 * dt; // frame-normalized spring

  // spring toward anchor (always on — gives weight even after landing)
  const ax = (b.anchor.x - b.pos.x) * p.stiffness * k * 0.016;
  const ay = (b.anchor.y - b.pos.y) * p.stiffness * k * 0.016;
  b.vel.x += ax;
  b.vel.y += ay;

  // gravity only while airborne
  if (!b.landed) b.vel.y += p.gravity * 0.00028 * dt * 60;

  // integrate
  b.pos.x += b.vel.x * dt * 60;
  b.pos.y += b.vel.y * dt * 60;

  // damping
  b.vel.x *= Math.pow(p.damping, dt * 60);
  b.vel.y *= Math.pow(p.damping, dt * 60);
  const sp = Math.hypot(b.vel.x, b.vel.y);
  if (sp > p.maxSpeed) {
    b.vel.x = (b.vel.x / sp) * p.maxSpeed;
    b.vel.y = (b.vel.y / sp) * p.maxSpeed;
  }

  // landing detection: close to anchor & slow
  const d = Math.hypot(b.anchor.x - b.pos.x, b.anchor.y - b.pos.y);
  if (!b.landed && d < 0.035 && Math.hypot(b.vel.x, b.vel.y) < 0.6) {
    b.landed = true;
    b.vel.x *= 0.3;
    b.vel.y *= 0.3;
  }
  if (b.landed && d > 0.09) b.landed = false; // anchor moved (seek/new layout)

  // rotation: spring toward target with angular momentum
  const rv = (b.rotTarget - b.rot) * 0.12 * k;
  b.vrot = (b.vrot + rv) * Math.pow(p.angularDamping, dt * 60);
  b.rot += b.vrot * dt * 60;

  // settled metric for polish
  const speedN = Math.min(1, Math.hypot(b.vel.x, b.vel.y) / 1.5);
  b.settled += ((b.landed ? 1 - speedN : 0) - b.settled) * Math.min(1, dt * 8);
}

/** pairwise soft repulsion between bodies (normalized coords) */
export function repel(bodies: Body[], p: PhysicsParams) {
  const n = bodies.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = bodies[i], b = bodies[j];
      const dx = b.pos.x - a.pos.x;
      const dy = b.pos.y - a.pos.y;
      const minD = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD * minD && d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = ((minD - d) / minD) * p.repulsion * 0.5;
        const nx = dx / d, ny = dy / d;
        a.vel.x -= nx * push; a.vel.y -= ny * push;
        b.vel.x += nx * push; b.vel.y += ny * push;
        // slight angular kick for organic feel
        a.vrot += (ny * push) * 0.15;
        b.vrot -= (ny * push) * 0.15;
      }
    }
  }
}

/** spawn velocity for a word dropping in (normalized units /s) */
export function dropVelocity(seed: number, intensity: number): Vec2 {
  const s = Math.abs(Math.sin(seed * 91.7));
  return { x: (s - 0.5) * 0.4 * intensity, y: -0.4 - s * 0.5 * intensity };
}

/** deterministic pseudo-random 0..1 */
export function prand(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
