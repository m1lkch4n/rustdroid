// RUSTDROID launcher prototype (fork of Horizon) — No-Box HUD over a live 2.5D scene.
// Interaction states (:focus-visible, :hover, :active, :disabled) live in styles.css.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import KineticHeadline from './KineticHeadline.jsx';
import LiquidScene from './scene/LiquidScene.jsx';
import EngineScreen from './engine/EngineScreen.jsx';
import ExperimentalNotice from './ExperimentalNotice.jsx';
import {
  acknowledgeExperimentalNotice,
  hasAcknowledgedExperimentalNotice,
  resetExperimentalNoticeNative,
  syncExperimentalNoticeNative,
} from './experimentalNotice.js';
import InstancesScreen from './instances/InstancesScreen.jsx';
import ServersScreen from './servers/ServersScreen.jsx';
import {
  ENGINE_CATEGORIES,
  buildGameLaunchRequest,
  clampEngineForCapabilities,
  createDefaultEngine,
  resolveEngineCategory,
} from './engine/model.js';
import { clearStoredEngine, loadStoredEngine, saveStoredEngine } from './engine/storage.js';
import {
  createBuildId,
  createDefaultBuild,
  createDefaultBuilds,
  createDefaultPack,
  buildMetaLine,
  countBuildMods,
  nextBuildName,
} from './instances/model.js';
import { loadStoredInstances, saveStoredInstances } from './instances/storage.js';
import {
  buildFromDetail,
  createSingleFlight,
  describeInstanceError,
  instancesBackend,
  mapNativeList,
  nativeInstancesApi,
  playTelemetry,
} from './instances/bridge.js';
import {
  SERVER_SOURCES,
  WORLD_HISTORY_STORAGE_KEY,
  recordServerHistory,
} from './servers/model.js';
import { loadStoredServers, saveStoredServers } from './servers/storage.js';
import AppearancePanel from './appearance/AppearancePanel.jsx';
import {
  APPEARANCE_EXPORT_LIMIT_BYTES,
  createDefaultAppearance,
  createProfileId,
  normalizeAppearance,
  parseAppearanceImport,
  resolveAccent,
  resolveReducedMotion,
  toExportPayload,
} from './appearance/model.js';
import {
  clearStoredAppearance,
  deleteProfileAppearance,
  loadProfileAppearance,
  loadProfileIndex,
  loadStoredAppearance,
  saveProfileAppearance,
  saveProfileIndex,
  saveStoredAppearance,
} from './appearance/storage.js';
import AccountChip from './account/AccountChip.jsx';
import { hostStageLabel, normalizeGameState, normalizeHostStage } from './lib/lifecycle.js';
import {
  abortGame,
  clearWallpaperMedia,
  getApiVersion,
  getAuthStatus,
  getCapabilities,
  getBridgeMode,
  getGameSnapshot,
  getProfile,
  getWallpaperMedia,
  isBrowserMock,
  isNativeBridge,
  launchGame,
  pickWallpaperMedia,
  signIn,
  signOut,
  subscribeNativeEvents,
} from './lib/native.js';
import { Spring } from './lib/spring.js';
import { usePressGuard } from './lib/usePressGuard.js';
import WallpaperLayer from './wallpaper/WallpaperLayer.jsx';
import { createDefaultWallpaper, validateWallpaperFile } from './wallpaper/model.js';
import { loadStoredWallpaper, saveStoredWallpaper } from './wallpaper/storage.js';

const SECTIONS = [
  { id: 'play', index: '01', label: 'PLAY', rail: 'PLAY' },
  { id: 'instances', index: '02', label: 'INSTANCES', rail: 'INSTANCES' },
  { id: 'servers', index: '03', label: 'SERVERS', rail: 'SERVERS' },
  { id: 'engine', index: '04', label: 'ENGINE / GPU', rail: 'ENGINE' },
];

const FALLBACK_BUILD = createDefaultBuild();

const BOOT_SEGMENTS = 16;
const HANDOFF_MS = 1400;
const ABORT_EVENT_TIMEOUT_MS = 20_000;

function getInitialSection() {
  if (typeof window === 'undefined') return 'play';
  const ids = new Set(SECTIONS.map((item) => item.id));
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('section');
  const fromHash = window.location.hash.replace('#', '');
  const requested = fromQuery && ids.has(fromQuery) ? fromQuery : fromHash && ids.has(fromHash) ? fromHash : 'play';
  // v16: mods/packs moved from ENGINE to INSTANCES builds.
  const cat = params.get('cat') || params.get('tab');
  if (requested === 'engine' && (cat === 'mods' || cat === 'packs')) return 'instances';
  return requested;
}

function getInitialEngineCategory() {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  // ?cat= is canonical; ?tab= is the legacy v11 deep link.
  return resolveEngineCategory(params.get('cat')) || resolveEngineCategory(params.get('tab'));
}

function getInitialBuildView() {
  if (typeof window === 'undefined') return null;
  const build = new URLSearchParams(window.location.search).get('build');
  if (!build) return null;
  return build === 'new' ? 'new' : /^[a-z0-9][a-z0-9._-]{0,47}$/i.test(build) ? build.toLowerCase() : null;
}

function getInitialServerSource() {
  if (typeof window === 'undefined') return 'DISCOVER';
  const raw = (new URLSearchParams(window.location.search).get('source') || '').toUpperCase();
  return SERVER_SOURCES.includes(raw) ? raw : 'DISCOVER';
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

function NavIcon({ id }) {
  if (id === 'play') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M8 5.5 18.5 12 8 18.5Z" />
        <path d="M5 5.5v13" />
      </svg>
    );
  }
  if (id === 'instances') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M4 6h9v9H4z" />
        <path d="M10 3h10v9" />
        <path d="M7 18h10" />
      </svg>
    );
  }
  if (id === 'servers') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M5 19v-7M12 19V4M19 19v-9" />
        <path d="M3.5 19h17" />
        <path d="M10 8h4M8 12h8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M7 7h10v10H7z" />
      <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
      <path d="M10.5 10.5h3v3h-3z" />
    </svg>
  );
}

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z" />
      <path d="M3 7l9 4.6L21 7M12 11.6v9.9" />
      <path d="M7.5 9.2v4.8M16.5 9.2v4.8" />
    </svg>
  );
}

function ArrowGlyph() {
  return (
    <svg className="launch-arrow" viewBox="0 0 28 24" aria-hidden="true" focusable="false">
      <path d="M3 12h19M15 5l7 7-7 7" />
    </svg>
  );
}

// SVG goo filter for the rail's liquid pill: blur + alpha threshold merges
// the main droplet with its lagging tail into a stretchy viscous shape.
function GooDefs() {
  return (
    <svg className="svg-defs" aria-hidden="true" focusable="false">
      <defs>
        <filter id="rail-goo" x="-80%" y="-12%" width="260%" height="124%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="3.2" result="blur" />
          <feColorMatrix
            in="blur"
            mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"
            result="goo"
          />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
    </svg>
  );
}

