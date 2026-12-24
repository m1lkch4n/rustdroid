/* Browser-only HorizonNative v1 mock. Include manually in the prototype. */
(() => {
  "use strict";

  if (window.HorizonNative) return;

  let gameState = { state: "idle" };
  const emit = (type, payload) => {
    window.__horizonEmit(type, payload);
  };
  const success = (data) => ({ ok: true, data });
  const failure = (code, message) => ({ ok: false, error: { code, message } });
  const emitHook = (type, payload) => {
    window.dispatchEvent(new CustomEvent(`horizon:${type}`, { detail: payload }));
  };
  window.__horizonEmit = emitHook;
  window.__horizonOnBack = () => {
    window.dispatchEvent(new CustomEvent("horizon:back"));
    return typeof window.__horizonBackHandler === "function"
      ? window.__horizonBackHandler() === true
      : false;
  };

  const validateKey = (key) =>
    typeof key === "string" &&
    key.startsWith("horizon.") &&
    key.length <= 160 &&
    !/(token|secret|password|credential|auth)/i.test(key);

  window.HorizonNative = Object.freeze({
    version: "1",
    apiVersion: async () => success("1"),
    auth: Object.freeze({
      status: async () => success({ state: "signed_out" }),
      signIn: async () =>
        failure("E_AUTH", "Microsoft sign-in is available only in the Android app"),
      signOut: async () => success({ state: "signed_out" }),
    }),
    profile: Object.freeze({
      get: async () => failure("E_NO_ACCOUNT", "No signed-in Minecraft profile"),
    }),
    game: Object.freeze({
      state: async () => success(gameState),
      launch: async (options = {}) => {
        gameState = { state: "launching", instanceId: options.instanceId };
        emit("bootStage", {
          stage: "STANDBY",
          instanceId: options.instanceId,
          percent: 0,
        });
        emit("gameState", gameState);
        queueMicrotask(() => {
          gameState = { state: "running", instanceId: options.instanceId };
          emit("progress", { percent: 100, instanceId: options.instanceId });
          emit("gameState", gameState);
          emit("telemetry", { source: "demo", backend: options.options?.backend ?? "VULKAN" });
        });
        return success({ accepted: true });
      },
      abort: async () => {
        gameState = { state: "idle" };
        emit("gameState", gameState);
        return success({ accepted: true });
      },
    }),
    storage: Object.freeze({
      get: async (key) => {
        if (!validateKey(key)) return failure("E_STORAGE", "Invalid storage key");
        try {
          const value = localStorage.getItem(key);
          return success({ value: value === null ? null : JSON.parse(value) });
        } catch (_) {
          return failure("E_STORAGE", "Could not read setting");
        }
      },
      set: async (key, value) => {
        if (!validateKey(key)) return failure("E_STORAGE", "Invalid storage key");
        try {
          const serialized = JSON.stringify(value);
          if (new Blob([serialized]).size > 256 * 1024) {
            return failure("E_STORAGE", "Storage value is too large");
          }
          localStorage.setItem(key, serialized);
          return success({ ok: true });
        } catch (_) {
          return failure("E_STORAGE", "Could not save setting");
        }
      },
    }),
  });
})();
