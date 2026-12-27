import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GAME_STATES,
  HOST_STAGES,
  hostStageLabel,
  isActiveGameState,
  isTerminalGameState,
  normalizeGameState,
  normalizeHostStage,
} from './lifecycle.js';

test('canonical HOST-IPC stages are accepted in any case or separator style', () => {
  for (const stage of HOST_STAGES) {
    assert.equal(normalizeHostStage(stage), stage);
  }
  assert.equal(normalizeHostStage('loading assets'), 'LOADING_ASSETS');
  assert.equal(normalizeHostStage('Engine-Starting'), 'ENGINE_STARTING');
});

test('legacy prototype stage names map to canonical stages', () => {
  assert.equal(normalizeHostStage('COMPILING SHADERS'), 'ENGINE_STARTING');
  assert.equal(normalizeHostStage('LINKING NATIVES'), 'FIRST_FRAME');
  assert.equal(normalizeHostStage('CORE READY'), 'RUNNING');
});

test('unknown stages are ignored instead of freezing the UI', () => {
  assert.equal(normalizeHostStage('DOWNLOADING JAVA'), null);
  assert.equal(normalizeHostStage(undefined), null);
  assert.equal(normalizeHostStage(42), null);
});

test('stage labels are human readable', () => {
  assert.equal(hostStageLabel('REQUEST_ACCEPTED'), 'REQUEST ACCEPTED');
  assert.equal(hostStageLabel('LOADING_ASSETS'), 'LOADING ASSETS');
  assert.equal(hostStageLabel('RUNNING'), 'CORE READY');
  assert.equal(hostStageLabel('nonsense'), 'STANDBY');
});

test('v2 game states normalize, old values stay compatible', () => {
  for (const state of GAME_STATES) {
    assert.equal(normalizeGameState(state.toUpperCase()), state);
  }
  assert.equal(normalizeGameState('running'), 'running');
  assert.equal(normalizeGameState('crashed'), 'crashed');
  assert.equal(normalizeGameState('stopping'), 'stopping');
  assert.equal(normalizeGameState('nope'), null);
});

test('STOPPING stays busy and only terminal states end the launch', () => {
  assert.equal(isActiveGameState('stopping'), true);
  assert.equal(isActiveGameState('running'), true);
  assert.equal(isTerminalGameState('stopping'), false);
  assert.equal(isTerminalGameState('stopped'), true);
  assert.equal(isTerminalGameState('crashed'), true);
  assert.equal(isTerminalGameState('done'), true);
});
