// SERVERS = compact MINETHREADS entry + unified WORLDS history.
// Minecraft owns its own connection flow; this screen only opens MINETHREADS
// and lists real data: singleplayer worlds from native worlds.list and servers
// the player actually launched (localStorage history).
// States: :focus-visible, :hover (fine pointers), :active, :disabled are
// defined in servers.css.
import { useEffect, useMemo, useState } from 'react';
import { isNativeBridge, listWorlds, openTrends } from '../lib/native.js';
import {
  WORLD_HISTORY_STORAGE_KEY,
  mergeWorldHistory,
  parseSingleplayerWorlds,
  parseWorldHistory,
  recordServerHistory,
} from './model.js';
import './servers.css';

function readServerHistory() {
  try {
    return parseWorldHistory(window.localStorage.getItem(WORLD_HISTORY_STORAGE_KEY));
  } catch {
    return [];
  }
}

function writeServerHistory(entries) {
  try {
    window.localStorage.setItem(WORLD_HISTORY_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* private mode / quota: the list still updates in memory */
  }
}

function whenLabel(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `${day} · ${time}`;
}

function worldMeta(entry) {
  if (entry.kind === 'server') return entry.address;
  const instance = entry.instanceId ? `INSTANCE // ${entry.instanceId}` : 'SAVE // GLOBAL';
  return instance;
}

export default function ServersScreen({ onJoin, onPlayWorld }) {
  const [note, setNote] = useState('');
  const [history, setHistory] = useState(readServerHistory);
  const [worlds, setWorlds] = useState({ status: 'loading', items: [] });

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => listWorlds())
      .then((result) => {
        if (cancelled) return;
        if (result?.ok) {
          setWorlds({
            status: 'ready',
            items: parseSingleplayerWorlds(result.data?.worlds ?? result.data),
          });
        } else {
          setWorlds({ status: 'error', items: [] });
        }
      })
      .catch(() => {
        if (!cancelled) setWorlds({ status: 'error', items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const entries = useMemo(
    () => mergeWorldHistory(worlds.items, history),
    [worlds.items, history],
  );
  const hasWorlds = entries.some((entry) => entry.kind === 'world');

  const launchTrends = () => {
    setNote('');
    if (isNativeBridge()) {
      openTrends()
        .then((result) => {
          if (!result?.ok) setNote('MINETHREADS UNAVAILABLE');
        })
        .catch(() => setNote('MINETHREADS UNAVAILABLE'));
      return;
    }
    window.open('/trends.html', '_blank', 'noopener');
  };

  const joinServer = (entry) => {
    if (entry.kind !== 'server' || !entry.address) return;
    const next = recordServerHistory(history, {
      kind: 'server',
      name: entry.name,
      address: entry.address,
    });
    setHistory(next);
    writeServerHistory(next);
    if (typeof onJoin === 'function') onJoin({ ...entry });
  };

  const playWorld = (entry) => {
    if (entry.kind !== 'world') return;
    if (typeof onPlayWorld === 'function') onPlayWorld({ ...entry });
  };

  return (
    <section className="screen screen--servers" aria-labelledby="servers-title">
      <div className="srv-panel">
        <div className="srv-head">
          <p className="srv-kicker">SERVER DISCOVERY</p>
          <h1 id="servers-title" className="srv-title">
            SERVERS
          </h1>
          <button
            type="button"
            className="srv-mt"
            onClick={launchTrends}
            aria-label="Open MINETHREADS"
            title="MINETHREADS"
          >
            <span className="srv-mt__copy">
              <span className="srv-mt__label">MINETHREADS</span>
              <span className="srv-mt__sub">SHORT VIDEOS FROM MINECRAFT</span>
            </span>
            <span className="srv-mt__arrow" aria-hidden="true">
              →
            </span>
          </button>
          {note && (
            <p className="srv-note is-error" role="alert">
              {note}
            </p>
          )}
        </div>

        <section className="srv-worlds-section" aria-labelledby="worlds-title">
          <div className="srv-worlds-head">
            <h2 id="worlds-title" className="srv-worlds-title">
              WORLDS
            </h2>
            <span className={`srv-worlds-state${worlds.status === 'error' ? ' is-error' : ''}`} aria-live="polite">
              {worlds.status === 'error'
                ? 'WORLDS UNAVAILABLE'
                : worlds.status === 'loading'
                  ? 'LOADING…'
                  : String(entries.length).padStart(2, '0')}
            </span>
          </div>

          <ul className="srv-worlds" aria-label="Worlds and servers you played">
            {entries.length === 0 ? (
              <li className="srv-empty" role="status">
                <span className="srv-empty__title">
                  {worlds.status === 'loading' ? 'LOADING WORLDS…' : 'NO WORLDS YET'}
                </span>
                {worlds.status !== 'loading' && (
                  <span className="srv-empty__hint">
                    SINGLEPLAYER SAVES AND JOINED SERVERS WILL APPEAR HERE
                  </span>
                )}
              </li>
            ) : (
              entries.map((entry) => {
                const when = whenLabel(entry.kind === 'server' ? entry.ts : entry.lastPlayed);
                const meta = worldMeta(entry);
                const isServer = entry.kind === 'server';
                const actionLabel = isServer ? 'JOIN' : 'PLAY';
                const aria = isServer
                  ? `Join ${entry.name}`
                  : `Play ${entry.name} in instance ${entry.instanceId || 'global'}`;
                return (
                  <li key={entry.key} className={`srv-world${isServer ? ' srv-world--server' : ''}`}>
                    <div className="srv-world__main">
                      <div className="srv-world__line">
                        <span className="srv-world__name" title={entry.name}>
                          {entry.name}
                        </span>
                        <span className={`srv-badge srv-badge--${entry.kind}`}>
                          {isServer ? 'SERVER' : 'WORLD'}
                        </span>
                      </div>
                      <div className="srv-world__meta">
                        <span className="srv-world__meta-text" title={meta}>
                          {meta}
                        </span>
                        {when && <span className="srv-world__when">{when}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="srv-world__action"
                      onClick={() => (isServer ? joinServer(entry) : playWorld(entry))}
                      aria-label={aria}
                      title={
                        isServer
                          ? `Launch Minecraft and join ${entry.address}`
                          : `Launches instance ${entry.instanceId || 'global'} — pick this world in Minecraft`
                      }
                    >
                      {actionLabel}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {hasWorlds && (
            <p className="srv-worlds-note">
              PLAY OPENS THE INSTANCE · PICK WORLD IN-GAME
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
