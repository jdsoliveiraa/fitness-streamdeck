/** The Mac as a foot pod. A script that records its orders stands in for the Swift program. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sleep, tempDir, until } from "./harness.mjs";
import { cadenceAt } from "../com.jdsoliveiraa.fitdeck.sdPlugin/ble-helper/foot-pod.mjs";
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

test("cadence follows the profile's points", () => {
	const points = [[5, 110], [6, 120], [10, 180]];
	assert.deepEqual([4, 5, 5.5, 8, 10, 12].map((s) => cadenceAt(points, s)), [100, 110, 115, 150, 180, 180]);
	assert.equal(cadenceAt(points, 0), 0);
	assert.equal(cadenceAt([], 5), 0);
	assert.equal(cadenceAt([[5, 110]], 8), 110);
});

test("a saved profile is selected and sent with the speed", async () => {
	const { instance, ev } = await appear(plugin.FootPodAction, fakeKey("pod"));
	const ui = async (payload) => { await instance.onSendToPlugin({ ...ev, payload }); return globalThis.lastUiMessage; };
	const saved = await ui({ action: "saveCadence", id: "new", name: "Me", text: "6:120 5,5:115; 5:110" });
	assert.equal(saved.profiles[0].text, "5:110, 5.5:115, 6:120");
	assert.equal(saved.selected, saved.profiles[0].id);
	for (const text of ["", "fast", "5:110, 5:111", "5:300"]) {
		assert.ok((await ui({ action: "saveCadence", id: saved.selected, name: "Me", text })).error, text);
	}
	service.setFootPod(true);
	await service.acquire("k");
	await service.start();
	await beltRuns();
	await service.setSpeed(5.5);
	await until(() => last("speed") === 5.5 && last("cadence") === 115, "the cadence is sent");
	await ui({ action: "selectCadence", id: "" });
	await until(() => last("cadence") === 0, "off sends 0");
	assert.deepEqual((await ui({ action: "deleteCadence", id: saved.selected })).profiles, []);
	instance.actions = [];
	await instance.onWillDisappear(ev);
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
