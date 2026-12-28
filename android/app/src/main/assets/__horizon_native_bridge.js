(() => {
  "use strict";

  const DEFAULT_TIMEOUT_MS = 20_000;
  const METHOD_TIMEOUTS = Object.freeze({
    // The user is browsing the system file picker: this may take minutes.
    "wallpaper.pick": 600_000,
    "instances.mods.add": 600_000,
    "instances.packs.add": 600_000,
    "mods.catalog": 30_000,
    "instances.mods.install": 180_000,
    "instances.packs.install": 180_000,
  });
  const pending = new Map();
  let sequence = 0;

  const resolve = (id, value) => {
    const pendingCall = pending.get(id);
    if (!pendingCall) return;
    pending.delete(id);
    clearTimeout(pendingCall.timer);
    pendingCall.resolve(value);
  };

  const timeoutFor = (method) => METHOD_TIMEOUTS[method] ?? DEFAULT_TIMEOUT_MS;

  const call = (method, args = {}) => new Promise((resolvePromise, rejectPromise) => {
    const id = `${Date.now()}-${++sequence}`;
    const timeoutMs = timeoutFor(method);
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      rejectPromise({
        ok: false,
        error: {
          code: "E_TIMEOUT",
          message: `Native bridge call timed out after ${timeoutMs} ms`,
        },
      });
    }, timeoutMs);
    pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
    try {
      window.__HorizonNativeBridge.invoke(id, method, JSON.stringify(args));
    } catch (_) {
      resolve(id, {
        ok: false,
        error: { code: "E_UNSUPPORTED", message: "Native bridge is unavailable" },
      });
    }
  });

  // v1 native builds do not know `apiVersion` (unsupported, or the invoke
  // throws): fall back to `version` on any failure so the UI still starts.
  const apiVersion = () =>
    call("apiVersion")
      .then((result) => (result && result.ok ? result : call("version")))
      .catch(() => call("version"));

  window.__horizonResolve = resolve;
  window.__horizonEmit = (type, payload) => {
    window.dispatchEvent(new CustomEvent(`horizon:${type}`, { detail: payload }));
  };
  window.__horizonOnBack = () => {
    window.dispatchEvent(new CustomEvent("horizon:back"));
    return typeof window.__horizonBackHandler === "function"
      ? window.__horizonBackHandler() === true
      : false;
  };

  window.HorizonNative = Object.freeze({
    version: "2",
    apiVersion,
    capabilities: () => call("capabilities"),
    auth: Object.freeze({
      status: () => call("auth.status"),
      signIn: () => call("auth.signIn"),
      signOut: () => call("auth.signOut"),
    }),
    profile: Object.freeze({
      get: () => call("profile.get"),
    }),
    worlds: Object.freeze({
      list: () => call("worlds.list"),
    }),
    haptic: (type) => call("haptic", { type: typeof type === "string" ? type : "" }),
    mods: Object.freeze({
      catalog: (params = {}) => call("mods.catalog", {
        ...(typeof params.query === "string" ? { query: params.query } : {}),
        ...(typeof params.kind === "string" ? { kind: params.kind } : {}),
      }),
    }),
    notice: Object.freeze({
      acknowledge: () => call("notice.acknowledge"),
      reset: () => call("notice.reset"),
    }),
    game: Object.freeze({
      state: () => call("game.state"),
      snapshot: () => call("game.snapshot"),
      launch: (request = {}) => call("game.launch", request),
      abort: (requestId) => call("game.abort", requestId ? { requestId } : {}),
    }),
    storage: Object.freeze({
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value }),
      remove: (key) => call("storage.remove", { key }),
    }),
    wallpaper: Object.freeze({
      pick: () => call("wallpaper.pick"),
      get: () => call("wallpaper.get"),
      clear: () => call("wallpaper.clear"),
    }),
    servers: Object.freeze({
      search: (params = {}) => call("servers.search", params),
      discover: () => call("servers.discover"),
      ping: (address) => call("servers.ping", { address }),
      lan: (params = {}) => call("servers.lan", params),
      saved: Object.freeze({
        list: () => call("servers.saved.list"),
        replace: (servers) => call("servers.saved.replace", { servers }),
        add: (name, address) => call("servers.saved.add", { name, address }),
        remove: (entry = {}) => call("servers.saved.remove", entry),
      }),
    }),
    instances: Object.freeze({
      list: () => call("instances.list", {}),
      get: (instanceId) => call("instances.get", { instanceId }),
      create: (request = {}) => call("instances.create", request),
      update: (instanceId, patch = {}) =>
        call("instances.update", { instanceId, ...patch }),
      rename: (instanceId, name) => call("instances.rename", { instanceId, name }),
      build: (instanceId) => call("instances.build", { instanceId }),
      delete: (instanceId) => call("instances.delete", { instanceId }),
      select: (instanceId) => call("instances.select", { instanceId }),
      mods: Object.freeze({
        list: (instanceId) => call("instances.mods.list", { instanceId }),
        add: (instanceId) => call("instances.mods.add", { instanceId }),
        install: (instanceId, source, projectId, version) =>
          call("instances.mods.install", {
            instanceId,
            source,
            projectId,
            ...(typeof version === "string" && version ? { version } : {}),
          }),
        remove: (instanceId, fileName) =>
          call("instances.mods.remove", { instanceId, fileName }),
        toggle: (instanceId, fileName, enabled) =>
          call("instances.mods.toggle", {
            instanceId,
            fileName,
            ...(typeof enabled === "boolean" ? { enabled } : {}),
          }),
      }),
      packs: Object.freeze({
        list: (instanceId) => call("instances.packs.list", { instanceId }),
        add: (instanceId) => call("instances.packs.add", { instanceId }),
        install: (instanceId, source, projectId, version) =>
          call("instances.packs.install", {
            instanceId,
            source,
            projectId,
            ...(typeof version === "string" && version ? { version } : {}),
          }),
        remove: (instanceId, fileName) =>
          call("instances.packs.remove", { instanceId, fileName }),
        toggle: (instanceId, fileName, enabled) =>
          call("instances.packs.toggle", {
            instanceId,
            fileName,
            ...(typeof enabled === "boolean" ? { enabled } : {}),
          }),
        move: (instanceId, fileName, direction) =>
          call("instances.packs.move", { instanceId, fileName, direction }),
      }),
    }),
    trends: Object.freeze({
      open: () => call("trends.open"),
      haptic: (type) => call("trends.haptic", { type: typeof type === "string" ? type : "" }),
      config: () => call("trends.config"),
      fetch: (request = {}) => call("trends.fetch", request),
      join: (server = {}) => call("trends.join", server),
      openExternal: (arg) => {
        const url = typeof arg === "string" ? arg : arg && typeof arg === "object" ? arg.url : "";
        return call("trends.openExternal", { url: typeof url === "string" ? url : "" });
      },
      mediaPrefetch: (payload = {}) => call("trends.mediaPrefetch", payload),
      close: () => call("trends.close"),
    }),
  });
})();
