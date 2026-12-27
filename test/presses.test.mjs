import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, until } from "./harness.mjs";
import { plugin, service, helper, fakeKey, fakeDial, appear, connected, beltRuns, expireAttempt } from "./plugin-setup.mjs";

test("showing a key never scans", async () => {
	const key = fakeKey("k");
	await appear(plugin.StartStopAction, key);
	await sleep(500);
	assert.equal((await helper.run()).scanCalls, 0);
	assert.equal(key.title, "Offline");
});

test("the first press starts a stopped belt, and its key up isn't a tap", async () => {
	const key = fakeKey("k");
	const { instance, ev } = await appear(plugin.StartStopAction, key);
	const down = instance.onKeyDown(ev);
	assert.equal(key.title, "Connecting...");
	await instance.onKeyUp(ev);
	await down;
	await beltRuns();
	await sleep(700);
	assert.deepEqual((await helper.run()).commands, ["start"]);
	assert.equal(key.title, "Pause");
});

test("the first press only shows a belt that already runs (key, dial and touch)", async () => {
	await helper.run("treadmill.code = 3; treadmill.speed = 5");
	const { instance, ev } = await appear(plugin.StartStopAction, fakeKey("k"));
	const down = instance.onKeyDown(ev);
	await connected();
	await instance.onKeyUp(ev);
	await down;
	service.release();

	const dial = await appear(plugin.SpeedDialAction, fakeDial("d"));
	const dialDown = dial.instance.onDialDown(dial.ev);
	await connected();
	await dial.instance.onDialUp(dial.ev);
	await dialDown;
	service.release();

	await dial.instance.onTouchTap(dial.ev);
	await sleep(700);
	assert.deepEqual((await helper.run()).commands, []);
});

test("pressing again while connecting cancels, and nothing starts afterwards", async () => {
	await helper.run("noble.present = false");
	const key = fakeKey("k");
	const { instance, ev } = await appear(plugin.StartStopAction, key);
	const down = instance.onKeyDown(ev);
	await until(async () => (await helper.run()).scanning, "scanning");
	await instance.onKeyDown(ev);
	await down;
	assert.equal(key.title, "Offline");
	assert.equal(key.alerts, 0);
	await helper.run("noble.present = true; noble.advertise()");
	await sleep(700);
	const fake = await helper.run();
	assert.equal(fake.scanning, false);
	assert.equal(fake.linkUp, false);
	assert.deepEqual(fake.commands, []);
});

test("a timeout alerts and stops scanning", async () => {
	await helper.run("noble.present = false");
	const key = fakeKey("k");
	const { instance, ev } = await appear(plugin.StartStopAction, key);
	const down = instance.onKeyDown(ev);
	await until(async () => (await helper.run()).scanning, "scanning");
	expireAttempt();
	await down;
	assert.equal(key.alerts, 1);
	assert.equal(key.title, "Offline");
	await until(async () => !(await helper.run()).scanning, "not scanning");
});

test("speed and status keys only connect; a second status press releases", async () => {
	const up = await appear(plugin.SpeedUpAction, fakeKey("up"));
	await up.instance.onKeyDown(up.ev);
	assert.ok(service.isConnected);
	const display = await appear(plugin.StatusDisplayAction, fakeKey("s"));
	await display.instance.onKeyDown(display.ev);
	assert.equal(service.isConnected, false);
	await until(async () => !(await helper.run()).linkUp, "released");
	assert.deepEqual((await helper.run()).commands, []);
});

test("the status key doesn't release a running or paused session", async () => {
	const display = await appear(plugin.StatusDisplayAction, fakeKey("s"));
	await display.instance.onKeyDown(display.ev);
	await service.start();
	await display.instance.onKeyDown(display.ev); // start sent, belt not moving yet
	await beltRuns();
	await display.instance.onKeyDown(display.ev);
	await service.pause();
	await until(() => service.isBeltStopped, "paused");
	await display.instance.onKeyDown(display.ev);
	assert.ok(service.isConnected);
	assert.ok(service.isPaused);
});

test("while the belt slows down, connecting doesn't restart it and the status key doesn't release", async () => {
	await helper.run("treadmill.code = 4; treadmill.speed = 5");
	const { instance, ev } = await appear(plugin.StartStopAction, fakeKey("k"));
	await instance.onKeyDown(ev);
	const display = await appear(plugin.StatusDisplayAction, fakeKey("s"));
	await display.instance.onKeyDown(display.ev);
	assert.ok(service.isConnected);
	assert.deepEqual((await helper.run()).commands, []);
	await helper.run("treadmill.code = 0; treadmill.speed = 0");
	await until(() => service.isBeltStopped, "stopped");
	await display.instance.onKeyDown(display.ev);
	assert.equal(service.isConnected, false);
});
