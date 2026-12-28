// Horizon 2.5D Liquid / Spring background layer (WebGL2, 2 draw calls).
// Scene pass -> FBO, post pass (tilt-shift blur, vignette, grain) -> canvas.
// Open-source art (see CREDITS.md): official rust-lang/rust-artwork logo
// (CC-BY 4.0) and Pixel Perfection CE grass textures (CC-BY-SA 4.0).
import { useEffect, useRef, useState } from 'react';
import { Spring, clamp, lerp, smoothstep } from '../lib/spring.js';
import { VERT, SCENE_FRAG, POST_FRAG } from './shaders.js';
import atlasUrl from '../assets/minecraft/grass_atlas.png';
import voxelAtlasUrl from '../assets/minecraft/voxel_atlas.png';
import rustGearUrl from '../assets/rust/rust-gear.png';
import rustRUrl from '../assets/rust/rust-r.png';

const SCENE_UNIFORMS = [
  'uRes', 'uTime', 'uAmbient', 'uFx', 'uAnchor', 'uBlockPos', 'uGearPos',
  'uBlockScale', 'uGearScale', 'uBlockStretch', 'uGearStretch', 'uBlockBlur',
  'uGearBlur', 'uSplit', 'uCool', 'uData', 'uGearAngle', 'uRGlow',
  'uGearFront', 'uHold', 'uFxActive', 'uGearLod', 'uRLod', 'uPtr',
  'uBootArc', 'uBootMode', 'uBootPulse', 'uEngSel', 'uInstSel', 'uVoxSel',
  'uRouteNode', 'uPacketSpeed', 'uSpinFx',
  'uVoxels[0]', 'uImpulses[0]', 'uAtlas', 'uVoxelAtlas', 'uRustGear', 'uRustR',
];
const POST_UNIFORMS = ['uScene', 'uRes', 'uTime', 'uGrain'];

const BASE_SPIN = { play: 0.20, instances: 0.36, servers: 0.55, engine: 0.26 };
const TOOTH_STEP = (Math.PI * 2) / 32; // one cog of the official 32-tooth Rust ring
const ENGINE_TURN = 5 * TOOTH_STEP;     // 56.25 deg, exactly 5 teeth
const NODE_DX = [-0.13, 0.04, 0.21];
const NODE_DY = [-0.172, -0.205, -0.172];
// HOST-IPC stages (canonical) plus legacy prototype names for old payloads.
const STAGE_ARC = {
  STANDBY: 0,
  REQUEST_ACCEPTED: 0.06,
  LOADING_ASSETS: 0.52,
  ENGINE_STARTING: 0.84,
  FIRST_FRAME: 0.94,
  RUNNING: 1,
  DONE: 1,
  ERROR: 0,
  'COMPILING SHADERS': 0.12,
  'LOADING ASSETS': 0.52,
  'LINKING NATIVES': 0.88,
};

// Composition targets in height-normalized coordinates (y up, origin center).
function targetsFor(section, aspect, width = 9999) {
  // block center at ~69% of viewport width; nudged right on very narrow windows (≤760px)
  const bx0 = 0.19 * aspect + (width <= 760 ? 0.04 : 0);
  if (section === 'instances') {
    return { bx: bx0, by: 0.01, bs: 0.86, gx: bx0 + 0.33, gy: 0.115, gs: 0.72 };
  }
  if (section === 'servers') {
    return { bx: bx0 - 0.09, by: 0.0, bs: 0.82, gx: bx0 + 0.17, gy: 0.055, gs: 0.78 };
  }
  if (section === 'engine') {
    return { bx: bx0 + 0.30, by: 0.105, bs: 0.62, gx: bx0 + 0.055, gy: 0.02, gs: 1.15 };
  }
  return { bx: bx0, by: 0.0, bs: 1.0, gx: bx0 + 0.28, gy: 0.065, gs: 0.78 };
}

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    // eslint-disable-next-line no-console
    console.error(`LiquidScene ${label} shader: ${gl.getShaderInfoLog(sh)}`);
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function link(gl, vsSrc, fsSrc, label) {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, `${label} vertex`);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, `${label} fragment`);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    // eslint-disable-next-line no-console
    console.error(`LiquidScene ${label} program: ${gl.getProgramInfoLog(prog)}`);
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function collectUniforms(gl, prog, names) {
  const map = {};
  for (const name of names) map[name] = gl.getUniformLocation(prog, name);
  return map;
}

