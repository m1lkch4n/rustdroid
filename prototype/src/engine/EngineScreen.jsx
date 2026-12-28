// ENGINE catalog — No-Box HUD index of settings categories, each opening its
// own rows with a 48px back control and Esc/Back return.
// Mods and resource packs live in INSTANCES builds since v16.
// Interaction states (:focus-visible, :hover, :active, :disabled) live in engine.css / styles.css.
import { useEffect, useRef, useState } from 'react';
import KineticHeadline from '../KineticHeadline.jsx';
import AppearancePanel from '../appearance/AppearancePanel.jsx';
import WallpaperControls from '../wallpaper/WallpaperControls.jsx';
import {
  ENGINE_CATEGORIES,
  EXPERIMENTAL_SHADERS_NOTE,
  OTHER_DEFS,
  SETTINGS_GROUPS,
  SHADER_DEFS,
  isEngineOptionSupported,
} from './model.js';
import './engine.css';

function shortUuid(uuid) {
  if (typeof uuid !== 'string' || uuid.length < 8) return '';
  return `${uuid.slice(0, 4)}…${uuid.slice(-4)}`;
}

function SettingRow({ id, label, options, foot, value, onChange, capabilities }) {
  const labelId = `eng-${id}-label`;
  const currentSupported = isEngineOptionSupported(id, value, capabilities);
  return (
    <div className="eng-row eng-row--setting">
      <span className="eng-label" id={labelId}>
        <span className="eng-name">{label}</span>
        <span className="eng-sub">
          {foot[value]}
          {currentSupported ? '' : ' · UNSUPPORTED'}
        </span>
      </span>
      <div className="eng-seg" role="group" aria-labelledby={labelId}>
        {options.map((option) => {
          const active = value === option;
          const supported = isEngineOptionSupported(id, option, capabilities);
          return (
            <button
              key={option}
              type="button"
              className={`seg-btn${active ? ' is-active' : ''}`}
              aria-pressed={active}
              aria-disabled={!supported}
              title={supported ? undefined : 'UNSUPPORTED ON THIS DEVICE'}
              disabled={!supported}
              data-jelly="1"
              data-press-scale="0.93"
              onClick={() => onChange(option)}
            >
              {option}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ShaderToggleRow({ def, value, disabled, onChange }) {
  const labelId = `eng-shader-${def.id}-label`;
  const stateText = disabled
    ? 'DISABLED · REQUIRES POST-PROCESSING (M3)'
    : `${value ? 'ON' : 'OFF'} · ${def.hint}`;
  return (
    <div
      className={`eng-row eng-row--setting eng-row--shader${disabled ? ' is-disabled' : ''}`}
      data-shader={def.id}
    >
      <span className="eng-label" id={labelId}>
        <span className="eng-name">{def.label}</span>
        <span className="eng-sub">{stateText}</span>
      </span>
      <button
        type="button"
        className="eng-toggle"
        aria-pressed={value}
        aria-labelledby={labelId}
        aria-describedby={`eng-shader-${def.id}-state`}
        title={disabled ? 'DISABLED: POST-PROCESSING (M3) IS OFF' : `${def.label}: ${value ? 'ON' : 'OFF'}`}
        disabled={disabled}
        data-jelly="1"
        data-press-scale="0.94"
        onClick={() => onChange(def.id, !value)}
      >
        <span className="eng-switch" aria-hidden="true" />
        <span className="sr-only">{`${def.label} ${value ? 'ON' : 'OFF'}`}</span>
      </button>
      <span className="sr-only" id={`eng-shader-${def.id}-state`}>
        {stateText}
      </span>
    </div>
  );
}

function ShaderSection({ shaders, onChange }) {
  const postEnabled = shaders?.postProcessing !== false;
  return (
    <section className="eng-shaders" aria-labelledby="eng-shaders-title">
      <header className="eng-shaders-head">
        <h3 className="eng-shaders-title" id="eng-shaders-title">
          SHADERS // <span className="eng-exp-badge">EXPERIMENTAL</span>
        </h3>
        <p className="eng-shaders-note">{EXPERIMENTAL_SHADERS_NOTE}</p>
        <p className="eng-shaders-ru" lang="ru">
          ЭКСПЕРИМЕНТАЛЬНО // ВОЗМОЖНЫ ВИЗУАЛЬНЫЕ ГЛИТЧИ ИЛИ НИЖЕ FPS
        </p>
      </header>
      <div className="eng-list" role="group" aria-label="Experimental shader settings">
        {SHADER_DEFS.map((def) => (
          <ShaderToggleRow
            key={def.id}
            def={def}
            value={shaders?.[def.id] !== false}
            disabled={def.id !== 'postProcessing' && !postEnabled}
            onChange={onChange}
          />
        ))}
      </div>
    </section>
  );
}

function AccountSection({
  authState,
  accountProfile,
  authMode,
  error,
  onSignIn,
  onSignOut,
  onRetryAuth,
}) {
  const state = ['signed_out', 'signing_in', 'signed_in', 'error'].includes(authState)
    ? authState
    : 'error';
  const signedIn = state === 'signed_in';
  const busy = state === 'signing_in';
  const bridgeError = error === 'E_BRIDGE';
  const mode = authMode || 'UNKNOWN';
  const uuid = signedIn && typeof accountProfile?.id === 'string' ? shortUuid(accountProfile.id) : '';

  let action = null;
  if (signedIn) {
    action = { label: 'SIGN OUT', run: onSignOut };
  } else if (busy) {
    action = { label: 'WAIT', run: null };
  } else if (state === 'error') {
    action = bridgeError ? null : { label: 'RETRY', run: onRetryAuth };
  } else if (mode === 'OFFLINE') {
    action = { label: 'USE OFFLINE', run: onSignIn };
  } else if (mode === 'MICROSOFT') {
    action = { label: 'SIGN IN', run: onSignIn };
  }

  const status = signedIn
    ? [accountProfile?.name || 'PLAYER', uuid].filter(Boolean).join(' · ')
    : busy
      ? 'SIGNING IN'
      : state === 'error'
        ? `AUTH ERROR · ${error || 'E_AUTH'}`
        : 'NOT SIGNED IN';

  return (
    <div className="eng-account" role="group" aria-label="Account">
      <div className="eng-row eng-row--account">
        <span className="eng-label">
          <span className="eng-name">ACCOUNT</span>
          <span className="eng-sub">{status}</span>
        </span>
        <span className="eng-state">{mode}</span>
        {action ? (
          <button
            type="button"
            className="eng-account-action"
            data-jelly="1"
            data-press-scale="0.95"
            disabled={!action.run}
            onClick={action.run || undefined}
          >
            {action.label}
          </button>
        ) : (
          <span className="eng-state is-error">{bridgeError ? 'NO BRIDGE' : 'NO ACTION'}</span>
        )}
      </div>
    </div>
  );
}

function ResetControl({ onReset }) {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef(0);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleClick = () => {
    if (!armed) {
      setArmed(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    window.clearTimeout(timerRef.current);
    setArmed(false);
    onReset();
  };

  return (
    <div className="eng-reset-wrap">
      <button
        type="button"
        className={`eng-reset${armed ? ' is-armed' : ''}`}
        data-armed={armed ? 'true' : 'false'}
        data-jelly="1"
        data-press-scale="0.97"
        onClick={handleClick}
      >
        <span className="eng-reset__label">{armed ? 'CONFIRM RESET' : 'RESET ALL SETTINGS'}</span>
        <span className="eng-reset__hint" aria-hidden="true">
          {armed ? 'CLICK AGAIN' : '2-STEP'}
        </span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {armed ? 'Press again within 3 seconds to reset all settings.' : ''}
      </span>
    </div>
  );
}

function OtherPanel({
  engine,
  onChangeOther,
  onReset,
  wallpaper,
  wallpaperMedia,
  wallpaperError,
  nativeAvailable,
  nativeWallpaperPick,
  reduceMotion,
  onWallpaperChange,
  onWallpaperPick,
  onNativeWallpaperPick,
  onWallpaperClear,
  authState,
  accountProfile,
  authMode,
  authError,
  onSignIn,
  onSignOut,
  onRetryAuth,
  activeBuildName,
  onOpenInstances,
}) {
  return (
    <div className="eng-wrap">
      <div className="eng-list" role="group" aria-label="Extended launcher settings">
        {OTHER_DEFS.map((group) => (
          <SettingRow
            key={group.id}
            id={group.id}
            label={group.label}
            options={group.options}
            foot={group.foot}
            value={engine.other[group.id]}
            onChange={(value) => onChangeOther(group.id, value)}
          />
        ))}
      </div>
      <div className="eng-build-row">
        <span className="eng-label">
          <span className="eng-name">ACTIVE BUILD</span>
          <span className="eng-sub">{activeBuildName || 'DEFAULT'}</span>
        </span>
        <button
          type="button"
          className="eng-build-link"
          data-jelly="1"
          data-press-scale="0.96"
          onClick={onOpenInstances}
        >
          INSTANCES →
        </button>
      </div>
      <AccountSection
        authState={authState}
        accountProfile={accountProfile}
        authMode={authMode}
        error={authError}
        onSignIn={onSignIn}
        onSignOut={onSignOut}
        onRetryAuth={onRetryAuth}
      />
      <WallpaperControls
        wallpaper={wallpaper}
        media={wallpaperMedia}
        nativeAvailable={nativeAvailable}
        nativePick={nativeWallpaperPick}
        reduceMotion={reduceMotion}
        error={wallpaperError}
        onChange={onWallpaperChange}
        onPick={onWallpaperPick}
        onNativePick={onNativeWallpaperPick}
        onClear={onWallpaperClear}
      />
      <ResetControl onReset={onReset} />
    </div>
  );
}

export default function EngineScreen({
  engine,
  capabilities,
  onChangeSetting,
  onChangeShader,
  onChangeOther,
  onReset,
  metrics,
  reduceMotion,
  tab,
  onTabChange,
  wallpaper,
  wallpaperMedia,
  wallpaperError,
  nativeAvailable,
  nativeWallpaperPick,
  visibility = { status: true, engine: true, lastWorld: true },
  onWallpaperChange,
  onWallpaperPick,
  onNativeWallpaperPick,
  onWallpaperClear,
  appearance,
  profiles,
  activeProfileId,
  appearanceNote,
  onAppearanceSelectProfile,
  onAppearanceChange,
  onApplyProfile,
  onDuplicateProfile,
  onDeleteProfile,
  onExportAppearance,
  onImportAppearance,
  onResetAppearance,
  authState,
  accountProfile,
  authMode,
  authError,
  onSignIn,
  onSignOut,
  onRetryAuth,
  activeBuildName,
  onOpenInstances,
}) {
  const backRef = useRef(null);
  const catRefs = useRef({});
  const pendingFocusRef = useRef(null);
  const activeCategory = ENGINE_CATEGORIES.find((category) => category.id === tab) || null;

  useEffect(() => {
    const pending = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (pending === 'back') backRef.current?.focus();
    else if (pending?.startsWith('cat:')) catRefs.current[pending.slice(4)]?.focus();
  }, [tab]);

  const openCategory = (id) => {
    pendingFocusRef.current = 'back';
    onTabChange(id);
  };

  const closeCategory = () => {
    if (tab) pendingFocusRef.current = `cat:${tab}`;
    onTabChange(null);
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && activeCategory) {
      event.preventDefault();
      closeCategory();
    }
  };

  const pad = (value) => String(value).padStart(2, '0');

  const categoryCounts = {
    render: pad(SETTINGS_GROUPS.length + SHADER_DEFS.length),
    interface: pad(profiles.length),
    other: pad(OTHER_DEFS.length + 3),
  };

  const metricItems = !activeCategory
    ? [
        ['CATS', pad(ENGINE_CATEGORIES.length)],
        ['BUILD', activeBuildName || 'DEFAULT'],
        ['RENDER', engine.backend],
      ]
    : activeCategory.id === 'render'
      ? [
          ['CALLS', metrics.calls ? pad(metrics.calls) : '--'],
          ['DPR', metrics.dpr ? metrics.dpr.toFixed(2) : '--'],
          ['CTX', metrics.backend || 'WEBGL2'],
        ]
      : activeCategory.id === 'interface'
        ? [
            ['ACCENT', appearance.accent],
            ['DENSITY', appearance.density],
            ['TEXT', `${appearance.textScale}%`],
          ]
        : [
            ['TELEM', engine.other.telemetry],
            ['UPDATES', engine.other.updateChannel],
            ['KEEP', engine.other.keepOpen],
          ];

  return (
    <section className="screen screen--engine" aria-labelledby="engine-title" onKeyDown={handleKeyDown}>
      <header className="screen-head">
        <KineticHeadline
          as="h1"
          id="engine-title"
          className="screen-title"
          text="ENGINE / GPU"
          reduceMotion={reduceMotion}
        />
      </header>
      <p className="sr-only">
        Render settings, interface and other options. Changes apply to next boot.
      </p>

      <div className="engine-panel" id="engine-panel">
        {activeCategory ? (
          <>
            <button
              type="button"
              className="eng-back"
              ref={backRef}
              data-jelly="1"
              data-press-scale="0.98"
              onClick={closeCategory}
            >
              <span className="eng-back__arrow" aria-hidden="true">
                ←
              </span>
              ALL SETTINGS
            </button>
            <h2 className="sr-only">{activeCategory.label}</h2>
            <div className="eng-cat-body" key={activeCategory.id}>
              {activeCategory.id === 'render' && (
                <>
                  <div className="eng-list" role="group" aria-label="Engine launch settings">
                    {SETTINGS_GROUPS.map((group) => (
                      <SettingRow
                        key={group.id}
                        id={group.id}
                        label={group.label}
                        options={group.options}
                        foot={group.foot}
                        value={engine[group.id]}
                        capabilities={capabilities}
                        onChange={(value) => onChangeSetting(group.id, value)}
                      />
                    ))}
                  </div>
                  <ShaderSection shaders={engine.shaders} onChange={onChangeShader} />
                </>
              )}
              {activeCategory.id === 'interface' && (
                <AppearancePanel
                  appearance={appearance}
                  profiles={profiles}
                  activeProfileId={activeProfileId}
                  onSelectProfile={onAppearanceSelectProfile}
                  onChange={onAppearanceChange}
                  onApplyProfile={onApplyProfile}
                  onDuplicateProfile={onDuplicateProfile}
                  onDeleteProfile={onDeleteProfile}
                  onExport={onExportAppearance}
                  onImport={onImportAppearance}
                  onReset={onResetAppearance}
                  note={appearanceNote}
                />
              )}
              {activeCategory.id === 'other' && (
                <OtherPanel
                  engine={engine}
                  onChangeOther={onChangeOther}
                  onReset={onReset}
                  wallpaper={wallpaper}
                  wallpaperMedia={wallpaperMedia}
                  wallpaperError={wallpaperError}
                  nativeAvailable={nativeAvailable}
                  nativeWallpaperPick={nativeWallpaperPick}
                  reduceMotion={reduceMotion}
                  onWallpaperChange={onWallpaperChange}
                  onWallpaperPick={onWallpaperPick}
                  onNativeWallpaperPick={onNativeWallpaperPick}
                  onWallpaperClear={onWallpaperClear}
                  authState={authState}
                  accountProfile={accountProfile}
                  authMode={authMode}
                  authError={authError}
                  onSignIn={onSignIn}
                  onSignOut={onSignOut}
                  onRetryAuth={onRetryAuth}
                  activeBuildName={activeBuildName}
                  onOpenInstances={onOpenInstances}
                />
              )}
            </div>
          </>
        ) : (
          <ul className="eng-list eng-cat-list" role="list" aria-label="Engine settings categories">
            {ENGINE_CATEGORIES.map((category, index) => (
              <li key={category.id}>
                <button
                  type="button"
                  className="eng-cat"
                  ref={(el) => {
                    catRefs.current[category.id] = el;
                  }}
                  aria-label={`Open ${category.label}`}
                  aria-controls="engine-panel"
                  data-jelly="1"
                  data-press-scale="0.985"
                  onClick={() => openCategory(category.id)}
                >
                  <span className="eng-cat-index" aria-hidden="true">
                    {pad(index + 1)}
                  </span>
                  <span className="eng-label">
                    <span className="eng-name">{category.label}</span>
                    <span className="eng-sub">{category.note}</span>
                  </span>
                  <span className="eng-cat-count">{categoryCounts[category.id]}</span>
                  <span className="eng-cat-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {visibility.engine && (
        <div className="engine-metrics" aria-label="Engine metrics" data-stagger="1">
          {metricItems.map(([label, value]) => (
            <span key={label}>
              {label} <samp>{value}</samp>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
