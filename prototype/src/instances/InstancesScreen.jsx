// INSTANCES = isolated mod builds. HUD rows only: no cards, no rounded boxes.
// List -> build editor -> mod/pack picker; persistence and the active build
// live in App.jsx.
// States: :focus-visible, :hover (fine pointers), :active, :disabled are
// defined in instances.css.
import { useEffect, useRef, useState } from 'react';
import KineticHeadline from '../KineticHeadline.jsx';
import { getModCatalog } from '../lib/native.js';
import { describeInstanceError, mapNativeEntries } from './bridge.js';
import {
  BUILD_MODE_FOOT,
  BUILD_MODE_LABELS,
  BUILD_MODES,
  MOD_REGISTRY_HOST,
  buildMetaLine,
  createBuildId,
  createDefaultPack,
  normalizeModList,
  validateBuildName,
} from './model.js';
import './instances.css';

const KIND_LABELS = {
  mod: 'CONTENT',
  'native-mod': 'NATIVE',
  modpack: 'MODPACK',
  resourcepack: 'PACK',
  shader: 'SHADER',
  shaderpack: 'SHADER PACK',
  datapack: 'DATAPACK',
};

const STATUS_TONE = {
  READY: 'ok',
  'NEEDS BUILD': 'warn',
  BUILDING: 'accent',
  ERROR: 'danger',
};

function Monogram({ name }) {
  return (
    <span className="build-mono" aria-hidden="true">
      {String(name || '?').slice(0, 2).toUpperCase()}
    </span>
  );
}

function statusLabel(build, buildJob) {
  if (buildJob && buildJob.id === build.id) {
    return buildJob.status === 'BUILDING' ? `BUILDING ${buildJob.progress}%` : buildJob.status;
  }
  return build.status;
}

function SyncStatus({ busy, note }) {
  if (busy) {
    return (
      <div className="build-sync" role="status" aria-live="polite">
        <span className="build-sync__label">{busy}</span>
        <span className="build-sync__track" aria-hidden="true">
          <span className="build-sync__bar" />
        </span>
      </div>
    );
  }
  if (!note) return null;
  return (
    <p
      className={`build-note build-sync-note${
        note.tone === 'error' ? ' is-error' : note.tone === 'ok' ? ' is-ok' : ''
      }`}
      role="status"
      aria-live="polite"
    >
      {note.text}
    </p>
  );
}

function BuildRow({ build, index, active, onOpen, busy }) {
  return (
    <li>
      <button
        type="button"
        className={`build-row${active ? ' is-active' : ''}`}
        aria-current={active ? 'true' : undefined}
        aria-label={`Open build ${build.name}`}
        disabled={busy}
        data-jelly="1"
        data-press-scale="0.99"
        onClick={() => onOpen(build.id)}
      >
        <span className="build-index" aria-hidden="true">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="build-main">
          <span className="build-name">{build.name}</span>
          <span className="build-meta">{buildMetaLine(build)}</span>
        </span>
        <span className={`build-status is-${STATUS_TONE[build.status] || 'warn'}`}>
          {build.status}
        </span>
        <span className="build-arrow" aria-hidden="true">
          →
        </span>
      </button>
    </li>
  );
}