// Static fallback when WebGL2 is unavailable. Purely decorative, aria-hidden.
function SceneFallback() {
  return (
    <div className="scene-fallback" aria-hidden="true">
      <svg className="scene-fallback__block" viewBox="0 0 132 132" aria-hidden="true">
        <polygon points="66,6 126,36 66,66 6,36" fill="var(--scene-moss)" />
        <polygon points="66,6 126,36 66,52 6,36" fill="var(--scene-moss-hi)" opacity="0.65" />
        <polygon points="6,36 66,66 66,126 6,96" fill="var(--scene-earth)" />
        <polygon points="66,66 126,36 126,96 66,126" fill="var(--surface-2)" />
        <polyline points="6,36 66,66 126,36" fill="none" stroke="var(--scene-steel)" strokeOpacity="0.35" />
        <polyline points="66,66 126,36 126,96" fill="none" stroke="var(--scene-rust)" strokeOpacity="0.6" />
      </svg>
      {/* Official Rust logo artwork (rust-lang/rust-artwork, CC-BY 4.0) */}
      <svg className="scene-fallback__gear" viewBox="0 0 106 106" aria-hidden="true">
        <defs>
          <polygon id="fb-cog" points="46,3 51,0 46,-3" fill="currentColor" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
          <polygon id="fb-mount" points="-7,-42 0,-35 7,-42" fill="currentColor" stroke="currentColor" strokeWidth="6" strokeLinejoin="round" />
          <mask id="fb-holes">
            <rect x="-60" y="-60" width="120" height="120" fill="var(--paper-hover)" />
            {Array.from({ length: 5 }, (_, k) => (
              <circle key={k} cy="-40" r="3" transform={`rotate(${k * 72})`} fill="var(--scene-deep)" />
            ))}
          </mask>
        </defs>
        <g transform="translate(53,53)">
          <g mask="url(#fb-holes)" style={{ color: 'var(--scene-steel)' }}>
            <circle r="43" fill="none" stroke="currentColor" strokeWidth="9" />
            {Array.from({ length: 32 }, (_, k) => (
              <use key={k} href="#fb-cog" transform={`rotate(${k * 11.25})`} />
            ))}
            {Array.from({ length: 5 }, (_, k) => (
              <use key={k} href="#fb-mount" transform={`rotate(${k * 72})`} />
            ))}
          </g>
          <g transform="translate(0.5,0.5)" style={{ color: 'var(--scene-rust)' }}>
            <path
              fill="currentColor"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinejoin="round"
              d="M -9,-15 H 4 C 12,-15 12,-7 4,-7 H -9 Z M -40,22 H 0 V 11 H -9 V 3 H 1 C 12,3 6,22 15,22 H 40 V 3 H 34 V 5 C 34,13 25,12 24,7 C 23,2 19,-2 18,-2 C 33,-10 24,-26 12,-26 H -35 V -15 H -25 V 11 H -40 Z"
            />
          </g>
        </g>
      </svg>
    </div>
  );
}