function Rail({ section, reduceMotion, onSelect }) {
  const navRef = useRef(null);
  const pillRef = useRef(null);
  const tailRef = useRef(null);
  const btnRefs = useRef({});
  const springRef = useRef(null);
  const prevIndexRef = useRef(SECTIONS.findIndex((item) => item.id === section));
  const activeIndex = SECTIONS.findIndex((item) => item.id === section);

  if (!springRef.current) {
    springRef.current = {
      main: new Spring(0, 140, 0.55),
      tail: new Spring(0, 64, 0.68),
      inited: false,
    };
  }

  // Liquid pill: main droplet + lagging tail on damped springs, merged via #rail-goo.
  useEffect(() => {
    const nav = navRef.current;
    const mainEl = pillRef.current;
    const tailEl = tailRef.current;
    if (!nav || !mainEl || !tailEl) return undefined;
    const sp = springRef.current;
    const readTarget = () => {
      const btn = btnRefs.current[section];
      return btn ? btn.offsetTop + btn.offsetHeight * 0.5 : 0;
    };
    let target = readTarget();
    let raf = 0;
    let alive = true;
    let last = performance.now();

    const apply = () => {
      if (reduceMotion) {
        mainEl.style.transform = `translate3d(0, ${sp.main.x.toFixed(2)}px, 0)`;
        tailEl.style.transform = `translate3d(0, ${sp.tail.x.toFixed(2)}px, 0)`;
        return;
      }
      const st = Math.min(0.72, Math.abs(sp.main.v) * 0.0016);
      const lag = sp.tail.x - sp.main.x;
      const tailStretch = Math.min(1.25, 1 + Math.abs(lag) * 0.012);
      mainEl.style.transform = `translate3d(0, ${sp.main.x.toFixed(2)}px, 0) scale(${(1 - st * 0.42).toFixed(3)}, ${(1 + st).toFixed(3)})`;
      tailEl.style.transform = `translate3d(0, ${sp.tail.x.toFixed(2)}px, 0) scale(${(1 / tailStretch).toFixed(3)}, ${tailStretch.toFixed(3)})`;
    };

    const tick = (now) => {
      raf = 0;
      if (!alive) return;
      const dt = Math.min(0.032, Math.max(0.002, (now - last) / 1000));
      last = now;
      sp.main.step(dt, target);
      sp.tail.step(dt, target);
      apply();
      const settled =
        Math.abs(sp.main.x - target) < 0.05 &&
        Math.abs(sp.main.v) < 0.5 &&
        Math.abs(sp.tail.x - target) < 0.05 &&
        Math.abs(sp.tail.v) < 0.5;
      if (!settled) raf = requestAnimationFrame(tick);
    };

    const wake = () => {
      if (raf || !alive) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };

    const onResize = () => {
      target = readTarget();
      if (reduceMotion) {
        sp.main.snap(target);
        sp.tail.snap(target);
        apply();
      } else {
        wake();
      }
    };

    if (!sp.inited) {
      sp.main.snap(target);
      sp.tail.snap(target);
      sp.inited = true;
      apply();
    } else if (reduceMotion) {
      sp.main.snap(target);
      sp.tail.snap(target);
      apply();
    } else {
      wake();
    }

    window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [section, reduceMotion]);

  // Active icon + label elastic micro-bounce (shortened, 0.44s).
  useEffect(() => {
    const prev = prevIndexRef.current;
    prevIndexRef.current = activeIndex;
    if (prev === activeIndex || reduceMotion) return undefined;
    const btn = btnRefs.current[section];
    if (!btn) return undefined;
    const dir = activeIndex > prev ? 1 : -1;
    const icon = btn.querySelector('svg');
    const label = btn.querySelector('.rail-label');
    if (!icon || !label) return undefined;
    const t1 = gsap.fromTo(
      icon,
      { y: dir * 4, scale: 0.84 },
      { y: 0, scale: 1, duration: 0.44, ease: 'elastic.out(1, 0.5)', overwrite: true },
    );
    const t2 = gsap.fromTo(
      label,
      { y: dir * -3, scale: 0.9 },
      { y: 0, scale: 1, duration: 0.44, ease: 'elastic.out(1, 0.5)', overwrite: true, delay: 0.015 },
    );
    return () => {
      t1.kill();
      t2.kill();
    };
  }, [activeIndex, section, reduceMotion]);

  return (
    <aside className="rail" aria-label="Launcher shell">
      <div className="rail-mark" aria-hidden="true">
        <BrandMark />
      </div>
      <nav className="rail-nav" aria-label="Launcher sections" ref={navRef}>
        <div className="rail-pill-track" aria-hidden="true">
          <span className="rail-pill-tail" ref={tailRef} />
          <span className="rail-pill" ref={pillRef} />
        </div>
        {SECTIONS.map((item) => {
          const active = item.id === section;
          return (
            <button
              key={item.id}
              type="button"
              ref={(el) => {
                btnRefs.current[item.id] = el;
              }}
              className={`rail-btn${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              aria-label={`Section ${item.label}`}
              data-jelly="1"
              data-press-scale="0.93"
              onClick={() => onSelect(item.id)}
            >
              <NavIcon id={item.id} />
              <span className="rail-label">{item.rail}</span>
            </button>
          );
        })}
      </nav>
      <div className="rail-foot" aria-hidden="true">
        <span>{SECTIONS[activeIndex]?.index || '01'}</span>
        <span>/04</span>
      </div>
    </aside>
  );
}

function PlayScreen({ activeBuild, backend, coreStatus, reduceMotion, visibility }) {
  const statusState = coreStatus === 'BOOTING' || coreStatus === 'ERROR' ? 'warn' : 'ok';
  const telemetry = playTelemetry(activeBuild);

  return (
    <section className="screen screen--play" aria-labelledby="play-title">
      <div className="hero">
        <KineticHeadline
          as="h1"
          id="play-title"
          className="hero-title"
          text="RUSTDROID"
          reduceMotion={reduceMotion}
        />
        <p className="hero-fork" data-stagger="1">
          fork of horizon
        </p>
        <p className="kicker hero-kicker" data-stagger="1">
          <span className="kicker-tick" aria-hidden="true" />
          PLAY // RUST CLIENT // MINECRAFT JAVA 26.3
        </p>
        <div className="hero-rule" aria-hidden="true" />
        <dl className="hero-data" aria-label="Current launch configuration">
          <div data-stagger="1">
            <dt>PROFILE</dt>
            <dd>
              <data value={telemetry.profile}>{telemetry.profile}</data>
            </dd>
          </div>
          <div data-stagger="1">
            <dt>BUILD</dt>
            <dd>
              <data value={telemetry.modeLabel}>{telemetry.modeLabel}</data>
            </dd>
          </div>
          <div data-stagger="1">
            <dt>LOADOUT</dt>
            <dd>
              <data value={`${telemetry.mods} mods ${telemetry.packs} packs`}>
                {telemetry.loadout}
              </data>
            </dd>
          </div>
          <div data-stagger="1">
            <dt>RENDER</dt>
            <dd>
              <data value={backend}>{backend}</data>
            </dd>
          </div>
          <div data-stagger="1">
            <dt>CORE</dt>
            <dd>
              <span className={`status-word is-${statusState}`}>
                <i className="status-dot" aria-hidden="true" />
                {coreStatus}
              </span>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

// Engineering callouts: DOM/SVG overlay, fixed section anchors, live values from
// state (never per-frame progress). Decorative duplicate of HUD data.
function SceneCallouts({
  section,
  activeBuild,
  buildIndex,
  serverSource,
  selectedServer,
  engineValues,
  engineTab,
  appearance,
  launchStatus,
  bootStage,
}) {
  const gearSub = `${engineValues.present} · ${engineValues.msaa}`;
  const mods = countBuildMods(activeBuild);
  let items = [];
  if (section === 'play') {
    items = [
      { k: 'block', align: 'right', main: 'WORLD // 16×16', sub: 'VOXEL ATLAS · 24×8' },
      { k: 'gear', align: 'right', main: `CORE // ${engineValues.backend}`, sub: gearSub },
      launchStatus === 'idle'
        ? {
            k: 'boot',
            align: 'left',
            main: `PROFILE // ${activeBuild.name}`,
            sub: `${activeBuild.mode === 'QUICK' ? 'QUICK' : 'MAX PERFORMANCE'} · ${mods} ${
              mods === 1 ? 'MOD' : 'MODS'
            }`,
          }
        : {
            k: 'boot',
            align: 'left',
            main: `BOOT // ${bootStage}`,
            sub: `PROFILE // ${activeBuild.name} · ${activeBuild.mode === 'QUICK' ? 'QUICK' : 'MAX'}`,
          },
    ];
  } else if (section === 'instances') {
    items = [
      {
        k: 'slice',
        align: 'left',
        main: `BUILD 0${buildIndex + 1} // ${activeBuild.name}`,
        sub: buildMetaLine(activeBuild),
      },
      { k: 'gear', align: 'right', main: `CORE // ${engineValues.backend}`, sub: gearSub },
      {
        k: 'cells',
        align: 'right',
        main: `MODE // ${activeBuild.mode === 'QUICK' ? 'QUICK' : 'MAX'}`,
        sub: `STATUS // ${activeBuild.status}`,
      },
    ];
  } else if (section === 'servers') {
    items = [
      { k: 'world', align: 'right', main: `SOURCE // ${serverSource}`, sub: 'NETWORK CATALOG' },
      { k: 'gear', align: 'right', main: `CORE // ${engineValues.backend}`, sub: gearSub },
      selectedServer
        ? {
            k: 'relay',
            align: 'left',
            main: `SELECTED // ${selectedServer.name}`,
            sub: selectedServer.address,
          }
        : { k: 'relay', align: 'left', main: 'NO SERVER SELECTED', sub: 'OFFLINE' },
    ];
  } else {
    const otherState = engineValues.other;
    const tabCallouts =
      engineTab === 'interface'
        ? [
            ['ACCENT', appearance.accent],
            ['DENSITY', appearance.density],
            ['TEXT', `${appearance.textScale}%`],
          ]
        : engineTab === 'other'
          ? [
              ['TAB', 'OTHER'],
              ['TELEM', otherState.telemetry],
              ['UPDATES', otherState.updateChannel],
            ]
          : engineTab === 'render'
            ? [
                ['BACKEND', engineValues.backend],
                ['PRESENT', engineValues.present],
                ['MSAA', engineValues.msaa],
              ]
            : [
                ['CATEGORIES', String(ENGINE_CATEGORIES.length).padStart(2, '0')],
                ['BUILD', activeBuild.name],
                ['RENDER', engineValues.backend],
              ];
    items = [
      { k: 'core', align: 'right', main: 'ENGINE', sub: 'RUST CORE' },
      { k: 'seg0', align: 'right', main: tabCallouts[0][0], sub: tabCallouts[0][1] },
      { k: 'seg1', align: 'right', main: tabCallouts[1][0], sub: tabCallouts[1][1] },
      { k: 'seg2', align: 'right', main: tabCallouts[2][0], sub: tabCallouts[2][1] },
    ];
  }
  return (
    <div className="callouts" data-section={section} aria-hidden="true">
      {items.map((item) => (
        <div key={item.k} className={`callout callout--${item.k} callout--${item.align}`}>
          <span className="callout__text">
            <span className="callout__main">{item.main}</span>
            <span className="callout__sub">{item.sub}</span>
          </span>
          <span className="callout__lead" />
        </div>
      ))}
    </div>
  );
}

function CreditsDialog({ open, onClose }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [open]);
  return (
    <dialog
      ref={dialogRef}
      className="credits-dialog"
      aria-labelledby="credits-title"
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="credits-dialog__body">
        <header className="credits-dialog__head">
          <h2 id="credits-title" className="credits-dialog__title">
            ART CREDITS &amp; LICENSES
          </h2>
          <button type="button" className="credits-dialog__close" onClick={onClose} aria-label="Close credits">
            CLOSE
          </button>
        </header>
        <ul className="credits-list" role="list">
          <li>
            <strong>RUSTDROID</strong> is a fork of the <strong>Horizon</strong> launcher by{' '}
            <strong>GoyDevv</strong>, used under the MIT license. The No-Box HUD language and the
            original launcher design come from the upstream Horizon project.
          </li>
          <li>
            <strong>Rust logo</strong> — official artwork from{' '}
            <a href="https://github.com/rust-lang/rust-artwork" target="_blank" rel="noreferrer noopener">
              rust-lang/rust-artwork
            </a>{' '}
            (The Rust Project Contributors), licensed{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer noopener">
              CC-BY 4.0
            </a>
            . Modified: split into a rotating cog ring and an upright R, re-embossed and shaded in WebGL. Rust and the
            Rust logo are trademarks of the Rust Foundation; this prototype is not affiliated with or endorsed by it.
          </li>
          <li>
            <strong>Minecraft-style grass textures</strong> —{' '}
            <a href="https://github.com/Athemis/PixelPerfectionCE" target="_blank" rel="noreferrer noopener">
              Pixel Perfection Community Edition
            </a>{' '}
            by XSSheep and contributors, licensed{' '}
            <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer noopener">
              CC-BY-SA 4.0
            </a>
            . Modified: moss palette grading, atlas composition (48×16) and a simplified 24×8 voxel atlas; derivatives
            are shared under CC-BY-SA 4.0. Not an official Minecraft asset; Minecraft is a trademark of Mojang Synergies
            AB.
          </li>
          <li>
            <strong>Fonts</strong> — Space Grotesk and JetBrains Mono (SIL Open Font License 1.1), bundled locally via
            @fontsource-variable. <strong>Code</strong> — React, Vite, GSAP. Full details: <code>CREDITS.md</code> in
            the prototype folder.
          </li>
        </ul>
      </div>
    </dialog>
  );
}

export default function App() {
  const systemReduceMotion = useReducedMotion();
  const bridgeMode = getBridgeMode();
  const nativeBridge = bridgeMode === 'native';
  const [engine, setEngine] = useState(createDefaultEngine);
  const [engineHydrated, setEngineHydrated] = useState(false);
  const [appearance, setAppearance] = useState(createDefaultAppearance);
  const [appearanceHydrated, setAppearanceHydrated] = useState(false);
  const [appearanceNote, setAppearanceNote] = useState('');
  const [profiles, setProfiles] = useState([{ id: 'default', name: 'DEFAULT' }]);
  const [activeProfileId, setActiveProfileId] = useState('default');
  const [capabilities, setCapabilities] = useState(null);
  const [apiVersion, setApiVersion] = useState('');
  const [authState, setAuthState] = useState(bridgeMode === 'unavailable' ? 'error' : 'signed_out');
  const [authError, setAuthError] = useState(bridgeMode === 'unavailable' ? 'E_BRIDGE' : '');
  const [profile, setProfile] = useState(null);
  const [gameState, setGameState] = useState('idle');
  const [reportedBootStage, setReportedBootStage] = useState('STANDBY');
  const [launchErrorCode, setLaunchErrorCode] = useState('');
  const [reportedTelemetry, setReportedTelemetry] = useState({
    source: 'demo',
    backend: null,
    renderer: null,
    fps: null,
    pingMs: null,
  });
  const animationsPref = engine.other.animations;
  const reduceMotion = resolveReducedMotion(
    appearance.animations,
    animationsPref,
    systemReduceMotion,
  );
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const [section, setSection] = useState(getInitialSection);
  const [instancesNative] = useState(() => instancesBackend() === 'native');
  const [builds, setBuilds] = useState(createDefaultBuilds);
  const [activeBuildId, setActiveBuildId] = useState('default');
  const [buildView, setBuildView] = useState(getInitialBuildView);
  const [buildJob, setBuildJob] = useState(null);
  const [buildsHydrated, setBuildsHydrated] = useState(false);
  const [instancesBusy, setInstancesBusy] = useState('');
  const [instancesNote, setInstancesNote] = useState(null);
  const instancesFlightRef = useRef(null);
  if (!instancesFlightRef.current) instancesFlightRef.current = createSingleFlight();
  const [savedServers, setSavedServers] = useState([]);
  const [serversHydrated, setServersHydrated] = useState(false);
  const [selectedServer, setSelectedServer] = useState(null);
  const [serverSource, setServerSource] = useState(getInitialServerSource);
  const [engineTab, setEngineTab] = useState(getInitialEngineCategory);
  const [launchStatus, setLaunchStatus] = useState('idle');
  const [progress, setProgress] = useState(0);
  const [handoff, setHandoff] = useState(false);
  const [launchHeld, setLaunchHeld] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [noticeAcknowledged, setNoticeAcknowledged] = useState(() =>
    hasAcknowledgedExperimentalNotice(),
  );
  const [metrics, setMetrics] = useState({ fps: null, dpr: null, calls: null, backend: null });
  const [wallpaper, setWallpaper] = useState(createDefaultWallpaper);
  const [wallpaperMedia, setWallpaperMedia] = useState(null);
  const [wallpaperError, setWallpaperError] = useState('');
  const [wallpaperHydrated, setWallpaperHydrated] = useState(false);

  const progressRef = useRef(0);
  const stageRef = useRef(null);
  const wipeRef = useRef(null);
  const wipeFirstRef = useRef(true);
  const wipeSectionRef = useRef(section);
  const lastSavedEngineRef = useRef(null);
  const lastSavedBuildsRef = useRef(null);
  const lastSavedServersRef = useRef(null);
  const buildTimerRef = useRef(0);
  const buildProgressRef = useRef(0);
  const pendingJoinServerRef = useRef(null);
  const pendingPlayInstanceRef = useRef(null);
  const abortWaitRef = useRef(null);
  const launchStatusRef = useRef(launchStatus);
  const launchActionRef = useRef(false);
  const abortActionRef = useRef(false);
  const authActionRef = useRef(false);
  const launchRequestVersionRef = useRef(0);
  const gameStateRevisionRef = useRef(0);
  const sceneApiRef = useRef(null);
  const pressedRef = useRef(null);
  const heldRef = useRef(false);
  const launchBtnRef = useRef(null);
  const launchMagnetRef = useRef(null);
  const lastGlowRef = useRef(null);
  const lastLaunchImpulseRef = useRef(0);
  const wallpaperMediaRef = useRef(null);
  wallpaperMediaRef.current = wallpaperMedia;

  // Trailing guards: first press runs, repeats inside the window are ignored.
  const guardLaunch = usePressGuard(150);
  const guardTab = usePressGuard(200);
  const guardSection = usePressGuard(150);

  const activeBuild = builds.find((build) => build.id === activeBuildId) || builds[0] || FALLBACK_BUILD;
  const activeBuildIndex = Math.max(
    0,
    builds.findIndex((build) => build.id === activeBuild.id),
  );
  const currentSection = SECTIONS.find((item) => item.id === section) || SECTIONS[0];
  const authMode = capabilities?.auth?.mode || (bridgeMode === 'mock' ? 'OFFLINE' : null);
  launchStatusRef.current = launchStatus;

  // Load persisted ENGINE settings once on mount (native bridge first, then localStorage).
  useEffect(() => {
    let cancelled = false;
    loadStoredEngine()
      .then((loaded) => {
        if (cancelled) return;
        const next = loaded || createDefaultEngine();
        lastSavedEngineRef.current = JSON.stringify(next);
        if (loaded) setEngine(next);
        setEngineHydrated(true);
      })
      .catch(() => {
        if (cancelled) return;
        lastSavedEngineRef.current = JSON.stringify(createDefaultEngine());
        setEngineHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced save on change (200 ms). Errors are swallowed inside storage helpers.
  useEffect(() => {
    if (!engineHydrated) return undefined;
    const serialized = JSON.stringify(engine);
    if (serialized === lastSavedEngineRef.current) return undefined;
    const timer = window.setTimeout(() => {
      lastSavedEngineRef.current = serialized;
      saveStoredEngine(JSON.parse(serialized));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [engine, engineHydrated]);

  // INSTANCES builds + saved SERVERS: hydrate once, persist with 200 ms debounce.
  useEffect(() => {
    let cancelled = false;
    if (instancesNative) {
      nativeInstancesApi
        .list()
        .then((result) => {
          if (cancelled) return;
          if (result.ok) {
            const mapped = mapNativeList(result.data);
            setBuilds(mapped.builds.length ? mapped.builds : createDefaultBuilds());
            setActiveBuildId(mapped.activeId);
          } else {
            setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
          }
          setBuildsHydrated(true);
        })
        .catch(() => {
          if (!cancelled) setBuildsHydrated(true);
        });
    } else {
      loadStoredInstances()
        .then((stored) => {
          if (cancelled) return;
          if (stored) {
            setBuilds(stored.builds);
            setActiveBuildId(stored.activeId || stored.builds[0]?.id || null);
          }
          lastSavedBuildsRef.current = JSON.stringify({
            builds: stored?.builds ?? createDefaultBuilds(),
            activeId: stored?.activeId ?? 'default',
          });
          setBuildsHydrated(true);
        })
        .catch(() => {
          if (!cancelled) setBuildsHydrated(true);
        });
    }
    loadStoredServers()
      .then((servers) => {
        if (cancelled) return;
        setSavedServers(servers);
        lastSavedServersRef.current = JSON.stringify(servers);
        setServersHydrated(true);
      })
      .catch(() => {
        if (!cancelled) setServersHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!buildsHydrated || instancesNative) return undefined;
    const serialized = JSON.stringify({ builds, activeId: activeBuildId });
    if (serialized === lastSavedBuildsRef.current) return undefined;
    const timer = window.setTimeout(() => {
      lastSavedBuildsRef.current = serialized;
      saveStoredInstances(builds, activeBuildId);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [builds, activeBuildId, buildsHydrated]);

  useEffect(() => {
    if (!serversHydrated) return undefined;
    const serialized = JSON.stringify(savedServers);
    if (serialized === lastSavedServersRef.current) return undefined;
    const timer = window.setTimeout(() => {
      lastSavedServersRef.current = serialized;
      saveStoredServers(savedServers);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [savedServers, serversHydrated]);

  // Portrait TrendsActivity returns here: reload saved servers written by the
  // trends WebView and focus the server picked with JOIN.
  useEffect(() => {
    const onTrendsReturn = (event) => {
      loadStoredServers()
        .then((servers) => {
          lastSavedServersRef.current = JSON.stringify(servers);
          setSavedServers(servers);
        })
        .catch(() => {});
      const join = event?.detail?.join;
      if (join && typeof join.name === 'string' && typeof join.address === 'string') {
        setSelectedServer({
          id: join.address,
          name: join.name,
          address: join.address,
          motd: '',
          version: '',
          players: null,
          maxPlayers: null,
          ping: null,
          online: false,
          tags: [],
          source: 'TRENDS',
          icon: null,
        });
        setSection('servers');
      }
    };
    window.addEventListener('horizon:trends.return', onTrendsReturn);
    return () => window.removeEventListener('horizon:trends.return', onTrendsReturn);
  }, []);

  useEffect(() => () => window.clearInterval(buildTimerRef.current), []);

  // Wallpaper settings: hydrate once, then persist with the same 200 ms debounce.
  useEffect(() => {
    let cancelled = false;
    loadStoredWallpaper().then((loaded) => {
      if (cancelled) return;
      if (loaded) setWallpaper(loaded);
      setWallpaperHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!wallpaperHydrated) return undefined;
    const timer = window.setTimeout(() => saveStoredWallpaper(wallpaper), 200);
    return () => window.clearTimeout(timer);
  }, [wallpaper, wallpaperHydrated]);

  // Appearance + UI profiles: hydrate once, then persist the live appearance (200 ms).
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadStoredAppearance(), loadProfileIndex()])
      .then(([stored, index]) => {
        if (cancelled) return;
        if (stored) setAppearance(stored);
        if (index.length) {
          setProfiles(index);
          setActiveProfileId(index[0].id);
        }
        setAppearanceHydrated(true);
      })
      .catch(() => {
        if (!cancelled) setAppearanceHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!appearanceHydrated) return undefined;
    const timer = window.setTimeout(() => saveStoredAppearance(appearance), 200);
    return () => window.clearTimeout(timer);
  }, [appearance, appearanceHydrated]);

  // Appearance -> CSS variables (accent is auto-lifted to AA on the surface).
  const accent = resolveAccent(appearance);
  const appearanceStyle = {
    '--accent': accent.hex,
    '--accent-hot': `color-mix(in srgb, ${accent.hex} 78%, white)`,
    '--accent-wash': `color-mix(in srgb, ${accent.hex} 20%, transparent)`,
    '--accent-wash-soft': `color-mix(in srgb, ${accent.hex} 7%, transparent)`,
    '--accent-zero': `color-mix(in srgb, ${accent.hex} 0%, transparent)`,
    '--button-track': `color-mix(in srgb, ${accent.hex} 62%, black)`,
    '--fs-scale': String(appearance.textScale / 100),
    '--ui-radius': `${appearance.radius}px`,
  };

  // Release the session object URL on replacement, removal and unmount.
  useEffect(
    () => () => {
      const media = wallpaperMediaRef.current;
      if (media?.owned && media.url) URL.revokeObjectURL(media.url);
    },
    [],
  );

  const handleMetrics = useCallback((next) => {
    setMetrics((prev) => {
      if (
        prev.fps === next.fps &&
        prev.dpr === next.dpr &&
        prev.calls === next.calls &&
        prev.backend === next.backend
      ) {
        return prev;
      }
      return { ...prev, ...next };
    });
  }, []);

  // Subscribe before querying initial bridge state so lifecycle events cannot be missed.
  useEffect(() => {
    let active = true;
    const gameStateVersionAtSubscribe = gameStateRevisionRef.current;
    const updateProgress = (value) => {
      if (!Number.isFinite(value)) return;
      const next = Math.max(0, Math.min(1, value / 100));
      progressRef.current = next;
      setProgress(next);
    };
    const safeCode = (value, fallback = 'E_ENGINE') =>
      typeof value === 'string' && /^[A-Z0-9_]{2,40}$/.test(value) ? value : fallback;
    const setFailureState = (payload = {}) => {
      const code = safeCode(payload.code || payload.errorCode || payload.error);
      setGameState('error');
      setLaunchErrorCode(code);
      setReportedBootStage('ERROR');
      setHandoff(false);
      setLaunchStatus('error');
    };
    const setSafeProfile = (payload) => {
      if (!payload || typeof payload !== 'object') return;
      setProfile({
        id: typeof payload.id === 'string' ? payload.id : '',
        name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 48) : 'PLAYER',
        skinUrl: typeof payload.skinUrl === 'string' ? payload.skinUrl : null,
        offline: payload.offline === true,
      });
    };
    const applyGameState = (payload = {}) => {
      const next = normalizeGameState(payload.state);
      if (!next) return;
      setGameState(next);
      if (abortWaitRef.current && ['idle', 'done', 'stopped', 'crashed', 'error'].includes(next)) {
        abortWaitRef.current(next);
      }
      if (next === 'idle') {
        updateProgress(0);
        setReportedBootStage('STANDBY');
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus('idle');
      } else if (['downloading', 'preparing', 'launching'].includes(next)) {
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus('running');
      } else if (next === 'stopping') {
        // STOPPING stays busy: no relaunch until the terminal event arrives.
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus('running');
        setReportedBootStage('STOPPING');
      } else if (next === 'running') {
        updateProgress(100);
        setReportedBootStage('RUNNING');
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus('game');
      } else if (next === 'done') {
        updateProgress(100);
        setReportedBootStage('DONE');
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus(nativeBridge ? 'returned' : 'done');
      } else if (next === 'stopped') {
        updateProgress(0);
        setReportedBootStage('STANDBY');
        setLaunchErrorCode('');
        setHandoff(false);
        setLaunchStatus(nativeBridge ? 'returned' : 'idle');
      } else if (next === 'crashed') {
        setFailureState({ ...payload, code: payload.code || 'E_ENGINE' });
      } else if (next === 'error') {
        setFailureState(payload);
      }
    };
    const applyStage = (stage, percent) => {
      const normalized = normalizeHostStage(stage);
      if (!normalized) return;
      setReportedBootStage(normalized);
      if (Number.isFinite(percent)) updateProgress(percent);
      if (normalized === 'ERROR') {
        setFailureState({ code: 'E_ENGINE' });
        return;
      }
      if (normalized === 'RUNNING' || normalized === 'DONE') {
        updateProgress(100);
        setLaunchErrorCode('');
        setHandoff(false);
        if (normalized === 'RUNNING' && !['done', 'returned', 'error'].includes(launchStatusRef.current)) {
          setLaunchStatus('game');
        }
        return;
      }
      if (normalized === 'STANDBY') return;
      setLaunchErrorCode('');
      setHandoff(false);
      if (!['game', 'done', 'returned', 'error'].includes(launchStatusRef.current)) {
        setLaunchStatus('running');
      }
    };
    const updateAuth = (payload = {}) => {
      const next = ['signed_out', 'signing_in', 'signed_in', 'error'].includes(payload.state)
        ? payload.state
        : 'error';
      setAuthState(next);
      if (payload.error) setAuthError(safeCode(payload.error, 'E_AUTH'));
      else if (next !== 'error') setAuthError('');
      if (next !== 'signed_in') {
        setProfile(null);
        return;
      }
      getProfile().then((result) => {
        if (!active) return;
        if (result.ok) setSafeProfile(result.data);
        else setAuthError('E_NO_ACCOUNT');
      });
    };
    const updateTelemetry = (payload = {}) => {
      if (payload.source !== 'engine' && payload.source !== 'demo') return;
      const next = { source: payload.source };
      if (payload.backend === 'VULKAN' || payload.backend === 'WGPU') next.backend = payload.backend;
      if (typeof payload.renderer === 'string' && payload.renderer.trim()) {
        next.renderer = payload.renderer.trim().slice(0, 40);
      }
      if (Number.isFinite(payload.fps) && payload.fps >= 0 && payload.fps <= 1000) {
        next.fps = Math.round(payload.fps);
      }
      if (Number.isFinite(payload.pingMs) && payload.pingMs >= 0 && payload.pingMs <= 100000) {
        next.pingMs = Math.round(payload.pingMs);
      }
      setReportedTelemetry({
        source: payload.source,
        backend: next.backend || null,
        renderer: next.renderer || null,
        fps: next.fps ?? null,
        pingMs: next.pingMs ?? null,
      });
    };
    const unsubscribe = subscribeNativeEvents({
      authState: updateAuth,
      profileChanged: setSafeProfile,
      bootStage: (payload = {}) => applyStage(payload.stage, payload.percent),
      progress: (payload = {}) => {
        if (Number.isFinite(payload.percent)) updateProgress(payload.percent);
        if (typeof payload.stage === 'string') {
          const normalized = normalizeHostStage(payload.stage);
          if (normalized && normalized !== 'STANDBY') setReportedBootStage(normalized);
        }
      },
      gameState: (payload) => {
        gameStateRevisionRef.current += 1;
        applyGameState(payload);
      },
      telemetry: updateTelemetry,
      instances: (payload = {}) => {
        if (!instancesNative || !Array.isArray(payload.instances)) return;
        const mapped = mapNativeList(payload);
        setBuilds((prev) => {
          const next = mapped.builds.length ? mapped.builds : createDefaultBuilds();
          const byId = new Map(prev.map((item) => [item.id, item]));
          return next.map((summary) => {
            const detail = byId.get(summary.id);
            if (!detail?.detailLoaded) return summary;
            return { ...summary, mods: detail.mods, packs: detail.packs, detailLoaded: true };
          });
        });
        setActiveBuildId(mapped.activeId);
        if (payload.action === 'deleted' && typeof payload.instanceId === 'string') {
          setBuildView((view) => (view === payload.instanceId ? null : view));
        }
      },
      error: (payload = {}) => {
        if (
          instancesNative &&
          payload.fatal !== true &&
          [
            'E_BUSY',
            'E_PROTECTED',
            'E_CONFLICT',
            'E_NOT_FOUND',
            'E_UNSUPPORTED',
            'E_LIMIT',
            'E_INVALID_ARGUMENT',
            'E_INSTANCE',
            'E_STORAGE',
            'E_TIMEOUT',
          ].includes(payload.code)
        ) {
          setInstancesNote({ tone: 'error', text: describeInstanceError(payload) });
        }
        if (
          payload.fatal === true ||
          payload.code === 'E_ENGINE' ||
          launchStatusRef.current === 'running' ||
          launchStatusRef.current === 'game'
        ) {
          setFailureState(payload);
          if (abortWaitRef.current) abortWaitRef.current('error');
        }
      },
    });

    const initializeBridgeState = async () => {
      if (bridgeMode === 'unavailable') {
        setAuthState('error');
        setAuthError('E_BRIDGE');
        return;
      }
      const versionResult = await getApiVersion();
      if (!active) return;
      if (versionResult.ok) {
        const version = typeof versionResult.data === 'string' ? versionResult.data : versionResult.data?.version;
        if (typeof version === 'string') setApiVersion(version);
      }

      const capsResult = await getCapabilities();
      if (!active) return;
      const capsData = capsResult.ok ? capsResult.data : null;
      if (capsData && typeof capsData === 'object') setCapabilities(capsData);

      const authResult = await getAuthStatus();
      if (!active) return;
      if (authResult.ok && authResult.data) updateAuth(authResult.data);
      else setAuthState('error');
      if (authResult.ok && authResult.data?.state === 'signed_in') {
        const profileResult = await getProfile();
        if (active && profileResult.ok) setSafeProfile(profileResult.data);
      }

      // Snapshot is authoritative when present; fall back to the v1 state.
      const snapshotResult = await getGameSnapshot();
      if (!active) return;
      if (gameStateRevisionRef.current === gameStateVersionAtSubscribe) {
        if (snapshotResult.ok && snapshotResult.data) {
          applyGameState(snapshotResult.data);
        } else {
          const gameResult = await getGameState();
          if (active && gameStateRevisionRef.current === gameStateVersionAtSubscribe && gameResult.ok && gameResult.data) {
            applyGameState(gameResult.data);
          }
        }
      }

      if (capsData?.wallpaper?.persist) {
        const mediaResult = await getWallpaperMedia();
        if (!active) return;
        const media = mediaResult.ok ? mediaResult.data : null;
        if (media && typeof media.url === 'string' && (media.kind === 'image' || media.kind === 'video')) {
          setWallpaperMedia({
            url: media.url,
            kind: media.kind,
            name: typeof media.name === 'string' ? media.name.slice(0, 120) : 'wallpaper',
            size: Number.isFinite(media.size) ? media.size : 0,
            owned: false,
          });
          setWallpaper((prev) => ({ ...prev, enabled: true }));
        }
      }
    };
    initializeBridgeState().catch(() => {
      // Bridge failures are surfaced through its event/return envelopes, not React exceptions.
    });

    return () => {
      active = false;
      unsubscribe();
      if (abortWaitRef.current) abortWaitRef.current('unmounted');
    };
  }, []);

  // Handoff phase after 100%: core ready → entering world → re-launch ready.
  useEffect(() => {
    if (launchStatus !== 'done') {
      setHandoff(false);
      return undefined;
    }
    setHandoff(true);
    const timer = window.setTimeout(() => setHandoff(false), HANDOFF_MS);
    return () => window.clearTimeout(timer);
  }, [launchStatus]);

  // Motion-design entrance: stagger reveal + hero rule draw (≤ 0.5s window).
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || reduceMotion) return undefined;
    const ctx = gsap.context(() => {
      const items = gsap.utils.toArray('[data-stagger]', stage);
      if (items.length) {
        gsap.fromTo(
          items,
          { y: 12, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.36, ease: 'power3.out', stagger: 0.035, delay: 0.055, overwrite: 'auto' },
        );
      }
      const rule = stage.querySelector('.hero-rule');
      if (rule) {
        gsap.fromTo(
          rule,
          { scaleX: 0 },
          { scaleX: 1, duration: 0.5, ease: 'expo.out', delay: 0.06, overwrite: 'auto', transformOrigin: 'left center' },
        );
      }
    }, stage);
    return () => ctx.revert();
  }, [section, reduceMotion]);

  // Skewed kinetic wipe behind the HUD on tab change (0.42s, skipped on first mount).
  useLayoutEffect(() => {
    const wipe = wipeRef.current;
    const first = wipeFirstRef.current;
    wipeFirstRef.current = false;
    const sectionChanged = wipeSectionRef.current !== section;
    wipeSectionRef.current = section;
    if (!wipe) return undefined;
    const bars = Array.from(wipe.children);
    if (first || reduceMotion || !sectionChanged) {
      gsap.set(wipe, { display: 'none' });
      return undefined;
    }
    const vw = window.innerWidth;
    const tl = gsap.timeline();
    tl.set(wipe, { display: 'block' });
    tl.fromTo(
      bars,
      { x: -0.68 * vw },
      { x: 1.16 * vw, duration: 0.42, ease: 'expo.inOut', stagger: 0.015, overwrite: true },
    );
    tl.set(wipe, { display: 'none' });
    return () => {
      tl.kill();
    };
  }, [section, reduceMotion]);

  // Springy press / elastic release for all [data-jelly] controls + ONE impulse on release.
  useEffect(() => {
    const onUp = (e) => {
      const el = pressedRef.current;
      if (!el) return;
      pressedRef.current = null;
      const reduced = reduceMotionRef.current;
      gsap.to(el, {
        scale: 1,
        duration: reduced ? 0.1 : 0.38,
        ease: reduced ? 'power2.out' : 'elastic.out(1, 0.48)',
        overwrite: 'auto',
      });
      if (e.clientX || e.clientY) {
        sceneApiRef.current?.impulse?.(e.clientX, e.clientY, 0.55);
      }
    };
    const onCancel = () => {
      const el = pressedRef.current;
      if (!el) return;
      pressedRef.current = null;
      gsap.to(el, { scale: 1, duration: 0.16, ease: 'power2.out', overwrite: 'auto' });
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  const handleRootPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.target.closest?.('[data-jelly]');
    if (!el) return;
    if (pressedRef.current && pressedRef.current !== el) {
      gsap.to(pressedRef.current, { scale: 1, duration: 0.18, ease: 'power2.out', overwrite: 'auto' });
    }
    pressedRef.current = el;
    const targetScale = Number(el.dataset.pressScale || 0.94);
    gsap.to(el, {
      scale: targetScale,
      duration: reduceMotionRef.current ? 0.07 : 0.13,
      ease: 'power2.out',
      overwrite: 'auto',
    });
  };

  const fireFromLaunchCenter = (strength) => {
    const btn = launchBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    sceneApiRef.current?.impulse?.(r.left + r.width * 0.5, r.top + r.height * 0.5, strength);
  };

  const applyGlow = (clientX, clientY, magnet = true) => {
    const btn = launchBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const gx = Math.max(0, Math.min(r.width, clientX - r.left));
    const gy = Math.max(0, Math.min(r.height, clientY - r.top));
    btn.style.setProperty('--gx', `${gx.toFixed(1)}px`);
    btn.style.setProperty('--gy', `${gy.toFixed(1)}px`);
    lastGlowRef.current = { x: clientX, y: clientY };
    const mag = launchMagnetRef.current;
    if (mag && magnet) {
      const nx = (clientX - (r.left + r.width / 2)) / (r.width / 2);
      const ny = (clientY - (r.top + r.height / 2)) / (r.height / 2);
      gsap.to(mag, {
        x: Math.max(-1, Math.min(1, nx)) * 2.5,
        y: Math.max(-1, Math.min(1, ny)) * 2,
        duration: 0.22,
        ease: 'power2.out',
        overwrite: 'auto',
      });
    }
  };

  const pressLaunchVisual = (e) => {
    const btn = launchBtnRef.current;
    if (!btn) return;
    btn.dataset.held = 'true';
    if (reduceMotionRef.current) {
      gsap.to(btn, { scale: 0.97, duration: 0.08, ease: 'power2.out', overwrite: 'auto' });
    } else {
      gsap.to(btn, { scaleX: 1.012, scaleY: 0.935, duration: 0.13, ease: 'power2.out', overwrite: 'auto' });
    }
    if (e && typeof e.clientX === 'number' && (e.clientX || e.clientY)) {
      applyGlow(e.clientX, e.clientY, !reduceMotionRef.current);
    }
  };

  const releaseLaunch = (e, cancelled = false) => {
    if (!heldRef.current) return;
    heldRef.current = false;
    setLaunchHeld(false);
    const btn = launchBtnRef.current;
    const mag = launchMagnetRef.current;
    const reduced = reduceMotionRef.current;
    if (btn) {
      btn.dataset.held = 'false';
      gsap.to(btn, {
        scaleX: 1,
        scaleY: 1,
        duration: reduced ? 0.1 : 0.42,
        ease: reduced ? 'power2.out' : 'elastic.out(1, 0.45)',
        overwrite: 'auto',
      });
    }
    if (mag) {
      gsap.to(mag, {
        x: 0,
        y: 0,
        duration: reduced ? 0.12 : 0.4,
        ease: reduced ? 'power2.out' : 'elastic.out(1, 0.5)',
        overwrite: 'auto',
      });
    }
    if (!cancelled) {
      // exactly ONE impulse per LAUNCH action (no pointerdown impulse, no click impulse)
      lastLaunchImpulseRef.current = Date.now();
      if (e && (e.clientX || e.clientY)) {
        sceneApiRef.current?.impulse?.(e.clientX, e.clientY, 0.85);
      } else {
        fireFromLaunchCenter(0.85);
      }
      // Pointer/touch launch fires on release: Android WebView can drop the
      // synthesized click after pointer capture on a real touch.
      guardLaunch(() => handleLaunch(null));
    }
  };

  const handleLaunchPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    heldRef.current = true;
    setLaunchHeld(true);
    pressLaunchVisual(e);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
  };

  const handleLaunchPointerMove = (e) => {
    applyGlow(e.clientX, e.clientY, !heldRef.current ? !reduceMotionRef.current : true);
  };

  const handleLaunchPointerLeave = () => {
    if (heldRef.current) return;
    const mag = launchMagnetRef.current;
    const btn = launchBtnRef.current;
    if (mag) gsap.to(mag, { x: 0, y: 0, duration: 0.3, ease: 'power2.out', overwrite: 'auto' });
    if (btn) {
      btn.style.setProperty('--gx', '50%');
      btn.style.setProperty('--gy', '50%');
    }
  };

  const handleLaunchKeyDown = (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    if (e.repeat) return;
    heldRef.current = true;
    setLaunchHeld(true);
    pressLaunchVisual(null);
    const btn = launchBtnRef.current;
    if (btn) {
      btn.style.setProperty('--gx', '50%');
      btn.style.setProperty('--gy', '50%');
    }
  };

  const handleLaunchKeyUp = (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    if (!heldRef.current) return;
    heldRef.current = false;
    setLaunchHeld(false);
    const btn = launchBtnRef.current;
    if (btn) btn.dataset.held = 'false';
    gsap.to(btn, {
      scaleX: 1,
      scaleY: 1,
      duration: reduceMotionRef.current ? 0.1 : 0.34,
      ease: reduceMotionRef.current ? 'power2.out' : 'elastic.out(1, 0.45)',
      overwrite: 'auto',
    });
  };

  const goToSection = (nextId) => {
    if (nextId === section) return;
    guardSection(() => setSection(nextId));
  };

  const abortActiveGame = async (abortVersion) => {
    setLaunchHeld(false);
    let finishWait;
    let timeoutId;
    let settled = false;
    const ended = new Promise((resolve) => {
      finishWait = (state) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (abortWaitRef.current === finishWait) abortWaitRef.current = null;
        resolve(state);
      };
      abortWaitRef.current = finishWait;
    });

    // The bridge call and the lifecycle acknowledgment are independent; the
    // UI waits for an end-state event, with a bounded fallback timeout.
    const result = await abortGame();
    if (!result.ok || result.data?.accepted === false) {
      if (abortVersion !== launchRequestVersionRef.current) return;
      if (abortWaitRef.current === finishWait) finishWait('rejected');
      const candidate = result.error?.code;
      const code =
        typeof candidate === 'string' && /^[A-Z0-9_]{2,40}$/.test(candidate)
          ? candidate
          : 'E_ENGINE';
      setGameState('error');
      setLaunchErrorCode(code);
      setReportedBootStage('ERROR');
      setHandoff(false);
      setLaunchStatus('error');
      return;
    }

    if (!settled) {
      timeoutId = window.setTimeout(() => finishWait('timeout'), ABORT_EVENT_TIMEOUT_MS);
    }
    const finalState = await ended;
    if (abortVersion !== launchRequestVersionRef.current) return;
    if (finalState === 'timeout') {
      setGameState('error');
      setLaunchErrorCode('E_TIMEOUT');
      setReportedBootStage('ERROR');
      setHandoff(false);
      setLaunchStatus('error');
      return;
    }
    if (finalState !== 'idle') return;

    progressRef.current = 0;
    setProgress(0);
    setGameState('idle');
    setReportedBootStage('STANDBY');
    setLaunchErrorCode('');
    setHandoff(false);
    setLaunchStatus('idle');
  };

  const rememberServerLaunch = (server) => {
    if (!server || typeof server.address !== 'string' || !server.address) return;
    try {
      const raw = window.localStorage.getItem(WORLD_HISTORY_STORAGE_KEY);
      const next = recordServerHistory(raw, {
        kind: 'server',
        name: server.name,
        address: server.address,
      });
      window.localStorage.setItem(WORLD_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* private mode / quota: history is best-effort */
    }
  };

  const handleLaunch = async (e) => {
    if (abortActionRef.current) return;
    const shouldAbort = launchStatus === 'running' || launchStatus === 'game';
    if (shouldAbort) {
      abortActionRef.current = true;
      // Invalidate a still-pending launch response; the lifecycle events remain
      // authoritative if the platform completes or rejects the abort later.
      const abortVersion = ++launchRequestVersionRef.current;
      gameStateRevisionRef.current += 1;
      launchActionRef.current = false;
      try {
        await abortActiveGame(abortVersion);
      } finally {
        abortActionRef.current = false;
      }
      return;
    }

    if (launchActionRef.current) return;
    launchActionRef.current = true;
    const requestVersion = ++launchRequestVersionRef.current;
    gameStateRevisionRef.current += 1;
    try {
      // keyboard-initiated click (detail === 0): one clean impulse at the button centre
      // (skipped if the pointer release just fired the single pointer impulse)
      if (e && e.detail === 0 && Date.now() - lastLaunchImpulseRef.current > 500) {
        fireFromLaunchCenter(0.85);
      }
      progressRef.current = 0;
      setProgress(0);
      setReportedBootStage('COMPILING SHADERS');
      setLaunchErrorCode('');
      setHandoff(false);
      setLaunchStatus('running');
      setGameState('launching');

      const joinServer = pendingJoinServerRef.current;
      const launchServer = joinServer || selectedServer;
      const serverAddress = launchServer?.address || null;
      if (serverAddress) rememberServerLaunch(launchServer);
      pendingJoinServerRef.current = null;
      const playInstanceId = pendingPlayInstanceRef.current || activeBuild.id;
      // Native omits instanceId so the bridge launches its authoritative
      // activeId (kept in sync by instances.select/events); the browser mock
      // keeps the selected build id for its demo. `server` is normalized and
      // clamped to host-supported ENGINE options.
      const request = buildGameLaunchRequest({
        engine,
        capabilities,
        serverAddress,
        browserMock: isBrowserMock(),
        activeBuildId: playInstanceId,
      });
      const result = await launchGame(request);
      if (requestVersion !== launchRequestVersionRef.current) return;
      if (!result.ok || result.data?.accepted === false) {
        const error = result.error || { code: 'E_ENGINE' };
        const code =
          typeof error.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
            ? error.code
            : 'E_ENGINE';
        setGameState('error');
        setLaunchErrorCode(code);
        setReportedBootStage('ERROR');
        setLaunchStatus('error');
      }
    } finally {
      if (requestVersion === launchRequestVersionRef.current) {
        launchActionRef.current = false;
      }
    }
  };

  const handleEngineChange = (key, value) => {
    setEngine((prev) => {
      if (prev[key] === value) return prev;
      return clampEngineForCapabilities({ ...prev, [key]: value }, capabilities);
    });
  };

  const handleShaderChange = (key, value) => {
    setEngine((prev) => {
      const shaders = prev.shaders || {};
      if (typeof value !== 'boolean' || shaders[key] === value) return prev;
      if (key !== 'postProcessing' && !shaders.postProcessing) return prev;
      return { ...prev, shaders: { ...shaders, [key]: value } };
    });
  };

  const handleExperimentalNotice = () => {
    acknowledgeExperimentalNotice();
    syncExperimentalNoticeNative();
    setNoticeAcknowledged(true);
  };

  useEffect(() => {
    if (noticeAcknowledged) syncExperimentalNoticeNative();
    else resetExperimentalNoticeNative();
  }, [noticeAcknowledged]);

  // ---------- builds + servers

  const runInstancesTask = async (label, task) => {
    setInstancesBusy(label);
    setInstancesNote(null);
    try {
      return await instancesFlightRef.current.run(task);
    } catch (error) {
      const result = { ok: false, error: { code: 'E_INSTANCE', message: String(error?.message || '') } };
      setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
      return result;
    } finally {
      setInstancesBusy('');
    }
  };

  const applyRemoteDetail = (detail) => {
    setBuilds((prev) =>
      prev.some((item) => item.id === detail.id)
        ? prev.map((item) => (item.id === detail.id ? detail : item))
        : [...prev, detail],
    );
  };

  const runNativeInstanceOp = (label, task, doneLabel) =>
    runInstancesTask(label, async () => {
      const result = await task();
      if (!result.ok) {
        setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
        return result;
      }
      if (result.data?.cancelled) {
        setInstancesNote({ tone: 'info', text: 'CANCELLED // FILE PICKER CLOSED' });
        return result;
      }
      const added = result.data?.added?.name;
      setInstancesNote({
        tone: 'ok',
        text: added ? `ADDED // ${added}` : `${doneLabel} SYNCED`,
      });
      return result;
    });

  const handleSelectBuild = (id) => {
    if (!instancesNative) {
      setActiveBuildId(id);
      return Promise.resolve({ ok: true });
    }
    return runInstancesTask('SYNC // SELECTING…', async () => {
      const result = await nativeInstancesApi.select(id);
      if (!result.ok) {
        setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
        return result;
      }
      const nextId = typeof result.data?.activeId === 'string' ? result.data.activeId : id;
      setActiveBuildId(nextId);
      const name = builds.find((build) => build.id === nextId)?.name || nextId;
      setInstancesNote({ tone: 'ok', text: `ACTIVE // ${name}` });
      return result;
    });
  };

  const handleOpenBuild = (id) => {
    if (!instancesNative) {
      if (id === 'new') {
        const name = nextBuildName(builds);
        const draft = {
          id: createBuildId(name, builds.map((item) => item.id)),
          name,
          mode: 'MAX',
          mods: [],
          packs: [createDefaultPack()],
          status: 'NEEDS BUILD',
          updatedAt: Date.now(),
        };
        setBuilds((prev) => [...prev, draft]);
        setActiveBuildId(draft.id);
        setBuildView(draft.id);
        setInstancesNote({ tone: 'info', text: `CREATED // ${draft.name} — ADD MODS / PACKS, THEN TAP BUILD` });
        return Promise.resolve({ ok: true });
      }
      setBuildView(id);
      setActiveBuildId(id);
      return Promise.resolve({ ok: true });
    }
    if (id === 'new') {
      const name = nextBuildName(builds);
      return runInstancesTask('CREATING BUILD…', async () => {
        const result = await nativeInstancesApi.create({ name, mode: 'MAX' });
        if (!result.ok) {
          setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
          return result;
        }
        const detail = buildFromDetail(result.data);
        if (!detail) {
          setInstancesNote({ tone: 'error', text: 'E_INSTANCE // INVALID INSTANCE DATA' });
          return { ok: false, error: { code: 'E_INSTANCE', message: 'Invalid instance data' } };
        }
        applyRemoteDetail(detail);
        const selectResult = await nativeInstancesApi.select(detail.id);
        if (selectResult.ok) {
          setActiveBuildId(
            typeof selectResult.data?.activeId === 'string' ? selectResult.data.activeId : detail.id,
          );
        }
        setBuildView(detail.id);
        setInstancesNote({
          tone: 'ok',
          text: `CREATED // ${detail.name} — ADD MODS / PACKS, THEN TAP BUILD`,
        });
        return result;
      });
    }
    return runInstancesTask('SYNC // LOADING…', async () => {
      const detailResult = await nativeInstancesApi.get(id);
      if (!detailResult.ok) {
        setInstancesNote({ tone: 'error', text: describeInstanceError(detailResult.error) });
        return detailResult;
      }
      const detail = buildFromDetail(detailResult.data);
      if (!detail) {
        setInstancesNote({ tone: 'error', text: 'E_INSTANCE // INVALID INSTANCE DATA' });
        return { ok: false, error: { code: 'E_INSTANCE', message: 'Invalid instance data' } };
      }
      applyRemoteDetail(detail);
      const selectResult = await nativeInstancesApi.select(id);
      if (selectResult.ok) {
        setActiveBuildId(
          typeof selectResult.data?.activeId === 'string' ? selectResult.data.activeId : id,
        );
      } else {
        setInstancesNote({ tone: 'error', text: describeInstanceError(selectResult.error) });
      }
      setBuildView(id);
      return detailResult;
    });
  };

  const handleOpenBuildList = () => {
    setBuildView(null);
    if (instancesNative) {
      nativeInstancesApi
        .list()
        .then((result) => {
          if (!result.ok) return;
          const mapped = mapNativeList(result.data);
          setBuilds(mapped.builds.length ? mapped.builds : createDefaultBuilds());
          setActiveBuildId(mapped.activeId);
        })
        .catch(() => {});
    }
  };

  const handleSaveBuild = (build) => {
    if (!instancesNative) {
      setBuilds((prev) =>
        prev.some((item) => item.id === build.id)
          ? prev.map((item) => (item.id === build.id ? build : item))
          : [...prev, build],
      );
      setActiveBuildId(build.id);
      setBuildView((view) => (view === 'new' ? build.id : view));
      return Promise.resolve({ ok: true });
    }
    const isNew = buildView === 'new' || !builds.some((item) => item.id === build.id);
    return runInstancesTask('SYNC // WRITING…', async () => {
      const result = isNew
        ? await nativeInstancesApi.create({ name: build.name, mode: build.mode })
        : await nativeInstancesApi.update(build.id, { name: build.name, mode: build.mode });
      if (!result.ok) {
        setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
        return result;
      }
      const detail = buildFromDetail(result.data);
      if (!detail) {
        setInstancesNote({ tone: 'error', text: 'E_INSTANCE // INVALID INSTANCE DATA' });
        return { ok: false, error: { code: 'E_INSTANCE', message: 'Invalid instance data' } };
      }
      applyRemoteDetail(detail);
      if (isNew) {
        const selectResult = await nativeInstancesApi.select(detail.id);
        if (selectResult.ok) {
          setActiveBuildId(
            typeof selectResult.data?.activeId === 'string'
              ? selectResult.data.activeId
              : detail.id,
          );
        }
      }
      setBuildView(detail.id);
      setInstancesNote({ tone: 'ok', text: `SAVED // ${detail.name}` });
      return result;
    });
  };

  const handleDeleteBuild = (id) => {
    if (id === 'default') return Promise.resolve({ ok: false, error: { code: 'E_PROTECTED' } });
    if (!instancesNative) {
      setBuilds((prev) => prev.filter((build) => build.id !== id));
      setBuildView((view) => (view === id ? null : view));
      setActiveBuildId((current) => (current === id ? 'default' : current));
      setBuildJob((job) => {
        if (job?.id !== id) return job;
        window.clearInterval(buildTimerRef.current);
        return null;
      });
      return Promise.resolve({ ok: true });
    }
    return runInstancesTask('SYNC // WRITING…', async () => {
      const result = await nativeInstancesApi.delete(id);
      if (!result.ok) {
        setInstancesNote({ tone: 'error', text: describeInstanceError(result.error) });
        return result;
      }
      setBuilds((prev) => prev.filter((build) => build.id !== id));
      if (typeof result.data?.activeId === 'string') setActiveBuildId(result.data.activeId);
      setBuildView((view) => (view === id ? null : view));
      setBuildJob((job) => {
        if (job?.id !== id) return job;
        window.clearInterval(buildTimerRef.current);
        return null;
      });
      setInstancesNote({ tone: 'ok', text: `DELETED // ${id}` });
      return result;
    });
  };

  const handleNativeModAdd = (instanceId) =>
    runNativeInstanceOp('PICKER // AWAITING FILE…', () => nativeInstancesApi.modsAdd(instanceId), 'MODS');
  const handleNativeModRemove = (instanceId, fileName) =>
    runNativeInstanceOp('SYNC // WRITING…', () => nativeInstancesApi.modsRemove(instanceId, fileName), 'MODS');
  const handleNativeModToggle = (instanceId, fileName, enabled) =>
    runNativeInstanceOp('SYNC // WRITING…', () => nativeInstancesApi.modsToggle(instanceId, fileName, enabled), 'MODS');
  const handleNativePackAdd = (instanceId) =>
    runNativeInstanceOp('PICKER // AWAITING FILE…', () => nativeInstancesApi.packsAdd(instanceId), 'PACKS');
  const handleNativePackRemove = (instanceId, fileName) =>
    runNativeInstanceOp('SYNC // WRITING…', () => nativeInstancesApi.packsRemove(instanceId, fileName), 'PACKS');
  const handleNativePackToggle = (instanceId, fileName, enabled) =>
    runNativeInstanceOp('SYNC // WRITING…', () => nativeInstancesApi.packsToggle(instanceId, fileName, enabled), 'PACKS');
  const handleNativePackMove = (instanceId, fileName, direction) =>
    runNativeInstanceOp('SYNC // WRITING…', () => nativeInstancesApi.packsMove(instanceId, fileName, direction), 'PACKS');
  const handleNativeModInstall = (instanceId, source, projectId, version) =>
    runNativeInstanceOp(
      'DOWNLOADING // CHECKING HASH…',
      () => nativeInstancesApi.modsInstall(instanceId, source, projectId, version),
      'MODS',
    );
  const handleNativePackInstall = (instanceId, source, projectId, version) =>
    runNativeInstanceOp(
      'DOWNLOADING // CHECKING HASH…',
      () => nativeInstancesApi.packsInstall(instanceId, source, projectId, version),
      'PACKS',
    );

  // Native BUILD applies/validates the profile through instances.build; the
  // browser mock keeps a short progress simulation.
  const handleBuild = (build) => {
    const saved = { ...build, status: 'NEEDS BUILD', updatedAt: Date.now() };
    if (instancesNative) {
      if (!build?.id) {
        return Promise.resolve({
          ok: false,
          error: { code: 'E_INSTANCE', message: 'Missing build id' },
        });
      }
      return runInstancesTask('BUILDING // APPLYING…', async () => {
        const updated = await nativeInstancesApi.update(build.id, {
          name: saved.name,
          mode: saved.mode,
        });
        if (!updated.ok) {
          setBuildJob({ id: build.id, status: 'ERROR', progress: 0 });
          setInstancesNote({ tone: 'error', text: describeInstanceError(updated.error) });
          return updated;
        }
        if (typeof nativeInstancesApi.build !== 'function') {
          const failure = {
            ok: false,
            error: { code: 'E_UNSUPPORTED', message: 'instances.build missing' },
          };
          setBuildJob({ id: build.id, status: 'ERROR', progress: 0 });
          setInstancesNote({ tone: 'error', text: describeInstanceError(failure.error) });
          return failure;
        }
        const built = await nativeInstancesApi.build(build.id);
        if (!built.ok) {
          setBuildJob({ id: build.id, status: 'ERROR', progress: 0 });
          setInstancesNote({ tone: 'error', text: describeInstanceError(built.error) });
          return built;
        }
        const detail = buildFromDetail(built.data);
        if (!detail) {
          const failure = {
            ok: false,
            error: { code: 'E_INSTANCE', message: 'Invalid instance data' },
          };
          setBuildJob({ id: build.id, status: 'ERROR', progress: 0 });
          setInstancesNote({ tone: 'error', text: describeInstanceError(failure.error) });
          return failure;
        }
        applyRemoteDetail(detail);
        setBuildView(detail.id);
        setBuildJob({ id: detail.id, status: 'READY', progress: 100 });
        setInstancesNote({
          tone: 'ok',
          text: `BUILD READY // ${detail.name} — LAUNCH FROM PLAY`,
        });
        return built;
      });
    }
    handleSaveBuild(saved);
    setBuildView(saved.id);
    window.clearInterval(buildTimerRef.current);
    if (bridgeMode !== 'mock') {
      setBuildJob({ id: saved.id, status: 'ERROR', progress: 0 });
      setBuilds((prev) =>
        prev.map((item) => (item.id === saved.id ? { ...item, status: 'ERROR' } : item)),
      );
      return;
    }
    buildProgressRef.current = 0;
    setBuildJob({ id: saved.id, status: 'BUILDING', progress: 0 });
    buildTimerRef.current = window.setInterval(() => {
      buildProgressRef.current = Math.min(100, buildProgressRef.current + 10);
      const progress = buildProgressRef.current;
      if (progress >= 100) {
        window.clearInterval(buildTimerRef.current);
        setBuildJob({ id: saved.id, status: 'READY', progress: 100 });
        setBuilds((prev) =>
          prev.map((item) =>
            item.id === saved.id ? { ...item, status: 'READY', updatedAt: Date.now() } : item,
          ),
        );
        setInstancesNote({
          tone: 'ok',
          text: `BUILD READY // ${saved.name} — LAUNCH FROM PLAY`,
        });
      } else {
        setBuildJob({ id: saved.id, status: 'BUILDING', progress });
      }
    }, 160);
  };

  const handleChangeOther = (key, value) => {
    setEngine((prev) =>
      prev.other[key] === value ? prev : { ...prev, other: { ...prev.other, [key]: value } },
    );
  };

  const handleResetEngine = () => {
    const defaults = createDefaultEngine();
    lastSavedEngineRef.current = JSON.stringify(defaults);
    clearStoredEngine();
    setEngine(defaults);
  };

  const handleJoinServer = (server) => {
    if (!server || typeof server.address !== 'string' || !server.address) return;
    setSelectedServer(server);
    setSection('play');
    if (['idle', 'done', 'returned', 'error'].includes(launchStatus)) {
      rememberServerLaunch(server);
      pendingJoinServerRef.current = server;
      handleLaunch(null);
    }
  };

  // Singleplayer PLAY: select the world's instance (the engine has no direct
  // world-launch request), then run the normal launch; the player picks the
  // save inside Minecraft. Returns to PLAY and clears any pending server join.
  const handlePlayWorld = async (world) => {
    if (!world || world.kind !== 'world') return;
    setSelectedServer(null);
    pendingJoinServerRef.current = null;
    const instanceId = typeof world.instanceId === 'string' ? world.instanceId : '';
    const buildId = instanceId && builds.some((build) => build.id === instanceId) ? instanceId : null;
    if (buildId) {
      if (instancesNative) {
        await handleSelectBuild(buildId);
      } else {
        setActiveBuildId(buildId);
      }
    }
    pendingPlayInstanceRef.current = buildId;
    setSection('play');
    if (['idle', 'done', 'returned', 'error'].includes(launchStatus)) {
      await handleLaunch(null);
    }
    pendingPlayInstanceRef.current = null;
  };

  const handleWallpaperChange = useCallback((next) => {
    setWallpaperError('');
    setWallpaper(next);
  }, []);

  const handleWallpaperPick = useCallback((file) => {
    const result = validateWallpaperFile(file);
    if (!result.ok) {
      setWallpaperError(result.message);
      return;
    }
    setWallpaperError('');
    const previous = wallpaperMediaRef.current;
    if (previous?.owned && previous.url) URL.revokeObjectURL(previous.url);
    setWallpaperMedia({
      url: URL.createObjectURL(file),
      kind: result.kind,
      name: String(file.name || 'wallpaper').slice(0, 120),
      size: file.size,
      owned: true,
    });
    setWallpaper((prev) => ({ ...prev, enabled: true }));
  }, []);

  // Native SAF pick (APK): the bridge returns { name, kind, size, url } only.
  const handleNativeWallpaperPick = useCallback(async () => {
    const result = await pickWallpaperMedia();
    if (!result.ok) {
      setWallpaperError(result.error?.message || 'E_MEDIA');
      return;
    }
    const media = result.data;
    if (!media || typeof media.url !== 'string' || !['image', 'video'].includes(media.kind)) return;
    setWallpaperError('');
    const previous = wallpaperMediaRef.current;
    if (previous?.owned && previous.url) URL.revokeObjectURL(previous.url);
    setWallpaperMedia({
      url: media.url,
      kind: media.kind,
      name: typeof media.name === 'string' ? media.name.slice(0, 120) : 'wallpaper',
      size: Number.isFinite(media.size) ? media.size : 0,
      owned: false,
    });
    setWallpaper((prev) => ({ ...prev, enabled: true }));
  }, []);

  const handleWallpaperClear = useCallback(() => {
    const previous = wallpaperMediaRef.current;
    if (previous?.owned && previous.url) URL.revokeObjectURL(previous.url);
    if (nativeBridge) clearWallpaperMedia();
    setWallpaperMedia(null);
    setWallpaperError('');
    setWallpaper((prev) => ({ ...prev, enabled: false }));
  }, [nativeBridge]);

  // ---------- appearance + profile actions
  const handleAppearanceChange = useCallback((patch) => {
    setAppearance((prev) =>
      normalizeAppearance({ ...prev, ...patch, visibility: patch.visibility ?? prev.visibility }),
    );
    setAppearanceNote('');
  }, []);

  const handleSelectProfile = (id) => setActiveProfileId(id);

  const handleApplyProfile = async () => {
    const stored =
      activeProfileId === 'default'
        ? (await loadProfileAppearance('default')) || createDefaultAppearance()
        : await loadProfileAppearance(activeProfileId);
    if (!stored) {
      setAppearanceNote('E_STORAGE // PROFILE EMPTY');
      return;
    }
    setAppearance(normalizeAppearance(stored));
    const name = profiles.find((item) => item.id === activeProfileId)?.name || activeProfileId;
    setAppearanceNote(`APPLIED // ${name}`);
  };

  const handleDuplicateProfile = () => {
    const name = `PROFILE ${profiles.length + 1}`;
    const id = createProfileId(name, profiles.map((item) => item.id));
    const next = [...profiles, { id, name }];
    saveProfileAppearance(id, appearance);
    saveProfileIndex(next);
    setProfiles(next);
    setActiveProfileId(id);
    setAppearanceNote(`SAVED // ${name}`);
  };

  const handleDeleteProfile = () => {
    if (activeProfileId === 'default') return;
    deleteProfileAppearance(activeProfileId);
    const next = profiles.filter((item) => item.id !== activeProfileId);
    saveProfileIndex(next);
    setProfiles(next);
    setActiveProfileId('default');
    setAppearanceNote('DELETED // PROFILE');
  };

  const handleExportAppearance = () => {
    const payload = toExportPayload(
      appearance,
      profiles.find((item) => item.id === activeProfileId)?.name,
    );
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'horizon-appearance.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setAppearanceNote('EXPORTED // horizon-appearance.json');
  };

  const handleImportAppearance = (file) => {
    if (!file) return;
    if (file.size > APPEARANCE_EXPORT_LIMIT_BYTES) {
      setAppearanceNote('E_STORAGE // FILE > 64 KIB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = parseAppearanceImport(String(reader.result || ''));
      if (!result.ok) {
        setAppearanceNote(`${result.code} // ${result.message}`);
        return;
      }
      setAppearance(result.appearance);
      setAppearanceNote(`IMPORTED // ${result.name || 'APPEARANCE'}`);
    };
    reader.onerror = () => setAppearanceNote('E_INVALID_ARGUMENT // READ FAILED');
    reader.readAsText(file);
  };

  const handleResetAppearance = () => {
    clearStoredAppearance();
    setAppearance(createDefaultAppearance());
    setAppearanceNote('RESET // DEFAULTS');
  };

  // ---------- account actions
  const handleAuthSignIn = async () => {
    if (authActionRef.current) return;
    authActionRef.current = true;
    setAuthError('');
    try {
      const result = await signIn();
      if (!result.ok) {
        setAuthState('error');
        setAuthError(result.error?.code || 'E_AUTH');
      } else if (result.data?.state) {
        setAuthState(result.data.state);
      }
    } finally {
      authActionRef.current = false;
    }
  };

  const handleAuthSignOut = async () => {
    if (authActionRef.current) return;
    authActionRef.current = true;
    try {
      const result = await signOut();
      if (!result.ok) {
        setAuthError(result.error?.code || 'E_AUTH');
        return;
      }
      setProfile(null);
      setAuthState('signed_out');
      setAuthError('');
    } finally {
      authActionRef.current = false;
    }
  };

  // Launch copy animations (LAUNCH → BOOTING → CORE READY → RE-LAUNCH), ≤ 0.3s.
  useEffect(() => {
    const btn = launchBtnRef.current;
    if (!btn) return undefined;
    if (reduceMotion) return undefined;
    const els = btn.querySelectorAll('.launch-title, .launch-sub');
    const tw = gsap.fromTo(
      els,
      { yPercent: 70, opacity: 0 },
      { yPercent: 0, opacity: 1, duration: 0.26, ease: 'power3.out', stagger: 0.025, overwrite: 'auto' },
    );
    return () => tw.kill();
  }, [launchStatus, handoff, launchHeld, activeBuild.name, reduceMotion]);

  const percentRaw = Math.round(progress * 100);
  let inferredStage = 'STANDBY';
  if (launchStatus === 'running') {
    if (progress < 0.38) inferredStage = 'ENGINE_STARTING';
    else if (progress < 0.82) inferredStage = 'LOADING_ASSETS';
    else inferredStage = 'FIRST_FRAME';
  } else if (launchStatus === 'done') {
    inferredStage = handoff ? 'HANDOFF TO WORLD' : 'CORE READY';
  } else if (launchStatus === 'returned') {
    inferredStage = 'CORE READY';
  }
  const bootStage =
    launchStatus === 'running'
      ? reportedBootStage === 'STANDBY'
        ? inferredStage
        : reportedBootStage
      : launchStatus === 'game'
        ? 'CORE READY'
        : launchStatus === 'returned'
          ? 'CORE READY'
        : launchStatus === 'error'
          ? 'ERROR'
          : inferredStage;
  const displayStage = (value) =>
    value === 'STOPPING' || value === 'HANDOFF TO WORLD' ? value : hostStageLabel(value);
  const bootLabel = displayStage(bootStage);
  // Canonical HOST-IPC stage passed to the scene (legacy names are normalised).
  const sceneStage =
    launchStatus === 'running'
      ? normalizeHostStage(bootStage) || normalizeHostStage(inferredStage) || 'STANDBY'
      : ['done', 'game', 'returned'].includes(launchStatus)
        ? 'RUNNING'
        : launchStatus === 'error'
          ? 'ERROR'
          : 'STANDBY';

  let launchTitle = 'LAUNCH RUSTDROID';
  let launchSub = launchHeld ? 'WIND-UP // RELEASE' : `${activeBuild.name} // 26.3`;
  if (launchStatus === 'running') {
    launchTitle = 'BOOTING CORE';
    launchSub = `${activeBuild.name} // ABORT`;
  } else if (launchStatus === 'game') {
    launchTitle = 'GAME RUNNING';
    launchSub = `TAP TO STOP // ${activeBuild.name}`;
  } else if (launchStatus === 'done') {
    launchTitle = handoff ? 'CORE READY' : 'RE-LAUNCH RUSTDROID';
    launchSub = handoff ? `${activeBuild.name} // WORLD` : `${activeBuild.name} // READY`;
  } else if (launchStatus === 'returned') {
    launchTitle = 'RE-LAUNCH RUSTDROID';
    launchSub = `${activeBuild.name} // READY`;
  } else if (launchStatus === 'error') {
    launchTitle = 'LAUNCH ERROR';
    launchSub = `${launchErrorCode || 'E_ENGINE'} // RETRY`;
  }

  const launchAriaLabel =
    launchStatus === 'running'
      ? 'Abort RUSTDROID game launch'
      : launchStatus === 'game'
        ? 'Stop running RUSTDROID game'
      : launchStatus === 'done'
        ? 'Relaunch RUSTDROID'
        : launchStatus === 'returned'
          ? 'Relaunch RUSTDROID after returning from the game'
        : launchStatus === 'error'
          ? `Retry RUSTDROID launch after ${launchErrorCode || 'engine error'}`
          : 'Launch RUSTDROID';

  const coreStatus =
    launchStatus === 'running'
      ? 'BOOTING'
      : launchStatus === 'error'
        ? 'ERROR'
      : launchStatus === 'done' || launchStatus === 'game' || launchStatus === 'returned'
        ? 'STABLE'
        : 'READY';
  const statusDotState =
    launchStatus === 'running' || launchStatus === 'error'
      ? 'warn'
      : launchStatus === 'done' || launchStatus === 'game' || launchStatus === 'returned'
        ? 'ok'
        : 'idle';
  const hasEngineTelemetry = reportedTelemetry.source === 'engine';
  const renderTelemetryValue = hasEngineTelemetry
    ? reportedTelemetry.backend || reportedTelemetry.renderer || '--'
    : reportedTelemetry.backend || reportedTelemetry.renderer || engine.backend;
  // FRAME/PING exist only when the engine itself reports telemetry.
  const frameTelemetryValue = Number.isFinite(reportedTelemetry.fps)
    ? `${reportedTelemetry.fps} FPS`
    : '--';
  const pingTelemetryValue = Number.isFinite(reportedTelemetry.pingMs)
    ? `${reportedTelemetry.pingMs} MS`
    : '--';

  return (
    <div
      className={`app${reduceMotion ? ' is-reduced' : ''}`}
      style={appearanceStyle}
      data-section={section}
      data-density={appearance.density}
      data-appearance-accent={appearance.accent}
      data-appearance-animations={appearance.animations}
      data-reduce-motion={reduceMotion ? 'true' : 'false'}
      data-animations={animationsPref}
      data-bridge={bridgeMode}
      data-native-bridge={nativeBridge ? 'true' : 'false'}
      data-api-version={apiVersion}
      data-auth-state={authState}
      data-profile-loaded={profile ? 'true' : 'false'}
      data-game-state={gameState}
      data-wallpaper={wallpaper.enabled && wallpaperMedia ? 'true' : 'false'}
      data-notice-acknowledged={noticeAcknowledged ? 'true' : 'false'}
      onPointerDown={handleRootPointerDown}
    >
      <GooDefs />
      <LiquidScene
        section={section}
        reduceMotion={reduceMotion}
        launchHeld={launchHeld}
        launchStatus={launchStatus === 'returned' ? 'done' : launchStatus}
        progress={progress}
        bootStage={sceneStage}
        activeInstanceIndex={Math.min(2, activeBuildIndex)}
        selectedServerIndex={0}
        selectedServer={selectedServer}
        engineValues={engine}
        paused={wallpaper.enabled && Boolean(wallpaperMedia)}
        sceneApiRef={sceneApiRef}
        onMetrics={handleMetrics}
      />

      <WallpaperLayer
        wallpaper={wallpaper}
        media={wallpaperMedia}
        reduceMotion={reduceMotion}
      />

      <div className="hud-scrim" aria-hidden="true" />

      <div className="perimeter" aria-hidden="true">
        <span className="perim perim--top" />
        <span className="perim perim--bottom" />
        <span className="perim perim--left" />
        <span className="perim perim--right" />
        <span className="reg reg--tl" />
        <span className="reg reg--tr" />
        <span className="reg reg--bl" />
        <span className="reg reg--br" />
      </div>

      {section === 'play' && (
        <div className="section-index is-hero" aria-hidden="true">
          {currentSection.index}
        </div>
      )}

      <Rail section={section} reduceMotion={reduceMotion} onSelect={goToSection} />

      <header className="topbar">
        <div className="brand">
          <div className="brand-copy">
            <span className="brand-name">RUSTDROID</span>
            <span className="brand-sub">fork of horizon</span>
          </div>
        </div>
        {authMode !== 'OFFLINE' &&
          profile?.offline !== true &&
          (authState === 'signed_in' || authState === 'signing_in') && (
          <AccountChip
            compact
            authState={authState}
            profile={profile}
            authMode={authMode}
            error={authError}
            onSignIn={handleAuthSignIn}
            onSignOut={handleAuthSignOut}
            onRetry={handleAuthSignIn}
          />
        )}
        <button
          type="button"
          className="credits-btn"
          onClick={() => setCreditsOpen(true)}
          aria-haspopup="dialog"
          aria-label="Art credits and licenses"
        >
          CREDITS
        </button>
        <dl className="telemetry" aria-label="Core telemetry">
          <div className="telemetry__item">
            <dt>CORE</dt>
            <dd>
              <samp>ARM64</samp>
            </dd>
          </div>
          <div className="telemetry__item">
            <dt>RENDER</dt>
            <dd>
              <samp>{renderTelemetryValue}</samp>
            </dd>
          </div>
          {hasEngineTelemetry && (
            <div className="telemetry__item">
              <dt>FRAME</dt>
              <dd>
                <samp>{frameTelemetryValue}</samp>
              </dd>
            </div>
          )}
          {hasEngineTelemetry && (
            <div className="telemetry__item">
              <dt>PING</dt>
              <dd>
                <samp>{pingTelemetryValue}</samp>
              </dd>
            </div>
          )}
        </dl>
      </header>

      <main className="stage max-w-viewport" id="main" ref={stageRef}>
        {section === 'play' && (
          <PlayScreen
            key="play"
            activeBuild={activeBuild}
            backend={engine.backend}
            coreStatus={coreStatus}
            reduceMotion={reduceMotion}
            visibility={appearance.visibility}
          />
        )}
        {section === 'instances' && (
          <InstancesScreen
            key="instances"
            builds={builds}
            activeId={activeBuild.id}
            view={buildView}
            onOpenList={handleOpenBuildList}
            onOpenBuild={handleOpenBuild}
            onSelectBuild={handleSelectBuild}
            onSaveBuild={handleSaveBuild}
            onDeleteBuild={handleDeleteBuild}
            onBuild={handleBuild}
            buildJob={buildJob}
            reduceMotion={reduceMotion}
            nativeInstances={instancesNative}
            busy={instancesBusy}
            note={instancesNote}
            onNativeModAdd={handleNativeModAdd}
            onNativeModInstall={handleNativeModInstall}
            onNativePackInstall={handleNativePackInstall}
            onNativeModRemove={handleNativeModRemove}
            onNativeModToggle={handleNativeModToggle}
            onNativePackAdd={handleNativePackAdd}
            onNativePackRemove={handleNativePackRemove}
            onNativePackToggle={handleNativePackToggle}
            onNativePackMove={handleNativePackMove}
          />
        )}
        {section === 'servers' && (
          <ServersScreen
            key="servers"
            onJoin={handleJoinServer}
            onPlayWorld={handlePlayWorld}
          />
        )}
        {section === 'engine' && (
          <EngineScreen
            key="engine"
            engine={clampEngineForCapabilities(engine, capabilities)}
            capabilities={capabilities}
            onChangeSetting={handleEngineChange}
            onChangeShader={handleShaderChange}
            onChangeOther={handleChangeOther}
            onReset={handleResetEngine}
            metrics={metrics}
            reduceMotion={reduceMotion}
            tab={engineTab}
            onTabChange={(tab) => guardTab(() => setEngineTab(tab))}
            wallpaper={wallpaper}
            wallpaperMedia={wallpaperMedia}
            wallpaperError={wallpaperError}
            nativeAvailable={nativeBridge}
            nativeWallpaperPick={Boolean(nativeBridge && capabilities?.wallpaper?.pick)}
            visibility={appearance.visibility}
            onWallpaperChange={handleWallpaperChange}
            onWallpaperPick={handleWallpaperPick}
            onNativeWallpaperPick={handleNativeWallpaperPick}
            onWallpaperClear={handleWallpaperClear}
            appearance={appearance}
            profiles={profiles}
            activeProfileId={activeProfileId}
            appearanceNote={appearanceNote}
            onAppearanceSelectProfile={handleSelectProfile}
            onAppearanceChange={handleAppearanceChange}
            onApplyProfile={handleApplyProfile}
            onDuplicateProfile={handleDuplicateProfile}
            onDeleteProfile={handleDeleteProfile}
            onExportAppearance={handleExportAppearance}
            onImportAppearance={handleImportAppearance}
            onResetAppearance={handleResetAppearance}
            authState={authState}
            accountProfile={profile}
            authMode={authMode}
            authError={authError}
            onSignIn={handleAuthSignIn}
            onSignOut={handleAuthSignOut}
            onRetryAuth={handleAuthSignIn}
            activeBuildName={activeBuild.name}
            onOpenInstances={() => {
              setBuildView(null);
              goToSection('instances');
            }}
          />
        )}
      </main>

      <SceneCallouts
        section={section}
        activeBuild={activeBuild}
        buildIndex={activeBuildIndex}
        serverSource={serverSource}
        selectedServer={selectedServer}
        engineValues={engine}
        engineTab={engineTab}
        appearance={appearance}
        launchStatus={launchStatus}
        bootStage={bootLabel}
      />

      <div className="dock">
        {appearance.visibility.status && (
          <div className="dock-status">
            <span className="dock-stage">
              <i className={`status-dot is-${statusDotState}`} aria-hidden="true" />
              <span>{bootLabel}</span>
            </span>
            <samp className="dock-percent">{percentRaw}%</samp>
          </div>
        )}
        <div className="launch-magnet" ref={launchMagnetRef}>
          <button
            ref={launchBtnRef}
            type="button"
            className={`launch-btn is-${launchStatus}`}
            onClick={(event) => {
              // Keyboard/programmatic activation only; pointer/touch launches on release.
              if (event.detail === 0) guardLaunch(() => handleLaunch(event));
            }}
            onPointerDown={handleLaunchPointerDown}
            onPointerMove={handleLaunchPointerMove}
            onPointerUp={(e) => releaseLaunch(e, false)}
            onPointerCancel={(e) => releaseLaunch(e, true)}
            onPointerLeave={handleLaunchPointerLeave}
            onKeyDown={handleLaunchKeyDown}
            onKeyUp={handleLaunchKeyUp}
            aria-label={launchAriaLabel}
            aria-describedby="boot-progress-label"
          >
            <span className="launch-glow" aria-hidden="true" />
            <span className="launch-wind" aria-hidden="true" />
            <span className="launch-main">
              <span className="launch-copy">
                <span className="launch-title">{launchTitle}</span>
                <span className="launch-sub">{launchSub}</span>
              </span>
              <ArrowGlyph />
            </span>
            <span
              className="launch-progress"
              id="boot-progress-label"
              role="progressbar"
              aria-label="Shader compile and asset load progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percentRaw}
              aria-valuetext={`${bootLabel}, ${percentRaw} percent`}
            >
              <span
                className="boot-fill"
                aria-hidden="true"
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress)).toFixed(4)})` }}
              />
              <span className="boot-ticks" aria-hidden="true">
                {Array.from({ length: BOOT_SEGMENTS }, (_, index) => (
                  <i key={index} />
                ))}
              </span>
            </span>
          </button>
        </div>
        <span className="sr-only" role="status" aria-live="polite">
          {bootLabel}
        </span>
      </div>

      <div className="section-wipe" ref={wipeRef} aria-hidden="true">
        <span className="section-wipe__bar section-wipe__bar--steel" />
        <span className="section-wipe__bar section-wipe__bar--panel" />
        <span className="section-wipe__bar section-wipe__bar--accent" />
        <span className="section-wipe__bar section-wipe__bar--hair" />
      </div>

      <CreditsDialog open={creditsOpen} onClose={() => setCreditsOpen(false)} />

      {!noticeAcknowledged && (
        <ExperimentalNotice onAcknowledge={handleExperimentalNotice} reduceMotion={reduceMotion} />
      )}
    </div>
  );
}
