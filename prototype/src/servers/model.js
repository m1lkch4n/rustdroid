// SERVERS model: discovery/search entries from the bridge, saved servers in
// `horizon.servers`, LAN worlds and the swipe/ranking helpers.
// Nothing here invents a relay, region or latency: unknown fields stay null.

export const SERVERS_STORAGE_KEY = 'horizon.servers';
export const SERVERS_SCHEMA = 1;
export const SERVER_SOURCES = ['DISCOVER', 'SEARCH', 'SAVED', 'LAN'];
export const SERVER_FILTERS = ['ALL', '26.3', 'ONLINE'];
export const SERVER_GENRES = Object.freeze(['ALL', 'SMP', 'SURVIVAL', 'PVP', 'ANARCHY', 'PRIVATE', 'MINIGAMES', 'RPG', 'SKYBLOCK', 'MODDED', 'CREATIVE', 'HARDCORE', 'ROLEPLAY', 'TECH', 'OTHER']);
export const DEFAULT_PORT = 25565;
export const SWIPE_THRESHOLD = 72;

const clean = (value, max) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

function boundedInt(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** Missing telemetry stays null; never coerce null/undefined/'' to 0. */
function optionalInt(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  return boundedInt(value, min, max);
}

/**
 * `host`, `host:port` or `[ipv6]:port` -> canonical `host:port`.
 * Returns null for anything that is not a plausible Minecraft address.
 */
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > 255 || /[\s/\\]/.test(raw)) return null;
  let host = raw;
  let port = DEFAULT_PORT;
  const v6 = raw.match(/^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i);
  if (v6) {
    host = `[${v6[1].toLowerCase()}]`;
    if (v6[2] !== undefined) port = Number(v6[2]);
  } else {
    const parts = raw.split(':');
    if (parts.length === 2) {
      host = parts[0];
      port = Number(parts[1]);
    } else if (parts.length > 2) {
      // Bare IPv6 without brackets is ambiguous with a port.
      return null;
    }
  }
  if (!host || host.length > 253) return null;
  if (!/^[a-z0-9._-]+$/i.test(host) && !/^\[[0-9a-f:.]+\]$/i.test(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${host.toLowerCase()}:${port}`;
}

export const DIRECT_ADDRESS_MAX = 120;

/**
 * Direct-connect field validation: host / host:port / [ipv6]:port, max 120
 * chars, no whitespace, path or scheme. Returns canonical host:port or null.
 */
export function validateDirectAddress(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > DIRECT_ADDRESS_MAX) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return null;
  return normalizeAddress(raw);
}

export function addressHost(address) {
  if (typeof address !== 'string') return '';
  const index = address.lastIndexOf(':');
  return index > 0 ? address.slice(0, index) : address;
}

/** Normalize one discovery/search/LAN entry from the bridge. */
export function normalizeGenres(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const value of raw) {
    const genre = clean(value, 16).toUpperCase();
    if (SERVER_GENRES.includes(genre) && genre !== 'ALL' && !out.includes(genre)) out.push(genre);
  }
  return out.slice(0, 10);
}

export function normalizeDiscordInvite(raw) {
  const value = clean(raw, 200);
  if (!value) return '';
  if (/^[A-Za-z0-9-]{2,64}$/.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (host !== 'discord.gg' && host !== 'discord.com' && host !== 'www.discord.com') return '';
    const segs = parsed.pathname.split('/').filter(Boolean);
    const code = host === 'discord.gg' ? segs[0] : segs[0] === 'invite' ? segs[1] : '';
    return code && /^[A-Za-z0-9-]{2,64}$/.test(code) ? code : '';
  } catch {
    return '';
  }
}

export function isWhitelistEntry(server) {
  return Boolean(server) && (server.kind === 'WHITELIST' || (!server.address && Boolean(server.discordInvite || server.applyUrl)));
}

export function matchesGenre(server, genre) {
  const picked = clean(genre, 16).toUpperCase();
  if (!picked || picked === 'ALL') return true;
  return Array.isArray(server?.genres) && server.genres.includes(picked);
}

/** Normalize one discovery/search/LAN entry from the bridge. */
export function normalizeServerEntry(raw, fallbackSource = 'SEARCH') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const address = normalizeAddress(raw.address);
  const discordInvite = normalizeDiscordInvite(raw.discordInvite);
  const applyUrl = typeof raw.applyUrl === 'string' && /^https:\/\//.test(raw.applyUrl) ? raw.applyUrl.slice(0, 300) : '';
  const rawKind = clean(raw.kind, 16).toUpperCase();
  const kind = rawKind === 'WHITELIST' || rawKind === 'PUBLIC' ? rawKind : !address && (discordInvite || applyUrl) ? 'WHITELIST' : 'PUBLIC';
  if (!address && kind !== 'WHITELIST') return null;
  const name = clean(raw.name, 64) || address || (discordInvite ? `DISCORD // ${discordInvite}` : 'WHITELIST SERVER');
  const players = optionalInt(raw.players, 0, 1_000_000);
  const maxPlayers = optionalInt(raw.maxPlayers ?? raw.max, 0, 1_000_000);
  const ping = optionalInt(raw.ping, 0, 100_000);
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((tag) => clean(tag, 16)).filter(Boolean))].slice(0, 6)
    : [];
  const source = clean(raw.source, 24).toUpperCase() || fallbackSource;
  return {
    id: clean(raw.id, 64) || address || (discordInvite ? `discord:${discordInvite}` : applyUrl || name),
    name,
    address: address || '',
    kind,
    discordInvite,
    applyUrl,
    members: optionalInt(raw.members, 0, 100_000_000),
    genres: normalizeGenres(raw.genres),
    motd: clean(raw.motd, 160),
    version: clean(raw.version, 32),
    players,
    maxPlayers,
    ping,
    online: raw.online === true,
    tags,
    source,
    icon: typeof raw.icon === 'string' && /^(data:image\/|blob:)/.test(raw.icon) ? raw.icon : null,
    iconDescription: clean(raw.iconDescription, 64) || null,
    attribution: clean(raw.attribution, 120) || null,
    attributionUrl: typeof raw.attributionUrl === 'string' && /^https:\/\//.test(raw.attributionUrl)
      ? raw.attributionUrl.slice(0, 200)
      : null,
  };
}