function BuildList({
  builds,
  activeId,
  onOpenBuild,
  onSelectBuild,
  onBuild,
  onDeleteBuild,
  buildJob,
  reduceMotion,
  busy,
  note,
}) {
  const [deleteArmed, setDeleteArmed] = useState(false);
  const timerRef = useRef(0);
  const active = builds.find((build) => build.id === activeId) || builds[0] || null;

  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  useEffect(() => {
    setDeleteArmed(false);
  }, [activeId]);

  const armDelete = () => {
    if (!active || active.id === 'default') return;
    if (deleteArmed) {
      window.clearTimeout(timerRef.current);
      setDeleteArmed(false);
      onDeleteBuild(active.id);
      return;
    }
    setDeleteArmed(true);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setDeleteArmed(false), 3000);
  };

  return (
    <section className="screen screen--instances" aria-labelledby="instances-title">
      <header className="screen-head">
        <KineticHeadline
          as="h1"
          id="instances-title"
          className="screen-title"
          text="INSTANCES"
          reduceMotion={reduceMotion}
        />
      </header>
      <p className="screen-desc build-hint" data-stagger="1">
        MOD PROFILES // CREATE ONE, ADD MODS &amp; PACKS, THEN BUILD AND LAUNCH FROM PLAY
      </p>
      <SyncStatus busy={busy} note={note} />

      <div className="build-list-actions" data-stagger="1">
        <button
          type="button"
          className="build-new"
          disabled={busy}
          data-jelly="1"
          data-press-scale="0.97"
          onClick={() => onOpenBuild('new')}
        >
          + CREATE NEW BUILD
        </button>
      </div>

      {builds.length === 0 ? (
        <div className="build-empty" role="status" data-stagger="1">
          <p className="build-empty__title">NO BUILDS YET</p>
          <p className="build-empty__text">CREATE A BUILD TO PICK MODS, PACKS AND A PERFORMANCE MODE.</p>
        </div>
      ) : (
        <ul className="build-list" role="list" aria-label="Game builds" data-stagger="1">
          {builds.map((build, index) => (
            <BuildRow
              key={build.id}
              build={build}
              index={index}
              active={build.id === active?.id}
              onOpen={onOpenBuild}
              busy={busy}
            />
          ))}
        </ul>
      )}

      {active && (
        <div className="build-active" data-stagger="1">
          <button
            type="button"
            className="build-active__name"
            disabled={busy}
            onClick={() => onSelectBuild(active.id)}
            aria-pressed={active.id === activeId}
            title="Set as active build"
          >
            <span className="build-active__key">ACTIVE</span>
            <span className="build-active__value">{active.name}</span>
          </button>
          <div className="build-active__actions">
            <button
              type="button"
              className="build-text"
              disabled={busy}
              onClick={() => onOpenBuild(active.id)}
            >
              OPEN
            </button>
            <button
              type="button"
              className="build-text"
              disabled={
                busy || Boolean(buildJob?.id === active.id && buildJob.status === 'BUILDING')
              }
              onClick={() => onBuild(active)}
            >
              {buildJob?.id === active.id && buildJob.status === 'BUILDING'
                ? `BUILDING ${buildJob.progress}%`
                : 'BUILD'}
            </button>
            <button
              type="button"
              className={`build-text build-text--danger${deleteArmed ? ' is-armed' : ''}`}
              disabled={active.id === 'default' || busy}
              onClick={armDelete}
            >
              {deleteArmed ? 'CONFIRM DELETE' : 'DELETE'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Toggle({ on, locked, busy, name, onToggle }) {
  return (
    <button
      type="button"
      className="build-toggle"
      aria-pressed={on}
      aria-label={locked ? `${name} locked on` : `${on ? 'Disable' : 'Enable'} ${name}`}
      disabled={locked || busy}
      data-jelly="1"
      data-press-scale="0.9"
      onClick={onToggle}
    >
      <span className="build-switch" aria-hidden="true" />
    </button>
  );
}

function BackRow({ label, onClick, backRef }) {
  return (
    <button type="button" className="build-back" ref={backRef} onClick={onClick}>
      <span className="build-back__arrow" aria-hidden="true">
        ←
      </span>
      {label}
    </button>
  );
}

function Picker({
  mode,
  nativeInstances,
  mods,
  packs,
  onToggleMod,
  onAddPack,
  onRemovePack,
  onInstall,
  onClose,
}) {
  const [state, setState] = useState({ status: 'loading', entries: [], error: '' });
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState('');
  const [installError, setInstallError] = useState('');
  const backRef = useRef(null);

  useEffect(() => {
    backRef.current?.focus();
  }, []);

  const isPackMode = mode === 'packs';

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    setState((prev) => ({ ...prev, status: 'loading', error: '' }));
    const load = () => {
      getModCatalog(
        nativeInstances
          ? { query: query.trim(), kind: isPackMode ? 'resourcepack' : 'mod' }
          : {},
      ).then((result) => {
        if (cancelled) return;
        if (result.ok) {
          const raw = Array.isArray(result.data?.entries) ? result.data.entries : result.data;
          const entries = nativeInstances
            ? (Array.isArray(raw) ? raw : [])
                .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string')
                .map((entry) => ({
                  id: entry.id,
                  name: String(entry.name).slice(0, 80),
                  summary: String(entry.summary || '').slice(0, 160),
                  version: String(entry.version || ''),
                  kind: String(entry.kind || 'mod'),
                  source: entry.source === 'MODRINTH' ? 'MODRINTH' : 'HORIZON',
                  downloads: Number.isFinite(entry.downloads) ? entry.downloads : 0,
                  authors: String(entry.authors || ''),
                  installable: entry.installable !== false,
                  reason: String(entry.reason || ''),
                  fileName: String(entry.fileName || ''),
                }))
            : normalizeModList(raw);
          setState({ status: 'ready', entries, error: '' });
        } else {
          setState({
            status: 'error',
            entries: [],
            error: result.error?.code || 'E_UNSUPPORTED',
          });
        }
      });
    };
    if (nativeInstances && query.trim()) timer = window.setTimeout(load, 280);
    else load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [nativeInstances, isPackMode, query, reload]);

  const q = query.trim().toLowerCase();
  const pool = nativeInstances
    ? state.entries
    : state.entries.filter((entry) =>
        isPackMode ? entry.kind === 'resourcepack' : entry.kind !== 'resourcepack',
      );
  const visible = nativeInstances || !q
    ? pool
    : pool.filter((entry) =>
        `${entry.name} ${entry.id} ${entry.summary}`.toLowerCase().includes(q),
      );
  const selectedIds = new Set((isPackMode ? packs : mods).map((item) => item.fileName || item.id));
  const title = isPackMode
    ? nativeInstances
      ? 'BROWSE RESOURCE PACKS'
      : 'SELECT RESOURCE PACKS'
    : nativeInstances
      ? 'BROWSE HORIZON MODS'
      : 'SELECT MODS';
  const emptyTitle = nativeInstances
    ? q
      ? `NO RESULTS FOR “${query.trim()}”`
      : isPackMode
        ? 'NO RESOURCE PACKS IN CATALOG'
        : 'NO MODS IN CATALOG'
    : isPackMode
      ? 'NO RESOURCE PACKS IN CATALOG'
      : 'MOD CATALOG // VIA HORIZON REGISTRY';
  const emptyText = nativeInstances
    ? isPackMode
      ? 'TRY ANOTHER QUERY // SOURCES: MODRINTH + HORIZON REGISTRY'
      : 'TRY ANOTHER QUERY // SOURCE: HORIZON REGISTRY'
    : `REGISTRY // ${MOD_REGISTRY_HOST}`;

  const install = async (entry) => {
    if (!onInstall || busyId) return;
    setBusyId(entry.id);
    setInstallError('');
    const result = await onInstall(entry);
    if (!result?.ok) setInstallError(describeInstanceError(result?.error));
    setBusyId('');
  };

  return (
    <section className="screen screen--instances build-editor build-picker" aria-labelledby="picker-title">
      <h2 id="picker-title" className="sr-only">
        {title}
      </h2>
      <BackRow label="BUILD" onClick={onClose} backRef={backRef} />
      {nativeInstances && (
        <p className="build-steps">
          {isPackMode
            ? 'MODRINTH + HORIZON REGISTRY // 26.3 ZIP PACKS // SHA-512 / SHA-256 CHECKED BEFORE INSTALL'
            : 'HORIZON REGISTRY // CONTENT .HMOD INSTALLS DIRECTLY // NATIVE MODS NEED A COMPILE SERVICE'}
        </p>
      )}
      <div className="build-field">
        <label className="build-label" htmlFor="build-picker-search">
          SEARCH
        </label>
        <input
          id="build-picker-search"
          className="build-input"
          type="search"
          aria-label={isPackMode ? 'Search resource packs' : 'Search mods'}
          value={query}
          placeholder={nativeInstances ? 'NAME, TAG OR AUTHOR' : 'NAME OR ID'}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {installError && (
        <p className="build-note is-error" role="alert">
          {installError}
        </p>
      )}

      <div className="build-catalog" aria-live="polite">
        {state.status === 'loading' && (
          <p className="build-note">{nativeInstances ? 'SEARCHING CATALOG…' : 'LOADING CATALOG…'}</p>
        )}
        {state.status === 'error' && (
          <div className="build-empty build-empty--inline" role="alert">
            <p className="build-empty__title">CATALOG UNAVAILABLE</p>
            <p className="build-empty__text">
              {nativeInstances ? 'NETWORK OR REGISTRY ERROR // ' : 'ERROR // '}
              {state.error}
            </p>
            <button type="button" className="build-text" onClick={() => setReload((n) => n + 1)}>
              RETRY
            </button>
          </div>
        )}
        {state.status === 'ready' && pool.length === 0 && (
          <div className="build-empty build-empty--inline" role="status">
            <p className="build-empty__title measure">{emptyTitle}</p>
            <p className="build-empty__text">{emptyText}</p>
          </div>
        )}
        {state.status === 'ready' && pool.length > 0 && visible.length === 0 && !nativeInstances && (
          <p className="build-note" role="status">
            NO MATCH FOR “{query.trim()}”
          </p>
        )}
        {visible.length > 0 && (
          <ul className="build-catalog-list" role="list" aria-label={title}>
            {visible.map((entry) => {
              const installed = selectedIds.has(entry.fileName) || selectedIds.has(entry.id);
              const isBusy = busyId === entry.id;
              return (
                <li
                  key={`${entry.source || 'local'}:${entry.id}`}
                  className={`catalog-row${installed ? ' is-on' : ''}`}
                >
                  <Monogram name={entry.name} />
                  <span className="catalog-main">
                    <span className="catalog-name">{entry.name}</span>
                    <span className="catalog-meta">
                      {nativeInstances
                        ? [
                            entry.version,
                            entry.source === 'MODRINTH'
                              ? 'MODRINTH'
                              : entry.kind === 'native-mod'
                                ? 'NATIVE'
                                : 'HORIZON',
                            entry.downloads ? `${entry.downloads} DL` : '',
                            entry.authors,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : [entry.version, KIND_LABELS[entry.kind] || entry.kind, entry.source]
                            .filter(Boolean)
                            .join(' · ')}
                    </span>
                    {entry.summary && <span className="catalog-meta catalog-summary">{entry.summary}</span>}
                  </span>
                  {nativeInstances ? (
                    entry.installable === false ? (
                      <button
                        type="button"
                        className="catalog-add"
                        disabled
                        title={entry.reason || 'Not installable in this build'}
                        aria-label={`${entry.name}: ${entry.reason || 'not installable'}`}
                      >
                        NO COMPILE
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`catalog-add${installed ? ' is-on' : ''}`}
                        disabled={installed || Boolean(busyId)}
                        aria-label={installed ? `${entry.name} installed` : `Install ${entry.name}`}
                        data-jelly="1"
                        data-press-scale="0.94"
                        onClick={() => install(entry)}
                      >
                        {installed ? 'INSTALLED' : isBusy ? '…' : 'INSTALL'}
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className={`catalog-add${installed ? ' is-on' : ''}`}
                      aria-pressed={installed}
                      aria-label={`${installed ? 'Remove' : 'Add'} ${entry.name}`}
                      data-jelly="1"
                      data-press-scale="0.94"
                      onClick={() => {
                        if (isPackMode) {
                          if (installed) {
                            const pack = packs.find((item) => item.id === entry.id);
                            if (pack) onRemovePack(pack.id);
                          } else {
                            onAddPack(entry);
                          }
                        } else {
                          onToggleMod(entry);
                        }
                      }}
                    >
                      {installed ? 'REMOVE' : 'ADD'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function PackRow({ pack, canUp, canDown, busy, onToggle, onMove, onRemove }) {
  const locked = Boolean(pack.locked);
  const on = locked || pack.enabled;
  return (
    <li className={`build-pack-row${on ? ' is-on' : ''}${locked ? ' is-locked' : ''}`}>
      <Toggle
        on={on}
        locked={locked}
        busy={busy}
        name={pack.name}
        onToggle={() => onToggle(pack.id)}
      />
      <span className="build-pack-main">
        <span className="build-pack-name">{pack.name}</span>
        <span className="build-pack-meta">
          {locked ? 'BASE · LOCKED ON' : [pack.version, pack.source].filter(Boolean).join(' · ')}
        </span>
      </span>
      {!locked && (
        <>
          <button
            type="button"
            className="build-icon-btn"
            aria-label={`Move ${pack.name} up`}
            disabled={!canUp || busy}
            onClick={() => onMove(pack.id, -1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="build-icon-btn"
            aria-label={`Move ${pack.name} down`}
            disabled={!canDown || busy}
            onClick={() => onMove(pack.id, 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="build-icon-btn build-icon-btn--danger"
            aria-label={`Remove ${pack.name}`}
            disabled={busy}
            onClick={() => onRemove(pack.id)}
          >
            ×
          </button>
        </>
      )}
    </li>
  );
}

function BuildEditor({
  build,
  builds,
  buildJob,
  onBack,
  onSave,
  onDelete,
  onBuild,
  nativeInstances,
  busy,
  note,
  onNativeModAdd,
  onNativeModInstall,
  onNativeModRemove,
  onNativeModToggle,
  onNativePackAdd,
  onNativePackInstall,
  onNativePackRemove,
  onNativePackToggle,
  onNativePackMove,
}) {
  const backRef = useRef(null);
  const [name, setName] = useState(build?.name || '');
  const [mode, setMode] = useState(build?.mode || 'MAX');
  const [mods, setMods] = useState(build?.mods || []);
  const [packs, setPacks] = useState(build?.packs || [createDefaultPack()]);
  const [picker, setPicker] = useState(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [savedNote, setSavedNote] = useState('');
  const deleteTimer = useRef(0);

  useEffect(() => {
    backRef.current?.focus();
  }, []);
  useEffect(() => () => window.clearTimeout(deleteTimer.current), []);

  const validation = validateBuildName(name, builds, build?.id || null);
  const isDefault = build?.id === 'default';
  const entriesReady = !nativeInstances || Boolean(build?.detailLoaded);
  const canEditEntries = Boolean(build?.id) && entriesReady;

  const refreshMods = (result) => {
    if (result?.ok && !result.data?.cancelled && Array.isArray(result.data?.mods)) {
      setMods(mapNativeEntries(result.data.mods, 'mod'));
    }
  };
  const refreshPacks = (result) => {
    if (result?.ok && !result.data?.cancelled && Array.isArray(result.data?.packs)) {
      setPacks(mapNativeEntries(result.data.packs, 'resourcepack'));
    }
  };
  const job = buildJob && buildJob.id === build?.id ? buildJob : null;
  const building = job?.status === 'BUILDING';
  const modsCount = mods.length;
  const packsCount = packs.filter((pack) => pack.locked || pack.enabled).length;

  const changed =
    !build ||
    build.name !== (validation.ok ? validation.name : name) ||
    build.mode !== mode ||
    JSON.stringify(build.mods || []) !== JSON.stringify(mods) ||
    JSON.stringify(build.packs || []) !== JSON.stringify(packs);
  const makeNext = () => ({
    ...(build || {}),
    id: build?.id || createBuildId(validation.name || name, builds.map((item) => item.id)),
    name: validation.ok ? validation.name : String(name).trim().slice(0, 32),
    mode,
    mods,
    packs,
    status: build?.status === 'READY' && !changed ? 'READY' : 'NEEDS BUILD',
    updatedAt: Date.now(),
  });

  if (picker) {
    return (
      <Picker
        mode={picker}
        nativeInstances={nativeInstances}
        mods={mods}
        packs={packs}
        onInstall={async (entry) => {
          const result = picker === 'packs'
            ? await onNativePackInstall(build.id, entry.source, entry.id, entry.version || null)
            : await onNativeModInstall(build.id, entry.source, entry.id, entry.version || null);
          if (result?.ok) {
            if (picker === 'packs') refreshPacks(result);
            else refreshMods(result);
          }
          return result;
        }}
        onToggleMod={(entry) =>
          setMods((prev) =>
            prev.some((mod) => mod.id === entry.id)
              ? prev.filter((mod) => mod.id !== entry.id)
              : [...prev, entry],
          )
        }
        onAddPack={(entry) =>
          setPacks((prev) => {
            const locked = prev.filter((pack) => pack.locked);
            const rest = prev.filter((pack) => !pack.locked && pack.id !== entry.id);
            return [...rest, entry, ...locked];
          })
        }
        onRemovePack={(id) => setPacks((prev) => prev.filter((pack) => pack.id !== id))}
        onClose={() => setPicker(null)}
      />
    );
  }

  return (
    <section className="screen screen--instances build-editor" aria-labelledby="build-editor-title">
      <h2 id="build-editor-title" className="sr-only">
        {isDefault ? 'Edit DEFAULT build' : build ? `Edit ${build.name}` : 'New build'}
      </h2>
      <BackRow label="ALL BUILDS" onClick={onBack} backRef={backRef} />
      <SyncStatus busy={busy} note={note} />
      <p className="build-steps">
        01 NAME · 02 MODE · 03 ADD MODS / PACKS · 04 BUILD · 05 LAUNCH FROM PLAY
      </p>

      <div className="build-editor-body">
        <div className="build-editor-meta">
          <div className="build-field">
            <label className="build-label" htmlFor="build-name">
            NAME
          </label>
            <input
              id="build-name"
              className="build-input"
              aria-label="Build name"
              value={name}
              maxLength={32}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!validation.ok}
              aria-describedby="build-name-note"
              onChange={(event) => setName(event.target.value)}
            />
            <span
              id="build-name-note"
              className={`build-field-note${validation.ok ? '' : ' is-error'}`}
              role={validation.ok ? undefined : 'alert'}
            >
              {validation.ok ? `${validation.name.length}/32` : validation.message}
            </span>
          </div>

          <div className="build-block build-block--mode">
            <span className="build-label" id="build-mode-label">
              BUILD MODE
            </span>
            <div className="build-seg" role="group" aria-labelledby="build-mode-label">
              {BUILD_MODES.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`seg-btn${mode === option ? ' is-active' : ''}`}
                  aria-pressed={mode === option}
                  onClick={() => setMode(option)}
                >
                  {BUILD_MODE_LABELS[option]}
                </button>
              ))}
            </div>
            <p className="build-foot">{BUILD_MODE_FOOT[mode]}</p>
          </div>
        </div>

        <div className="build-editor-columns">
        <div className="build-block build-block--mods">
          <div className="build-block-head">
            <span className="build-label">MODS</span>
            <span className="build-count">
              {nativeInstances
                ? `${mods.filter((mod) => mod.enabled).length} ENABLED`
                : `${modsCount} SELECTED`}
            </span>
            {nativeInstances ? (
              <div className="build-add-group">
                <button
                  type="button"
                  className="build-add"
                  disabled={busy || !canEditEntries}
                  title="Pick a Horizon content mod (.hmod) from device storage"
                  onClick={() => {
                    if (!canEditEntries) return;
                    onNativeModAdd(build.id).then(refreshMods);
                  }}
                >
                  + ADD MOD
                </button>
                <button
                  type="button"
                  className="build-add build-add--ghost"
                  disabled={busy || !canEditEntries}
                  title="Search Horizon registry and Modrinth"
                  onClick={() => setPicker('mods')}
                >
                  BROWSE
                </button>
              </div>
            ) : (
              <button type="button" className="build-add" onClick={() => setPicker('mods')}>
                + SELECT MODS
              </button>
            )}
          </div>
          {nativeInstances && !canEditEntries && (
            <p className="build-note">LOADING BUILD ENTRIES…</p>
          )}
          {mods.length === 0 && (
            <p className="build-note build-note--empty">
              NO MODS YET // {nativeInstances ? 'ADD A .HMOD OR BROWSE HORIZON' : 'TAP + SELECT MODS'}
            </p>
          )}
          {mods.length > 0 && (
            <ul className={nativeInstances ? 'build-pack-list' : 'build-chip-list'} role="list" aria-label="Selected mods">
              {nativeInstances
                ? mods.map((mod) => {
                    const fileName = mod.fileName || mod.id;
                    return (
                      <li key={mod.id} className={`build-pack-row build-pack-row--mod${mod.enabled ? ' is-on' : ''}`}>
                        <Toggle
                          on={mod.enabled !== false}
                          busy={busy || !canEditEntries}
                          name={mod.name}
                          onToggle={() => {
                            onNativeModToggle(build.id, fileName, !mod.enabled).then(refreshMods);
                          }}
                        />
                        <span className="build-pack-main">
                          <span className="build-pack-name">{mod.name}</span>
                          <span className="build-pack-meta">
                            {mod.enabled ? 'ENABLED · .HMOD' : 'DISABLED · .HMOD'}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="build-icon-btn build-icon-btn--danger"
                          aria-label={`Remove ${mod.name}`}
                          disabled={busy || !canEditEntries}
                          onClick={() => {
                            onNativeModRemove(build.id, fileName).then(refreshMods);
                          }}
                        >
                          ×
                        </button>
                      </li>
                    );
                  })
                : mods.map((mod) => (
                    <li key={mod.id} className="build-chip">
                      <span>{mod.name}</span>
                      <button
                        type="button"
                        className="build-chip__remove"
                        aria-label={`Remove ${mod.name}`}
                        onClick={() => setMods((prev) => prev.filter((item) => item.id !== mod.id))}
                      >
                        ×
                      </button>
                    </li>
                  ))}
            </ul>
          )}
        </div>

        <div className="build-block build-block--packs">
          <div className="build-block-head">
            <span className="build-label">RESOURCE PACKS</span>
            <span className="build-count">{packsCount} ACTIVE</span>
            {nativeInstances ? (
              <div className="build-add-group">
                <button
                  type="button"
                  className="build-add"
                  disabled={busy || !canEditEntries}
                  title="Pick a Minecraft resource pack (.zip with pack.mcmeta) from device storage"
                  onClick={() => {
                    if (!canEditEntries) return;
                    onNativePackAdd(build.id).then(refreshPacks);
                  }}
                >
                  + ADD PACK
                </button>
                <button
                  type="button"
                  className="build-add build-add--ghost"
                  disabled={busy || !canEditEntries}
                  title="Search Modrinth and Horizon registry for resource packs"
                  onClick={() => setPicker('packs')}
                >
                  BROWSE
                </button>
              </div>
            ) : (
              <button type="button" className="build-add" onClick={() => setPicker('packs')}>
                + ADD PACK
              </button>
            )}
          </div>
          {nativeInstances && !canEditEntries && (
            <p className="build-note">LOADING BUILD ENTRIES…</p>
          )}
          {packs.filter((pack) => !pack.locked).length === 0 && (
            <p className="build-note build-note--empty">
              NO CUSTOM PACKS YET // {nativeInstances ? 'ADD A .ZIP OR BROWSE MODRINTH' : 'TAP + ADD PACK'}
            </p>
          )}
          <ul className="build-pack-list" role="list" aria-label="Resource pack priority, highest first">
            {packs.map((pack, index) => (
              <PackRow
                key={pack.id}
                pack={pack}
                busy={busy || (nativeInstances && !canEditEntries)}
                canUp={!pack.locked && index > 0}
                canDown={!pack.locked && index + 1 < packs.length && !packs[index + 1].locked}
                onToggle={(id) => {
                  if (!nativeInstances) {
                    setPacks((prev) =>
                      prev.map((item) => (item.id === id ? { ...item, enabled: !item.enabled } : item)),
                    );
                    return;
                  }
                  const pack = packs.find((item) => item.id === id);
                  if (!pack?.id || pack.locked) return;
                  onNativePackToggle(build.id, pack.fileName || pack.id, !pack.enabled).then(refreshPacks);
                }}
                onMove={(id, direction) => {
                  if (!nativeInstances) {
                    setPacks((prev) => {
                      const index = prev.findIndex((item) => item.id === id);
                      const target = index + direction;
                      if (index < 0 || target < 0 || target >= prev.length) return prev;
                      if (prev[index].locked || prev[target].locked) return prev;
                      const next = [...prev];
                      [next[index], next[target]] = [next[target], next[index]];
                      return next;
                    });
                    return;
                  }
                  const pack = packs.find((item) => item.id === id);
                  if (!pack || pack.locked) return;
                  onNativePackMove(build.id, pack.fileName || pack.id, direction < 0 ? 'up' : 'down').then(
                    refreshPacks,
                  );
                }}
                onRemove={(id) => {
                  if (!nativeInstances) {
                    setPacks((prev) => prev.filter((pack) => pack.id !== id));
                    return;
                  }
                  const pack = packs.find((item) => item.id === id);
                  if (!pack || pack.locked) return;
                  onNativePackRemove(build.id, pack.fileName || pack.id).then(refreshPacks);
                }}
              />
            ))}
          </ul>
        </div>
        </div>
      </div>

      <div className="build-footer">
        <p className="build-footer__hint">
          TAP BUILD TO MARK READY // THEN LAUNCH FROM PLAY
        </p>
        <div className="build-actions">
          <button
            type="button"
            className="build-text"
            onClick={() => {
              if (!validation.ok) return;
              onSave(makeNext());
              if (!nativeInstances) setSavedNote('SAVED');
            }}
            disabled={!validation.ok || building || busy}
          >
            SAVE CHANGES
          </button>
          <button
            type="button"
            className="build-primary"
            data-jelly="1"
            data-press-scale="0.97"
            disabled={!validation.ok || building || busy}
            onClick={() => {
              if (!validation.ok) return;
              onBuild({ ...makeNext(), status: 'NEEDS BUILD' });
            }}
          >
            {building ? `BUILDING ${job.progress}%` : 'BUILD'}
          </button>
          {!isDefault && (
            <button
              type="button"
              className={`build-text build-text--danger${deleteArmed ? ' is-armed' : ''}`}
              disabled={busy}
              onClick={() => {
                if (!deleteArmed) {
                  setDeleteArmed(true);
                  window.clearTimeout(deleteTimer.current);
                  deleteTimer.current = window.setTimeout(() => setDeleteArmed(false), 3000);
                  return;
                }
                window.clearTimeout(deleteTimer.current);
                onDelete(build.id);
              }}
            >
              {deleteArmed ? 'CONFIRM DELETE' : 'DELETE BUILD'}
            </button>
          )}
        </div>

        {building && (
          <div className="build-progress" role="status" aria-live="polite">
            <span className="build-progress__label">BUILDING // {job.progress}%</span>
            <span className="build-progress__track" aria-hidden="true">
              <span
                className="build-progress__fill"
                style={{ transform: `scaleX(${(job.progress / 100).toFixed(3)})` }}
              />
            </span>
          </div>
        )}
        {!building && job && job.status === 'ERROR' && (
          <p className="build-note is-error" role="status">
            BUILD ERROR
          </p>
        )}
        {!nativeInstances && savedNote && !job && (
          <p className="build-note" role="status">
            {savedNote}
          </p>
        )}
      </div>
    </section>
  );
}

export default function InstancesScreen({
  builds,
  activeId,
  view,
  onOpenList,
  onOpenBuild,
  onSelectBuild,
  onSaveBuild,
  onDeleteBuild,
  onBuild,
  buildJob,
  reduceMotion,
  nativeInstances,
  busy,
  note,
  onNativeModAdd,
  onNativeModInstall,
  onNativeModRemove,
  onNativeModToggle,
  onNativePackAdd,
  onNativePackInstall,
  onNativePackRemove,
  onNativePackToggle,
  onNativePackMove,
}) {
  const build = view && view !== 'new' ? builds.find((item) => item.id === view) || null : null;
  if (view && (view === 'new' || build)) {
    return (
      <BuildEditor
        key={view}
        build={build}
        builds={builds}
        buildJob={buildJob}
        onBack={onOpenList}
        onSave={onSaveBuild}
        onDelete={onDeleteBuild}
        onBuild={onBuild}
        nativeInstances={nativeInstances}
        busy={busy}
        note={note}
        onNativeModAdd={onNativeModAdd}
        onNativeModInstall={onNativeModInstall}
        onNativeModRemove={onNativeModRemove}
        onNativeModToggle={onNativeModToggle}
        onNativePackAdd={onNativePackAdd}
        onNativePackInstall={onNativePackInstall}
        onNativePackRemove={onNativePackRemove}
        onNativePackToggle={onNativePackToggle}
        onNativePackMove={onNativePackMove}
      />
    );
  }
  return (
    <BuildList
      builds={builds}
      activeId={activeId}
      onOpenBuild={onOpenBuild}
      onSelectBuild={onSelectBuild}
      onBuild={onBuild}
      onDeleteBuild={onDeleteBuild}
      buildJob={buildJob}
      reduceMotion={reduceMotion}
      busy={busy}
      note={note}
    />
  );
}
