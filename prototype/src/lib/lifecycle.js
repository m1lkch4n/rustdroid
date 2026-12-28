// Shared lifecycle vocabulary for the UI and the scene.
// HOST-IPC stage names come from docs/engine/HOST-IPC.md (schema 1); game states
// come from the Android state machine. Both accept legacy prototype values so an
// older bridge keeps working instead of freezing the UI.

export const HOST_STAGES = Object.freeze([
  'STANDBY',
  'REQUEST_ACCEPTED',
  'LOADING_ASSETS',
  'ENGINE_STARTING',
  'FIRST_FRAME',
  'RUNNING',
  'DONE',
  'ERROR',
]);

export const GAME_STATES = Object.freeze([
  'idle',
  'downloading',
  'preparing',
  'launching',
  'running',
  'stopping',
  'stopped',
  'crashed',
  'error',
  'done',
]);

export const TERMINAL_GAME_STATES = Object.freeze(['idle', 'done', 'stopped', 'crashed', 'error']);

const STAGE_LABELS = {
  STANDBY: 'STANDBY',
  REQUEST_ACCEPTED: 'REQUEST ACCEPTED',
  LOADING_ASSETS: 'LOADING ASSETS',
  ENGINE_STARTING: 'ENGINE STARTING',
  FIRST_FRAME: 'FIRST FRAME',
  RUNNING: 'CORE READY',
  DONE: 'CORE READY',
  ERROR: 'ERROR',
};

// Legacy prototype stage names (pre-v13 mock and docs).
const LEGACY_STAGES = {
  'COMPILING SHADERS': 'ENGINE_STARTING',
  'LINKING NATIVES': 'FIRST_FRAME',
  'CORE READY': 'RUNNING',
};

/** Canonical stage id or null for unknown values. Never throws. */
export function normalizeHostStage(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (HOST_STAGES.includes(raw)) return raw;
  const legacy = LEGACY_STAGES[value.trim().toUpperCase()];
  return legacy || null;
}

export function hostStageLabel(stage) {
  const normalized = normalizeHostStage(stage);
  return normalized ? STAGE_LABELS[normalized] : 'STANDBY';
}

/** Canonical game state or null for unknown values. Never throws. */
export function normalizeGameState(value) {
  if (typeof value !== 'string') return null;
  const next = value.trim().toLowerCase();
  return GAME_STATES.includes(next) ? next : null;
}

export function isTerminalGameState(value) {
  const state = normalizeGameState(value);
  return state ? TERMINAL_GAME_STATES.includes(state) : false;
}

/** The launch is still alive (including STOPPING, which must stay busy). */
export function isActiveGameState(value) {
  const state = normalizeGameState(value);
  return Boolean(
    state && ['downloading', 'preparing', 'launching', 'running', 'stopping'].includes(state),
  );
}

export function hasCrashed(state) {
  return normalizeGameState(state) === 'crashed';
}