export function normalizeServerList(raw, fallbackSource = 'SEARCH') {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeServerEntry(item, fallbackSource);
    if (!entry) continue;
    const key = entry.address || entry.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

export function playersLabel(server) {
  if (!server || server.players === null || server.maxPlayers === null) return '--/--';
  return `${server.players}/${server.maxPlayers}`;
}

export function pingLabel(server) {
  return server && Number.isFinite(server.ping) ? `${server.ping} MS` : 'PING N/A';
}

export function isVersion263(server) {
  return typeof server?.version === 'string' && /^26\.3(\.|$)/.test(server.version);
}

/** Client-side chip filter for already-returned results. */
export function matchesFilter(server, filter) {
  if (filter === '26.3') return isVersion263(server);
  if (filter === 'ONLINE') return server.online === true;
  return true;
}

/**
 * Deterministic local recommendation order: hidden servers are dropped,
 * already-saved ones go last, then online/version/players/liked tags/ping.
 */
export function rankDiscover(candidates, prefs = {}) {
  const saved = new Set(prefs.savedAddresses || []);
  const hidden = new Set(prefs.hiddenAddresses || []);
  const likedTags = new Set((prefs.likedTags || []).map((tag) => String(tag).toLowerCase()));
  const scored = candidates
    .filter((server) => server && !hidden.has(server.address))
    .map((server, index) => {
      let score = 0;
      if (server.online) score += 100;
      if (isVersion263(server)) score += 30;
      if (Number.isFinite(server.players) && Number.isFinite(server.maxPlayers) && server.maxPlayers > 0) {
        score += Math.min(20, (server.players / server.maxPlayers) * 20);
      }
      for (const tag of server.tags) {
        if (likedTags.has(tag.toLowerCase())) score += 10;
      }
      if (Number.isFinite(server.ping)) score += Math.max(0, 10 - server.ping / 20);
      if (saved.has(server.address)) score -= 1000;
      return { server, score, index };
    });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((item) => item.server);
}

/** Swipe release: positive dx = save, negative = skip, inside threshold = snap back. */
export function resolveSwipe(dx, threshold = SWIPE_THRESHOLD) {
  if (!Number.isFinite(dx)) return null;
  if (dx >= threshold) return 'SAVE';
  if (dx <= -threshold) return 'SKIP';
  return null;
}

export function createSavedId(address, takenIds = []) {
  const slug = String(address || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'server';
  const taken = new Set(takenIds);
  if (!taken.has(slug)) return slug;
  for (let index = 2; index < 100; index += 1) {
    if (!taken.has(`${slug}-${index}`)) return `${slug}-${index}`;
  }
  return `${slug}-${Date.now().toString(36)}`;
}

/**
 * Saved server: user-owned name/address plus whatever the bridge last
 * reported (never guessed). status UNKNOWN until a ping succeeds.
 */
export function normalizeSavedServer(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const address = normalizeAddress(raw.address);
  if (!address) return null;
  const status = ['ONLINE', 'OFFLINE', 'UNKNOWN'].includes(raw.status) ? raw.status : 'UNKNOWN';
  return {
    id: clean(raw.id, 64) || address,
    name: clean(raw.name, 48) || address,
    address,
    status,
    players: optionalInt(raw.players, 0, 1_000_000),
    maxPlayers: optionalInt(raw.maxPlayers, 0, 1_000_000),
    version: clean(raw.version, 32),
    motd: clean(raw.motd, 160),
    ping: optionalInt(raw.ping, 0, 100_000),
    lastChecked: boundedInt(raw.lastChecked, 0, Number.MAX_SAFE_INTEGER) ?? 0,
    addedAt: boundedInt(raw.addedAt, 0, Number.MAX_SAFE_INTEGER) ?? 0,
  };
}

export function normalizeSavedServers(raw) {
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(payload) ? payload : payload?.servers;
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const server = normalizeSavedServer(item);
    if (!server || seen.has(server.address)) continue;
    seen.add(server.address);
    out.push(server);
  }
  return out;
}

export function toServersStoragePayload(servers) {
  return { v: SERVERS_SCHEMA, servers };
}

/** ADD SERVER: name + address, unique address. */
export function createSavedServer(name, address, existing = []) {
  const normalized = normalizeAddress(address);
  if (!normalized) return { ok: false, code: 'E_INVALID_ADDRESS' };
  if (existing.some((server) => server.address === normalized)) {
    return { ok: false, code: 'E_DUPLICATE' };
  }
  const cleanName = clean(name, 48) || normalized;
  return {
    ok: true,
    server: {
      id: createSavedId(normalized, existing.map((server) => server.id)),
      name: cleanName,
      address: normalized,
      status: 'UNKNOWN',
      players: null,
      maxPlayers: null,
      version: '',
      motd: '',
      ping: null,
      lastChecked: 0,
      addedAt: Date.now(),
    },
  };
}

/**
 * Convert a discovery/search entry into a saved row. Returns null when the
 * address is invalid or already saved.
 */
export function toSavedEntry(server, existing = []) {
  if (!server) return null;
  const address = normalizeAddress(server.address);
  if (!address || existing.some((item) => item.address === address)) return null;
  return {
    id: createSavedId(address, existing.map((item) => item.id)),
    name: clean(server.name, 48) || address,
    address,
    status: server.online ? 'ONLINE' : 'UNKNOWN',
    players: optionalInt(server.players, 0, 1_000_000),
    maxPlayers: optionalInt(server.maxPlayers, 0, 1_000_000),
    version: clean(server.version, 32),
    motd: clean(server.motd, 160),
    ping: optionalInt(server.ping, 0, 100_000),
    lastChecked: 0,
    addedAt: Date.now(),
  };
}

/** Merge a bridge ping result into a saved row; unknown fields stay unknown. */
export function mergeServerStatus(saved, status) {
  const base = normalizeSavedServer(saved);
  if (!base) return null;
  const next = normalizeServerEntry(status, 'PING');
  if (!next || next.address !== base.address) {
    return { ...base, status: 'OFFLINE', lastChecked: Date.now() };
  }
  return {
    ...base,
    status: next.online ? 'ONLINE' : 'OFFLINE',
    players: next.players,
    maxPlayers: next.maxPlayers,
    version: next.version,
    motd: next.motd || base.motd,
    ping: next.ping,
    lastChecked: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// v60 unified worlds: singleplayer scan (worlds.list) + local server history.
// Storage contains only {kind:'server', name, address, ts}; no worlds are faked.
export const WORLD_HISTORY_STORAGE_KEY = 'rustdroid.worlds.servers';
export const WORLD_HISTORY_MAX = 30;
export const WORLDS_LIST_MAX = 50;
export const WORLDS_MERGED_MAX = 80;

function cleanFolderName(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) return '';
  if (/[\/\\\u0000]/.test(trimmed) || trimmed === '.' || trimmed === '..') return '';
  if (trimmed.startsWith('.') || trimmed.startsWith('_')) return '';
  if (/benchmark/i.test(trimmed)) return '';
  return trimmed.slice(0, 120);
}

function cleanInstanceId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return '';
  if (/[\/\\\u0000]/.test(trimmed) || trimmed === '.' || trimmed === '..') return '';
  return trimmed.slice(0, 64);
}

/** Normalize one singleplayer world returned by native `worlds.list`. */
export function normalizeSingleplayerWorld(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const folderName = cleanFolderName(raw.folderName);
  if (!folderName) return null;
  const instanceId = cleanInstanceId(raw.instanceId);
  const name = clean(raw.name, 80) || folderName;
  const lastPlayed = boundedInt(raw.lastPlayed, 0, Number.MAX_SAFE_INTEGER) ?? 0;
  const sizeBytes = boundedInt(raw.sizeBytes, 0, Number.MAX_SAFE_INTEGER) ?? 0;
  const rawId = typeof raw.id === 'string' && !/[\/\\]/.test(raw.id) ? clean(raw.id, 120) : '';
  const id = rawId || `sp:${instanceId || 'global'}:${folderName}`;
  return {
    kind: 'world',
    id,
    folderName,
    name,
    instanceId,
    lastPlayed,
    sizeBytes,
  };
}

export function parseSingleplayerWorlds(raw) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    value = value.worlds ?? value.entries ?? value.items;
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value.slice(0, WORLDS_LIST_MAX * 4)) {
    const world = normalizeSingleplayerWorld(item);
    if (!world) continue;
    const key = `${world.instanceId}\u0000${world.folderName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(world);
  }
  return out.slice(0, WORLDS_LIST_MAX);
}

/** Normalize one server launch history entry. */
export function normalizeServerHistoryEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.kind !== undefined && raw.kind !== 'server') return null;
  const address = normalizeAddress(raw.address);
  if (!address) return null;
  const name = clean(raw.name, 64) || address;
  const stamp = boundTs(raw.ts, 0, Number.MAX_SAFE_INTEGER);
  return {
    kind: 'server',
    id: `server:${address}`,
    name,
    address,
    ts: stamp,
  };
}

function boundTs(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/** Parse localStorage/array history: safe JSON, dedupe address, newest first, cap 30. */
export function parseWorldHistory(raw) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    value = value.servers ?? value.entries ?? value.history;
  }
  if (!Array.isArray(value)) return [];
  const map = new Map();
  for (const item of value.slice(0, WORLD_HISTORY_MAX * 4)) {
    const entry = normalizeServerHistoryEntry(item);
    if (!entry) continue;
    const prev = map.get(entry.address);
    if (!prev) {
      map.set(entry.address, entry);
    } else if (entry.ts >= prev.ts) {
      map.set(entry.address, { ...entry, ts: Math.max(entry.ts, prev.ts) });
    }
  }
  return [...map.values()]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, WORLD_HISTORY_MAX);
}

/**
 * Record a server at actual launch time: dedupe by canonical address,
 * refresh name/ts, newest first, cap 30. Invalid entries leave history intact.
 */
export function recordServerHistory(history, rawEntry, now = Date.now()) {
  const base = parseWorldHistory(history);
  const incoming = normalizeServerHistoryEntry(rawEntry);
  if (!incoming) return base;
  const nowNumber = Number(now);
  const stamp =
    Number.isFinite(nowNumber) && nowNumber > 0
      ? Math.min(Math.trunc(nowNumber), Number.MAX_SAFE_INTEGER)
      : incoming.ts || Date.now();
  const entry = { ...incoming, ts: stamp };
  const rest = base.filter((item) => item.address !== entry.address);
  return [entry, ...rest]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, WORLD_HISTORY_MAX);
}

/** Merge singleplayer worlds and server history, newest first by timestamp. */
export function mergeWorldHistory(singleplayerWorlds, serverHistory) {
  const worlds = parseSingleplayerWorlds(singleplayerWorlds);
  const servers = parseWorldHistory(serverHistory);
  const combined = [
    ...worlds.map((world) => ({
      ...world,
      key: `world:${world.instanceId || 'global'}:${world.folderName}`,
    })),
    ...servers.map((server) => ({
      ...server,
      key: `server:${server.address}`,
    })),
  ];
  return combined
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const at = a.entry.kind === 'server' ? a.entry.ts : a.entry.lastPlayed;
      const bt = b.entry.kind === 'server' ? b.entry.ts : b.entry.lastPlayed;
      return bt - at || a.index - b.index;
    })
    .slice(0, WORLDS_MERGED_MAX)
    .map(({ entry }) => entry);
}