export default function LiquidScene({
  section,
  reduceMotion,
  launchHeld,
  launchStatus = 'idle',
  progress = 0,
  bootStage = 'STANDBY',
  activeInstanceIndex = 0,
  selectedServerIndex = 0,
  selectedServer = null,
  engineValues = { backend: 'VULKAN', present: 'MAILBOX', msaa: '2X' },
  paused = false,
  sceneApiRef,
  onMetrics,
}) {
  const canvasRef = useRef(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const wakeRef = useRef(null);
  const propsRef = useRef({});
  propsRef.current = {
    section,
    reduceMotion,
    launchHeld,
    launchStatus,
    progress,
    bootStage,
    activeInstanceIndex,
    selectedServerIndex,
    selectedServer,
    engineValues,
    paused,
  };
  const metricsRef = useRef(onMetrics);
  metricsRef.current = onMetrics;

  // Any React update may change the static picture (reduced mode); wake checks a
  // signature that excludes per-frame progress so reduced motion stays still.
  useEffect(() => {
    wakeRef.current?.();
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      setFailed(true);
      return undefined;
    }
    const sceneProg = link(gl, VERT, SCENE_FRAG, 'scene');
    const postProg = link(gl, VERT, POST_FRAG, 'post');
    if (!sceneProg || !postProg) {
      setFailed(true);
      return undefined;
    }
    const sceneU = collectUniforms(gl, sceneProg, SCENE_UNIFORMS);
    const postU = collectUniforms(gl, postProg, POST_UNIFORMS);

    const vao = gl.createVertexArray();
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    let fboOk = false;
    let texW = 0;
    let texH = 0;
    let texAtlas = null;
    let texVoxel = null;
    let texGear = null;
    let texR = null;
    let assetsReady = false;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // ---------- simulation state
    const S = (v, k, z) => new Spring(v, k, z);
    const sim = {
      aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight),
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      dpr: 1,
      quality: 1,
      time: 0,
      bx: S(0, 58, 0.62), by: S(0, 58, 0.62),
      gx: S(0, 50, 0.58), gy: S(0, 50, 0.58),
      bs: S(1, 75, 0.52), gs: S(0.78, 75, 0.52),
      split: S(0, 62, 0.60), cool: S(0, 42, 0.72), data: S(0, 46, 0.65),
      gearFront: S(0, 60, 0.70),
      rGlow: S(0.16, 55, 0.50), rPulse: S(0, 60, 0.42),
      spinVel: S(0.20, 5.5, 0.72), extraAngle: S(0, 62, 0.45), gearAngle: 0.6,
      hold: S(0, 34, 0.74),
      ptrX: S(0, 22, 0.85), ptrY: S(0, 22, 0.85),
      ptrTX: 0, ptrTY: 0,
      // boot choreography springs
      bootArc: S(0, 30, 0.84), bootMode: S(0, 46, 0.80), bootPulse: S(0, 42, 0.42),
      bootFocus: S(0, 40, 0.80), bootVoxel: S(0, 65, 0.58),
      bootAlign: S(0, 92, 0.50), stamp: S(0, 200, 0.34), spinBurst: S(0, 12, 0.70),
      voxels: [0, 1, 2, 3].map((i) => ({
        x: S(0, 38, 0.42), y: S(-0.22, 38, 0.42), s: S(1, 60, 0.50), seeded: false,
      })),
      impulses: [0, 1, 2, 3].map(() => ({ x: 0, y: 0, age: 99, strength: 0 })),
      prevSection: null,
      prevStatus: null,
      prevStage: null,
      prevEngine: null,
      snapped: false,
      anchor: [0.35, 0.02],
    };

    const voxelData = new Float32Array(16);
    const impulseData = new Float32Array(16);

    let disposed = false;
    let raf = 0;
    let last = performance.now();
    let dirty = true;
    let fpsFrames = 0;
    let fpsTime = 0;
    let emaMs = 16.7;
    let governorTime = 0;
    let slowWindows = 0;
    let goodWindows = 0;
    let lastQualityChange = -1e9;
    let lastWakeKey = '';

    const adv = (s, target, dt, reduced) => {
      if (reduced) {
        s.x = target;
        s.v = 0;
        s.target = target;
      } else {
        s.step(dt, target);
      }
    };

    const stateKey = () => {
      const p = propsRef.current;
      const e = p.engineValues || {};
      return [
        p.section, p.reduceMotion ? 1 : 0, p.launchStatus, p.bootStage,
        p.activeInstanceIndex, p.selectedServerIndex,
        e.backend, e.present, e.msaa,
        p.paused ? 1 : 0,
        p.selectedServer ? p.selectedServer.ping : 0,
      ].join('|');
    };

    const loadImage = (url) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`asset load failed: ${url}`));
        img.src = url;
      });

    const initTextures = async () => {
      try {
        const [imgAtlas, imgVoxel, imgGear, imgR] = await Promise.all([
          loadImage(atlasUrl),
          loadImage(voxelAtlasUrl),
          loadImage(rustGearUrl),
          loadImage(rustRUrl),
        ]);
        if (disposed) return;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        const upload = (img, nearest, mip) => {
          const t = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            nearest ? gl.NEAREST : mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
          );
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          if (mip) gl.generateMipmap(gl.TEXTURE_2D);
          return t;
        };
        texAtlas = upload(imgAtlas, true, false);
        texVoxel = upload(imgVoxel, true, false);
        texGear = upload(imgGear, false, true);
        texR = upload(imgR, false, true);
        assetsReady = true;
        setReady(true);
        wake(true);
      } catch {
        if (!disposed) setFailed(true);
      }
    };

    const resize = () => {
      const cssW = Math.max(1, canvas.clientWidth || window.innerWidth);
      const cssH = Math.max(1, canvas.clientHeight || window.innerHeight);
      const rawDpr = window.devicePixelRatio || 1;
      const budgetDpr = Math.sqrt(1350000 / (cssW * cssH));
      const cap = Math.min(1.5, Math.max(0.8, budgetDpr));
      const baseDpr = Math.min(rawDpr, cap);
      const dpr = Math.max(0.55, baseDpr * sim.quality);
      const pw = Math.max(2, Math.round(cssW * dpr));
      const ph = Math.max(2, Math.round(cssH * dpr));
      sim.width = cssW;
      sim.height = cssH;
      sim.aspect = cssW / cssH;
      sim.dpr = dpr;
      sim.anchor[0] = 0.19 * sim.aspect + 0.12 + (cssW <= 760 ? 0.04 : 0);
      sim.anchor[1] = 0.02;
      if (canvas.width !== pw || canvas.height !== ph || texW !== pw || texH !== ph) {
        canvas.width = pw;
        canvas.height = ph;
        texW = pw;
        texH = ph;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        fboOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    };
    resize();

    const toNormalized = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left - rect.width * 0.5) / Math.max(1, rect.height),
        y: -(clientY - rect.top - rect.height * 0.5) / Math.max(1, rect.height),
      };
    };

    // One clean impulse per user action: no wave / push / parallax in reduced motion.
    const fireImpulse = (clientX, clientY, strength = 1) => {
      if (propsRef.current.reduceMotion) return;
      const pt = toNormalized(clientX, clientY);
      let slot = sim.impulses[0];
      for (const imp of sim.impulses) if (imp.age > slot.age) slot = imp;
      slot.x = pt.x;
      slot.y = pt.y;
      slot.age = 0;
      slot.strength = clamp(strength, 0.2, 1.35);
      const s = slot.strength;
      const push = (sx, sy, xs, ys, gain) => {
        const dx = sx - pt.x;
        const dy = sy - pt.y;
        const d = Math.hypot(dx, dy) + 0.14;
        const f = (Math.exp(-d / 0.62) * s * gain) / d;
        xs.v += dx * f * 0.95;
        ys.v += dy * f * 0.95;
      };
      push(sim.bx.x, sim.by.x, sim.bx, sim.by, 1.0);
      push(sim.gx.x, sim.gy.x, sim.gx, sim.gy, 1.0);
      for (const vx of sim.voxels) push(vx.x.x, vx.y.x, vx.x, vx.y, 1.0);
      sim.spinVel.v += s * 1.7;
      sim.rPulse.v += s * 1.9;
      sim.bs.v -= 0.06 * s;
    };

    if (sceneApiRef) {
      sceneApiRef.current = {
        impulse: fireImpulse,
        getState: () => ({
          aspect: sim.aspect, dpr: sim.dpr, quality: sim.quality,
          bootArc: sim.bootArc.x, gearAngle: sim.gearAngle + sim.extraAngle.x + sim.bootAlign.x,
          split: sim.split.x, data: sim.data.x, gearFront: sim.gearFront.x,
          spinVel: sim.spinVel.x, arcMode: sim.bootMode.x,
        }),
      };
    }

    const isInteractive = (target) =>
      !!(target && target.closest && target.closest('button, a, input, select, textarea, [data-jelly], .launch-btn, dialog'));

    const onPointerDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (isInteractive(e.target)) return; // controls send exactly one impulse on release
      fireImpulse(e.clientX, e.clientY, 0.92);
    };
    const onPointerMove = (e) => {
      if (e.pointerType !== 'mouse') return;
      if (propsRef.current.reduceMotion) return;
      const rect = canvas.getBoundingClientRect();
      sim.ptrTX = clamp(((e.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
      sim.ptrTY = clamp(-((e.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
    };
    const onResize = () => {
      resize();
      wake(true);
    };
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('resize', onResize);

    const onContextLost = (e) => {
      e.preventDefault();
      setFailed(true);
    };
    canvas.addEventListener('webglcontextlost', onContextLost);
    initTextures();

    const stretchOf = (xs, ys, gain, cap, phase, t, amb) => {
      const sp = Math.hypot(xs.v, ys.v);
      const st = Math.min(cap, sp * gain);
      const ang = sp > 1e-4 ? Math.atan2(ys.v, xs.v) : 0;
      const br = 1 + 0.012 * Math.sin(t * 1.15 + phase) * amb;
      const br2 = 1 + 0.012 * Math.sin(t * 1.30 + phase + 1.0) * amb;
      return { sx: (1 + st) * br, sy: (1 - 0.5 * st) * br2, ang };
    };

    const stepSim = (dt) => {
      const props = propsRef.current;
      const sec = props.section;
      const reduced = props.reduceMotion;
      const held = props.launchHeld;
      const status = props.launchStatus || 'idle';
      const stage = props.bootStage || 'STANDBY';
      const progress = clamp(Number(props.progress) || 0, 0, 1);
      const engineValues = props.engineValues || {};
      const activeIdx = clamp(props.activeInstanceIndex ?? 0, 0, 2);
      const serverIdx = clamp(props.selectedServerIndex ?? 0, 0, 2);
      const amb = reduced ? 0 : 1;
      if (!reduced) sim.time += dt;
      const t = sim.time;
      const T = targetsFor(sec, sim.aspect, sim.width);
      const running = status === 'running';
      const done = status === 'done';

      // ---------- one-time section / status snap
      if (!sim.snapped) {
        sim.snapped = true;
        sim.bx.snap(T.bx); sim.by.snap(T.by); sim.gx.snap(T.gx); sim.gy.snap(T.gy);
        sim.bs.snap(T.bs); sim.gs.snap(T.gs);
        sim.split.snap(sec === 'instances' ? 1 : 0);
        sim.cool.snap(sec === 'instances' ? 1 : 0);
        sim.data.snap(sec === 'servers' ? 1 : 0);
        sim.gearFront.snap(sec === 'engine' ? 1 : 0);
        sim.rGlow.snap(sec === 'engine' ? 1 : 0.16);
        sim.spinVel.snap(reduced ? 0 : BASE_SPIN[sec] || 0.2);
        sim.extraAngle.snap(sec === 'engine' ? ENGINE_TURN : 0);
        sim.bootArc.snap(done ? 1 : 0);
        sim.bootMode.snap(running || done ? 1 : 0);
        sim.bootFocus.snap(running || done ? 1 : 0);
        sim.bootVoxel.snap(running && (stage === 'LOADING_ASSETS' || stage === 'LOADING ASSETS') ? 1 : 0);
        sim.hold.snap(0);
        sim.prevSection = sec;
        sim.prevStatus = status;
        sim.prevStage = stage;
        sim.prevEngine = `${engineValues.backend}|${engineValues.present}|${engineValues.msaa}`;
      }

      // ---------- event reactions
      if (sim.prevSection !== sec) {
        const prev = sim.prevSection;
        sim.prevSection = sec;
        if (prev !== null && !reduced) {
          sim.bx.v += (T.bx - sim.bx.x) * 1.05;
          sim.by.v += (T.by - sim.by.x) * 1.05;
          sim.gx.v += (T.gx - sim.gx.x) * 0.95;
          sim.gy.v += (T.gy - sim.gy.x) * 0.95;
        }
        sim.extraAngle.target = sec === 'engine' ? ENGINE_TURN : 0;
        if (sec === 'engine' && prev !== null && prev !== 'engine' && !reduced) {
          sim.gs.v += 0.85;
          sim.rPulse.v += 1.25;
        } else if (prev === 'engine' && sec !== 'engine' && !reduced) {
          sim.rPulse.v += 0.4;
        }
      }

      const engKey = `${engineValues.backend}|${engineValues.present}|${engineValues.msaa}`;
      if (sim.prevEngine !== engKey) {
        sim.prevEngine = engKey;
        if (sec === 'engine' && !reduced) {
          sim.spinVel.v += 1.5; // small inertia pulse when a native render option changes
          sim.rPulse.v += 0.35;
        }
      }

      if (sim.prevStatus !== status) {
        const prev = sim.prevStatus;
        sim.prevStatus = status;
        if (running && prev !== 'running') {
          // boot start: wind-up charge carries into the initial spin
          if (!reduced) {
            sim.spinVel.v += 1.4 + 3.2 * clamp(sim.hold.x, 0, 1);
            sim.rPulse.v += 0.85;
            sim.spinBurst.v += 1.1;
          }
          sim.bootAlign.target = 0;
        } else if (done) {
          // completion: one crisp R flash, block squash-stamp, closed arc, tooth alignment
          if (!reduced) {
            sim.rPulse.v += 3.4;
            sim.stamp.v += 6.5;
            sim.by.v -= 0.22;
            sim.bootPulse.v += 2.4;
            sim.spinBurst.v += 1.0;
          }
        } else if (prev === 'running' && !running && !done) {
          // abort: spin decays to idle, arc drains, R fades
          if (!reduced) sim.spinBurst.x *= 0.4;
        }
      }

      if (sim.prevStage !== stage) {
        sim.prevStage = stage;
        if (running && !reduced) {
          sim.rPulse.v += 1.15; // short R impulse at every boot stage change
          sim.bootPulse.v += 1.2;
        }
      }

      // ---------- targets
      sim.hold.target = !reduced && held && status !== 'running' ? 1 : 0;
      const ptrActive = reduced ? 0 : 1;
      sim.ptrX.target = sim.ptrTX * ptrActive;
      sim.ptrY.target = sim.ptrTY * ptrActive;

      const bobB = Math.sin(t * 0.95 + 0.4) * 0.007 * amb * (1 - 0.7 * sim.bootFocus.x);
      const bobG = Math.sin(t * 0.82 + 2.0) * 0.009 * amb * (1 - 0.7 * sim.bootFocus.x);
      const breathB = Math.sin(t * 0.6 + 0.2) * 0.005 * amb;
      const breathG = Math.sin(t * 0.7 + 1.7) * 0.006 * amb;
      // wind-up on hold: gear pushes slightly forward/right and grows a touch,
      // staying fully readable (no hiding behind the block).
      const holdNow = reduced ? 0 : sim.hold.x;
      const tbx = T.bx + sim.ptrX.x * 0.012 - breathB * 0.3;
      const tby = T.by + bobB + sim.ptrY.x * 0.008 + breathB * 0.35 - 0.015 * holdNow;
      const tgx = T.gx + sim.ptrX.x * 0.016 + breathG * 0.2 + 0.030 * holdNow;
      const tgy = T.gy + bobG + sim.ptrY.x * 0.010 + breathG * 0.45 + 0.010 * holdNow;
      const tbs = T.bs * (1 + 0.015 * holdNow);
      const tgs = T.gs * (1 + 0.035 * holdNow);

      // boot state targets
      const arcTarget = reduced
        ? running ? (STAGE_ARC[stage] ?? 0.12) : done ? 1 : 0
        : running ? progress
          : done ? 1
            : held ? 0.15 + 0.85 * clamp(sim.hold.x, 0, 1) : 0;
      const bootModeTarget = running || done || held ? 1 : 0;
      const bootFocusTarget = running || done ? 1 : 0;
      const bootVoxelTarget = running && (stage === 'LOADING_ASSETS' || stage === 'LOADING ASSETS') ? 1 : 0;

      // springs ─ position / scale / state
      adv(sim.hold, sim.hold.target, dt, reduced);
      adv(sim.ptrX, sim.ptrX.target, dt, reduced);
      adv(sim.ptrY, sim.ptrY.target, dt, reduced);
      adv(sim.bx, tbx, dt, reduced);
      adv(sim.by, tby, dt, reduced);
      adv(sim.gx, tgx, dt, reduced);
      adv(sim.gy, tgy, dt, reduced);
      adv(sim.bs, tbs, dt, reduced);
      adv(sim.gs, tgs, dt, reduced);
      adv(sim.split, sec === 'instances' ? 1 : 0, dt, reduced);
      adv(sim.cool, sec === 'instances' ? 1 : 0, dt, reduced);
      adv(sim.data, sec === 'servers' ? 1 : 0, dt, reduced);
      adv(sim.gearFront, sec === 'engine' ? 1 : 0, dt, reduced);
      adv(sim.rGlow, sec === 'engine' ? 1.0 : 0.16, dt, reduced);
      if (!reduced) {
        // Bounded blends: crossing 0 stops at 0 instead of rebounding, so the
        // split/cube mode switch happens exactly once per tab change (no flicker).
        if (sim.split.x < 0) { sim.split.x = 0; sim.split.v = 0; }
        if (sim.split.x > 1.1) { sim.split.x = 1.1; if (sim.split.v > 0) sim.split.v = 0; }
        if (sim.data.x < 0) { sim.data.x = 0; sim.data.v = 0; }
        if (sim.data.x > 1.1) { sim.data.x = 1.1; if (sim.data.v > 0) sim.data.v = 0; }
        if (sim.gearFront.x < 0) { sim.gearFront.x = 0; sim.gearFront.v = 0; }
        if (sim.gearFront.x > 1.06) { sim.gearFront.x = 1.06; if (sim.gearFront.v > 0) sim.gearFront.v = 0; }
      }
      adv(sim.bootArc, clamp(arcTarget, 0, 1), dt, reduced);
      adv(sim.bootMode, bootModeTarget, dt, reduced);
      adv(sim.bootFocus, bootFocusTarget, dt, reduced);
      adv(sim.bootVoxel, bootVoxelTarget, dt, reduced);
      adv(sim.rPulse, 0, dt, reduced);
      adv(sim.bootPulse, 0, dt, reduced);
      adv(sim.spinBurst, 0, dt, reduced);
      adv(sim.stamp, 0, dt, reduced);
      sim.extraAngle.target = sec === 'engine' ? ENGINE_TURN : 0;
      adv(sim.extraAngle, sim.extraAngle.target, dt, reduced);

      // rotation / tooth alignment
      const baseSpin = BASE_SPIN[sec] || 0.2;
      let spinTarget;
      if (reduced || done) spinTarget = 0;
      else if (running) {
        spinTarget = 0.55 + progress * 2.6 + sim.hold.x * 2.0 + (stage === 'ENGINE_STARTING' || stage === 'COMPILING SHADERS' ? 0.5 : 0.0);
      } else {
        spinTarget = baseSpin + (held ? 5.2 * sim.hold.x : 0);
      }
      if (reduced) {
        sim.spinVel.x = 0; sim.spinVel.v = 0; sim.spinVel.target = 0;
        const totalNow = sim.gearAngle + sim.extraAngle.x;
        const align = done ? Math.round(totalNow / TOOTH_STEP) * TOOTH_STEP - totalNow : 0;
        sim.bootAlign.x = align; sim.bootAlign.v = 0; sim.bootAlign.target = align;
      } else {
        sim.spinVel.step(dt, spinTarget);
        sim.gearAngle += sim.spinVel.x * dt;
        if (done) {
          // align the total angle to the nearest multiple of one cog (2π/32)
          const totalNoAlign = sim.gearAngle + sim.extraAngle.x;
          const nearest = Math.round(totalNoAlign / TOOTH_STEP) * TOOTH_STEP;
          sim.bootAlign.step(dt, nearest - totalNoAlign);
        } else {
          sim.bootAlign.step(dt, 0);
        }
      }

      // memoryless click impulses age only in motion mode
      for (let i = 0; i < 4; i++) {
        const imp = sim.impulses[i];
        if (imp.strength > 0) {
          imp.age += dt;
          if (imp.age > 2.6) {
            imp.age = 99;
            imp.strength = 0;
          }
        }
        impulseData[i * 4] = imp.x;
        impulseData[i * 4 + 1] = imp.y;
        impulseData[i * 4 + 2] = imp.age;
        impulseData[i * 4 + 3] = imp.strength;
      }

      // voxels: orbit → 2x2 instance cells → relay nodes → retract into the hub
      const mSplit = smoothstep(0.0, 1.0, sim.split.x);
      const mData = smoothstep(0.0, 1.0, sim.data.x);
      const mEng = smoothstep(0.22, 0.86, sim.gearFront.x);
      const bootVx = smoothstep(0.0, 1.0, sim.bootVoxel.x);
      const bxNow = sim.bx.x;
      const byNow = sim.by.x;
      const bsNow = Math.max(0.2, sim.bs.x);
      for (let i = 0; i < 4; i++) {
        const vx = sim.voxels[i];
        // orbit
        const a = t * 0.62 + i * 1.570796 + 0.55;
        const rad = (0.20 + 0.028 * Math.sin(t * 0.7 + i * 1.7)) * bsNow;
        let tx = bxNow + Math.cos(a) * rad * 1.18 + Math.sin(t * 0.5 + i) * 0.010 * amb;
        let ty = byNow - 0.205 * bsNow + Math.sin(a) * rad * 0.34 + Math.sin(t * 1.1 + i * 2.1) * 0.012 * amb;
        let sc = 1.0;
        // instances: 2x2 cells, active cell lifted and larger
        if (mSplit > 0.001) {
          const col = i % 2;
          const row = (i >> 1) % 2;
          const isAct = i === activeIdx;
          const gxSlot = bxNow + 0.255 + (col === 0 ? -0.044 : 0.044);
          const gySlot = byNow - 0.115 + (row === 0 ? 0.048 : -0.048) + (isAct ? 0.012 : 0)
            + Math.sin(t * 1.3 + i * 1.2) * 0.003 * amb;
          tx = lerp(tx, gxSlot, mSplit);
          ty = lerp(ty, gySlot, mSplit);
          sc = lerp(sc, isAct ? 1.22 : 0.94, mSplit);
        }
        // servers: 3 relay nodes + hidden 4th voxel
        if (mData > 0.001) {
          const nx = T.bx + NODE_DX[i];
          const ny = T.by + NODE_DY[i] + Math.sin(t * 1.4 + i * 1.9) * 0.003 * amb;
          const isSelNode = i === serverIdx && i < 3;
          tx = lerp(tx, i < 3 ? nx : T.gx, mData);
          ty = lerp(ty, i < 3 ? ny : T.gy, mData);
          sc = lerp(sc, i < 3 ? (isSelNode ? 1.10 : 1.0) : 0.001, mData);
        }
        // engine: pull into the hub behind the foreground gear
        if (mEng > 0.001) {
          const hx = T.gx + (i - 1.5) * 0.018;
          const hy = T.gy + 0.008 * Math.sin(i * 2.1);
          tx = lerp(tx, hx, mEng);
          ty = lerp(ty, hy, mEng);
          sc = lerp(sc, 0.50, mEng);
        }
        // boot LOADING ASSETS: ordered 4x1 grid on the platform, lower-left of the block
        if (bootVx > 0.001) {
          tx = lerp(tx, T.bx - 0.125 + (i - 1.5) * 0.070, bootVx);
          ty = lerp(ty, T.by - 0.205 * T.bs, bootVx);
          sc = lerp(sc, 0.98, bootVx);
        }
        const edgeX = sim.aspect * 0.5 - 0.052;
        tx = clamp(tx, -edgeX, edgeX);
        ty = clamp(ty, -0.5 + 0.052, 0.5 - 0.052);
        if (!vx.seeded) {
          vx.seeded = true;
          vx.x.snap(tx); vx.y.snap(ty);
        }
        adv(vx.x, tx, dt, reduced);
        adv(vx.y, ty, dt, reduced);
        adv(vx.s, sc, dt, reduced);
        let scOut = vx.s.x;
        if (sec === 'servers' && i === serverIdx && i < 3) {
          scOut *= 1 + 0.05 * Math.sin(t * 5.5) * clamp(sim.data.x, 0, 1);
        }
        voxelData[i * 4] = vx.x.x;
        voxelData[i * 4 + 1] = vx.y.x;
        voxelData[i * 4 + 2] = scOut;
        voxelData[i * 4 + 3] = i;
      }
    };

    const draw = () => {
      const props = propsRef.current;
      const reduced = props.reduceMotion;
      const amb = reduced ? 0 : 1;
      const sec = props.section;
      const engineValues = props.engineValues || {};
      if (!fboOk || !assetsReady) return;
      gl.bindVertexArray(vao);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);

      // --- scene pass into FBO
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, texW, texH);
      gl.useProgram(sceneProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texAtlas);
      gl.uniform1i(sceneU.uAtlas, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texGear);
      gl.uniform1i(sceneU.uRustGear, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, texR);
      gl.uniform1i(sceneU.uRustR, 2);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, texVoxel);
      gl.uniform1i(sceneU.uVoxelAtlas, 3);

      const t = sim.time;
      const stretchB = stretchOf(sim.bx, sim.by, 0.170, 0.22, 0.4, t, amb);
      const stamp = clamp(sim.stamp.x, -0.5, 0.8);
      const stretchG = stretchOf(sim.gx, sim.gy, 0.150, 0.16, 2.0, t, amb);
      const baseSpin = BASE_SPIN[sec] || 0.2;
      const swayScale = 1 - 0.92 * clamp(sim.bootFocus.x, 0, 1);
      const sway = reduced ? 0 : Math.sin(t * 0.6 + 1.3) * 0.035 * swayScale;
      // Keep the instance highlight while slabs are still closing after leaving
      // INSTANCES, so the block does not flash dim for a split second.
      const instActive = sec === 'instances' || sim.split.x > 0.02;
      const instSel = instActive ? clamp(props.activeInstanceIndex ?? 0, 0, 2) : -1;
      let voxSel = -1;
      if (sec === 'servers' || (sim.data.x > 0.35 && sec !== 'instances')) {
        voxSel = clamp(props.selectedServerIndex ?? 0, 0, 2);
      } else if (instActive) {
        voxSel = clamp(props.activeInstanceIndex ?? 0, 0, 2);
      }
      const selIdx = clamp(props.selectedServerIndex ?? 0, 0, 2);
      const selVox = sim.voxels[selIdx] || sim.voxels[0];
      const ping = Number(props.selectedServer && props.selectedServer.ping ? props.selectedServer.ping : 12);
      const packetSpeed = lerp(1.05, 0.45, clamp((ping - 12) / 130, 0, 1));
      const engX = sec === 'engine' ? (engineValues.backend === 'WGPU' ? 1 : 0) : -1;
      const engY = sec === 'engine' ? (engineValues.present === 'FIFO' ? 1 : 0) : -1;
      const engZ = sec === 'engine' ? (engineValues.msaa === '4X' ? 1 : 0) : -1;
      const done = props.launchStatus === 'done';
      const bootMode = clamp(sim.bootMode.x, 0, 1);
      const bootPulse = clamp(sim.bootPulse.x + 0.25 * sim.hold.x + (done ? 0.18 * (0.5 + 0.5 * Math.sin(t * 2.4)) * sim.bootFocus.x : 0), 0, 1.5);
      const spinFx = clamp(Math.max(sim.spinBurst.x, reduced ? 0 : sim.hold.x * 0.95), 0, 1) * (reduced ? 0 : 1);

      gl.uniform2f(sceneU.uRes, texW, texH);
      gl.uniform1f(sceneU.uTime, t);
      gl.uniform1f(sceneU.uAmbient, amb);
      gl.uniform1f(sceneU.uFx, reduced ? 0 : 1);
      gl.uniform2f(sceneU.uAnchor, sim.anchor[0], sim.anchor[1]);
      gl.uniform2f(sceneU.uBlockPos, sim.bx.x, sim.by.x);
      gl.uniform2f(sceneU.uGearPos, sim.gx.x, sim.gy.x);
      gl.uniform1f(sceneU.uBlockScale, sim.bs.x);
      gl.uniform1f(sceneU.uGearScale, sim.gs.x);
      gl.uniform4f(sceneU.uBlockStretch, stretchB.sx * (1 + 0.12 * stamp), stretchB.sy * (1 - 0.20 * stamp), stretchB.ang, 0);
      gl.uniform4f(sceneU.uGearStretch, stretchG.sx, stretchG.sy, stretchG.ang, 0);
      gl.uniform1f(sceneU.uBlockBlur, 0);
      gl.uniform1f(sceneU.uGearBlur, 0);
      gl.uniform1f(sceneU.uSplit, clamp(sim.split.x, 0, 1.1));
      gl.uniform1f(sceneU.uCool, clamp(sim.cool.x, 0, 1.2));
      gl.uniform1f(sceneU.uData, clamp(sim.data.x, 0, 1.2));
      const drawAngle = sim.gearAngle + sim.extraAngle.x + sim.bootAlign.x + sway;
      gl.uniform1f(sceneU.uGearAngle, drawAngle);
      gl.uniform1f(sceneU.uRGlow, clamp(sim.rGlow.x + Math.max(0, sim.rPulse.x) * 1.1 + sim.hold.x * 0.18, 0, 2.4));
      gl.uniform1f(sceneU.uGearFront, sim.gearFront.x);
      gl.uniform1f(sceneU.uHold, clamp(sim.hold.x, 0, 1.2));
      // source-texture LOD from on-screen size keeps the logo crisp in every section
      const rsPx = 0.185 * Math.max(0.1, sim.gs.x) * texH;
      gl.uniform1f(sceneU.uGearLod, Math.max(0, Math.log2(256 / Math.max(1, rsPx)) - 0.40));
      gl.uniform1f(sceneU.uRLod, Math.max(0, Math.log2(256 / Math.max(1, 0.72 * rsPx)) - 0.36));
      gl.uniform2f(sceneU.uPtr, sim.ptrX.x, sim.ptrY.x);
      gl.uniform1f(sceneU.uBootArc, clamp(sim.bootArc.x, 0, 1));
      gl.uniform1f(sceneU.uBootMode, bootMode);
      gl.uniform1f(sceneU.uBootPulse, bootPulse);
      gl.uniform3f(sceneU.uEngSel, engX, engY, engZ);
      gl.uniform1f(sceneU.uInstSel, instSel);
      gl.uniform1f(sceneU.uVoxSel, voxSel);
      gl.uniform2f(sceneU.uRouteNode, selVox.x.x, selVox.y.x);
      gl.uniform1f(sceneU.uPacketSpeed, packetSpeed);
      gl.uniform1f(sceneU.uSpinFx, spinFx);
      let fxActive = 0;
      for (let i = 0; i < 4; i++) {
        if (impulseData[i * 4 + 3] > 0.001 && impulseData[i * 4 + 2] < 2.4) {
          fxActive = 1;
          break;
        }
      }
      gl.uniform1f(sceneU.uFxActive, reduced ? 0 : fxActive);
      gl.uniform4fv(sceneU['uVoxels[0]'], voxelData);
      gl.uniform4fv(sceneU['uImpulses[0]'], impulseData);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // --- post pass (tilt-shift blur, contrast/saturation, vignette, grain)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, texW, texH);
      gl.useProgram(postProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(postU.uScene, 0);
      gl.uniform2f(postU.uRes, texW, texH);
      gl.uniform1f(postU.uTime, t);
      gl.uniform1f(postU.uGrain, 0.010);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const tick = (now) => {
      raf = 0;
      if (disposed) return;
      if (document.hidden || !assetsReady || propsRef.current.paused) return;
      let frameDt = (now - last) / 1000;
      last = now;
      if (!(frameDt > 0) || frameDt > 0.25) frameDt = 1 / 60;
      const reduced = !!propsRef.current.reduceMotion;
      const dt = Math.min(frameDt, 0.034);

      stepSim(dt);
      draw();
      dirty = false;

      if (reduced) {
        // true static: one frame per state change, zero continuous rAF work
        lastWakeKey = stateKey();
        return;
      }

      // honest wall-clock FPS + adaptive resolution governor with hysteresis
      fpsFrames += 1;
      fpsTime += frameDt;
      emaMs = emaMs * 0.92 + frameDt * 1000 * 0.08;
      governorTime += frameDt;
      if (governorTime >= 1.5) {
        governorTime = 0;
        const nowMs = performance.now();
        if (emaMs > 22) {
          goodWindows = 0;
          slowWindows += 1;
          if (slowWindows >= 2 && sim.quality > 0.57 && nowMs - lastQualityChange > 6000) {
            sim.quality = Math.max(0.56, sim.quality * 0.84);
            lastQualityChange = nowMs;
            slowWindows = 0;
            resize();
          }
        } else if (emaMs < 16.8) {
          slowWindows = 0;
          goodWindows += 1;
          if (goodWindows >= 5 && sim.quality < 0.995 && nowMs - lastQualityChange > 10000) {
            sim.quality = Math.min(1, sim.quality * 1.12 + 0.02);
            lastQualityChange = nowMs;
            goodWindows = 0;
            resize();
          }
        } else {
          slowWindows = 0;
          goodWindows = 0;
        }
      }
      if (fpsTime >= 0.8) {
        const fps = Math.round(fpsFrames / fpsTime);
        fpsFrames = 0;
        fpsTime = 0;
        metricsRef.current?.({
          fps,
          dpr: Math.round(sim.dpr * 100) / 100,
          calls: 2,
          backend: 'WEBGL2',
        });
      }
      raf = requestAnimationFrame(tick);
    };

    function ensureLoop() {
      if (disposed || raf || !assetsReady) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }

    function wake(force) {
      dirty = true;
      const reduced = !!propsRef.current.reduceMotion;
      if (reduced && !force) {
        const key = stateKey();
        if (key === lastWakeKey) return;
      }
      ensureLoop();
    }

    const onVisibility = () => {
      if (!document.hidden) wake(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    wakeRef.current = wake;

    // fonts/layout might settle after textures load; nothing else needed here
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      if (wakeRef.current === wake) wakeRef.current = null;
      if (sceneApiRef) sceneApiRef.current = null;
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      if (texAtlas) gl.deleteTexture(texAtlas);
      if (texVoxel) gl.deleteTexture(texVoxel);
      if (texGear) gl.deleteTexture(texGear);
      if (texR) gl.deleteTexture(texR);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(sceneProg);
      gl.deleteProgram(postProg);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="scene-layer">
      {failed ? (
        <SceneFallback />
      ) : (
        <canvas
          ref={canvasRef}
          className={`scene-canvas${ready ? ' is-ready' : ''}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
