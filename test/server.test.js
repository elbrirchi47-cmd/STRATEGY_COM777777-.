"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { advanceState, createInitialState, createServer } = require("../server");

test("paused engine leaves simulation state unchanged", () => {
  const state = createInitialState();
  state.running = false;
  const before = JSON.stringify(state);

  advanceState(state, Date.now() + 50000, () => 0.9);

  assert.equal(JSON.stringify(state), before);
});

test("autonomous SPIN transfer preserves total supply", () => {
  const state = createInitialState();
  state.lastSpinAt = 0;
  const values = [0.5, 0.9, 0.2, 0.9, 0.9];
  advanceState(state, 20000, () => values.shift() ?? 0.9);

  assert.equal(state.spin.history.length, 1);
  assert.equal(state.spin.accounts.reduce((sum, account) => sum + account.balance, 0), 20000);
  assert.equal(state.ticks, 1);
});

test("server control stays disabled unless API_TOKEN is configured", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "apex-nexus-test-"));
  const server = createServer({ stateFile: path.join(directory, "state.json") });
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "pause" })
  });

  assert.equal(response.status, 503);
  assert.throws(() => createServer({ stateFile: path.join(directory, "unused.json"), apiToken: "too-short" }), /at least 32/);
});

test("HTTP controls pause and resume the persistent paper engine", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "apex-nexus-test-"));
  const stateFile = path.join(directory, "state.json");
  const apiToken = "test-token-".repeat(6);
  let server = createServer({ stateFile, apiToken });
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let origin = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${origin}/api/health`).then(response => response.json());
  assert.equal(health.mode, "PAPER_SIMULATION_ONLY");
  assert.equal(health.running, true);

  const session = await fetch(`${origin}/api/session`).then(response => response.json());
  assert.equal(session.tokenConfigured, true);
  assert.equal(session.authenticated, false);

  const deniedControl = await fetch(`${origin}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "pause" })
  });
  assert.equal(deniedControl.status, 401);

  const control = await fetch(`${origin}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ action: "pause" })
  });
  assert.equal(control.status, 200);
  assert.equal((await fetch(`${origin}/api/state`).then(response => response.json())).running, false);
  assert.equal(fs.existsSync(stateFile), true);

  const spinControl = await fetch(`${origin}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ action: "spin-off" })
  });
  assert.equal(spinControl.status, 200);
  await new Promise(resolve => server.close(resolve));
  server = createServer({ stateFile, apiToken });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const restored = await fetch(`http://127.0.0.1:${server.address().port}/api/state`).then(response => response.json());
  assert.equal(restored.running, false);
  assert.equal(restored.autoSpin, false);

  const invalid = await fetch(`${origin}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ action: "place-real-order" })
  });
  assert.equal(invalid.status, 400);
});
