"use strict";

// Doimus plugin for Cudy routers — local LuCI polling, no cloud and no account
// beyond the router's own administrator login.

const { CudyClient } = require("./cudy");

const MAX_POLL_MS = 60000;
let active = null;
let disposeCommand = null;
let disposeAction = null;
let log = null;

function defaultTransport(config) {
  return new CudyClient({
    host: config.host,
    username: config.username,
    password: config.password,
  });
}

let transport = defaultTransport;

function __setTransport(factory) {
  transport = factory || defaultTransport;
}

function deviceIdFor(config, client) {
  const slug = `${client.model || config.host}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `cudy-${slug}`;
}

function descriptor() {
  return {
    ui: {
      sections: [
        {
          title: "Router",
          rows: [
            { type: "value", key: "router_model", label: "Model" },
            { type: "value", key: "router_firmware", label: "Firmware" },
            { type: "value", key: "uptime", label: "Uptime" },
            { type: "value", key: "wan_ip", label: "WAN address" },
            { type: "value", key: "clients", label: "Connected clients" },
          ],
        },
        {
          title: "System",
          rows: [{ type: "button", key: "reboot", label: "Reboot router" }],
        },
      ],
    },
  };
}

async function refresh(state) {
  if (state.inflight || state.stopped) return;
  state.inflight = true;
  try {
    const data = await state.client.getState();
    const patch = {};
    for (const key of ["router_model", "router_firmware", "uptime", "wan_ip", "clients", "online"]) {
      if (data[key] !== undefined && data[key] !== null) patch[key] = data[key];
    }
    state.api.updateDeviceState(state.deviceId, patch);
    state.backoff = state.baseMs;
  } catch (err) {
    log("warn", `Router poll failed: ${err.message}`);
    state.api.updateDeviceState(state.deviceId, { online: false });
    state.backoff = Math.min(state.backoff * 2, MAX_POLL_MS);
  } finally {
    state.inflight = false;
    schedule(state);
  }
}

function schedule(state) {
  if (state.stopped) return;
  state.timer = setTimeout(() => refresh(state), state.backoff);
  state.timer.unref();
}

function __pollOnce() {
  return active ? refresh(active) : Promise.resolve();
}

function wireActions(api) {
  return api.onAction(async (action) => {
    if (action !== "testConfig") throw new Error(`unknown action: ${action}`);
    const config = api.getConfig() || {};
    if (!config.host || !config.username || !config.password) {
      return { ok: false, message: "Enter the router address, username and password first." };
    }
    try {
      const client = transport(config);
      await client.login();
      const state = await client.getState();
      return {
        ok: true,
        message: `Connected to ${state.router_model || client.model || config.host} — ${state.clients ?? "?"} clients online.`,
      };
    } catch (err) {
      return { ok: false, message: `Could not reach the router: ${err.message}` };
    }
  });
}

function start(config, api) {
  log = (level, msg) => api.log(level, `[Cudy] ${msg}`);
  disposeAction = wireActions(api);
  active = {
    api, client: null, deviceId: null, timer: null,
    baseMs: Math.max(2, Number(config.pollInterval) || 60) * 1000,
    backoff: 0, inflight: false, stopped: true,
  };
  active.backoff = active.baseMs;

  if (!config.host || !config.username || !config.password) {
    log("error", "Missing router address or administrator credentials");
    return;
  }

  const client = transport(config);
  const deviceId = deviceIdFor(config, client);
  api.registerDevice({
    id: deviceId,
    name: config.name || "Cudy router",
    type: "bridge",
    capabilities: ["online", "reboot"],
    state: { online: false },
    metadata: descriptor(),
  });

  disposeCommand = api.onCommand(async (id, key, value) => {
    if (id !== deviceId || key !== "reboot" || !value) return;
    try {
      await client.reboot();
      log("info", "Router reboot requested");
    } catch (err) {
      log("error", `Reboot failed: ${err.message}`);
    }
  });

  active.client = client;
  active.deviceId = deviceId;
  active.stopped = false;
  schedule(active);
}

function setConfig(config) {
  const api = active && active.api;
  if (!api) return;
  stop();
  start(config, api);
}

function stop() {
  if (active) {
    active.stopped = true;
    if (active.timer) clearTimeout(active.timer);
    active = null;
  }
  if (disposeCommand) { disposeCommand(); disposeCommand = null; }
  if (disposeAction) { disposeAction(); disposeAction = null; }
  log = null;
}

module.exports = { start, setConfig, stop, __setTransport, __pollOnce, deviceIdFor, descriptor };
