/** The Mac as a foot pod. A script that records its orders stands in for the Swift program. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sleep, tempDir, until } from "./harness.mjs";
import { plugin, service, helper, appear, beltRuns, fakeKey } from "./plugin-setup.mjs";

const dir = tempDir();
const orders = path.join(dir, "orders");
process.env.FITDECK_FOOT_POD = path.join(dir, "foot-pod");
fs.writeFileSync(process.env.FITDECK_FOOT_POD,
	`#!/bin/sh\necho '{"event":"watch","connected":true}'\nexec cat > ${orders}\n`, { mode: 0o755 });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sent = () => fs.existsSync(orders) ? fs.readFileSync(orders, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const last = (key) => sent().filter((o) => key in o).at(-1)?.[key];

test("off: nothing is started", async () => {
	service.setFootPod(false);
	await service.acquire("k");
	await sleep(700);
	assert.deepEqual(sent(), []);
	assert.equal(service.watchConnected, false);
});

test("on: sends the belt's speed, 0 when paused, and hides on release", async () => {
	service.setFootPod(true);
	await service.acquire("k");
	await until(() => service.watchConnected, "the watch is connected");
	await service.start();
	await beltRuns();
	await service.setSpeed(5.5);
	await until(() => last("speed") === 5.5, "5.5 km/h is sent");
	await service.pause();
	await until(() => last("speed") === 0, "0 is sent");
	service.release();
	await until(() => last("open") === false, "hidden");
	await until(() => !service.watchConnected, "the watch is gone");
	assert.ok((await helper.run()).commands.includes("stop"));
});

test("the key switches it, but not while the belt runs", async () => {
	service.setFootPod(false);
	const key = fakeKey("pod");
	const { instance, ev } = await appear(plugin.FootPodAction, key);
	await instance.onKeyDown(ev);
	assert.equal(service.footPodEnabled, true);
	await service.acquire("k");
	await service.start();
	await beltRuns();
	await instance.onKeyDown(ev);
	assert.equal(service.footPodEnabled, true);
	assert.equal(key.alerts, 1);
	instance.actions = [];
	await instance.onWillDisappear(ev);
});
