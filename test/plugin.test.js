"use strict";

const test = require("node:test");
const assert = require("node:assert");
const plugin = require("../index");
const { extractInput, plainText, readField, readCbiField, sha256 } = require("../cudy");

function makeFakeApi() {
  const registered = [];
  const updates = [];
  const logs = [];
  return {
    registered, updates, logs, config: {},
    log(level, msg) { logs.push({ level, msg }); },
    registerDevice(device) { registered.push(device); },
    updateDeviceState(deviceId, state) { updates.push({ deviceId, state }); },
    getConfig() { return this.config; },
    onCommand(handler) { this.commandHandler = handler; return () => { this.commandHandler = null; }; },
    onAction(handler) { this.actionHandler = handler; return () => { this.actionHandler = null; }; },
  };
}

function fakeClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    model: "AP1200 Outdoor V1.0",
    async login() { calls.push(["login"]); },
    async getState() {
      calls.push(["getState"]);
      return {
        router_model: "AP1200 Outdoor V1.0", router_firmware: "1.0.5", uptime: "2 days",
        wan_ip: "192.168.1.1", clients: 7, online: true,
        ...overrides,
      };
    },
    async reboot() { calls.push(["reboot"]); },
  };
}

function setup(config, client = fakeClient()) {
  const api = makeFakeApi();
  api.config = config;
  plugin.__setTransport(() => client);
  plugin.start(config, api);
  return api;
}

test.afterEach(() => plugin.stop());

test("registers one router bridge with a stable model-based id", () => {
  const api = setup({ host: "192.168.1.253", username: "admin", password: "secret" });
  assert.strictEqual(api.registered.length, 1);
  assert.strictEqual(api.registered[0].type, "bridge");
  assert.strictEqual(api.registered[0].id, "cudy-ap1200-outdoor-v1-0");
  assert.ok(api.registered[0].capabilities.includes("reboot"));
  const rows = api.registered[0].metadata.ui.sections.flatMap((s) => s.rows);
  assert.ok(rows.some((row) => row.key === "reboot" && row.type === "button"));
});

test("publishes the polled router state", async () => {
  const api = setup({ host: "192.168.1.253", username: "admin", password: "secret" });
  await plugin.__pollOnce();
  assert.strictEqual(api.updates.at(-1).state.clients, 7);
  assert.strictEqual(api.updates.at(-1).state.online, true);
});

test("reports offline and warns when the router stops answering", async () => {
  const client = fakeClient();
  client.getState = async () => { throw new Error("ECONNREFUSED"); };
  const api = setup({ host: "192.168.1.253", username: "admin", password: "secret" }, client);
  await plugin.__pollOnce();
  assert.strictEqual(api.updates.at(-1).state.online, false);
  assert.ok(api.logs.some((entry) => entry.level === "warn"));
});

test("reboot command reaches the transport", async () => {
  const client = fakeClient();
  const api = setup({ host: "192.168.1.253", username: "admin", password: "secret" }, client);
  await api.commandHandler(api.registered[0].id, "reboot", true);
  assert.deepStrictEqual(client.calls.at(-1), ["reboot"]);
});

test("testConfig logs in and reports the model", async () => {
  const api = setup({ host: "192.168.1.253", username: "admin", password: "secret" });
  const result = await api.actionHandler("testConfig");
  assert.strictEqual(result.ok, true);
  assert.match(result.message, /AP1200/);
});

test("a missing credential is explained instead of failing silently", async () => {
  const api = setup({ host: "192.168.1.253" });
  assert.strictEqual(api.registered.length, 0);
  const result = await api.actionHandler("testConfig");
  assert.strictEqual(result.ok, false);
  assert.match(result.message, /username and password/);
});

test("login fields are extracted regardless of attribute order", () => {
  const html = '<input type="hidden" value="abc" name="token"><input name="salt" value="def">';
  assert.strictEqual(extractInput(html, "token"), "abc");
  assert.strictEqual(extractInput(html, "salt"), "def");
});

test("status fields come from the router's table cells, not the label column", () => {
  const html =
    '<div id="cbi-table-2-content"><p>Uptime</p></div>' +
    '<div id="cbi-table-2-data"><p>10 Day 21:25:58</p></div>' +
    '<div id="cbi-table-5-content"><p>IP Address</p></div>' +
    '<div id="cbi-table-5-data"><p>192.168.1.253</p></div>';
  assert.strictEqual(readCbiField(html, ["Uptime"]), "10 Day 21:25:58");
  assert.strictEqual(readCbiField(html, ["IP Address"]), "192.168.1.253");
  assert.strictEqual(readField(plainText("<th>Firmware Version</th><th>2.4.29 DE</th>"), ["Firmware Version"]), "2.4.29");
  assert.strictEqual(readCbiField(html, ["Memory"]), null);
  assert.strictEqual(sha256("x"), "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881");
});
