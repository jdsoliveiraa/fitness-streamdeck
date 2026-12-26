import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, until } from "./harness.mjs";
import { plugin, service, workouts, helper, beltRuns, connected, expireAttempt } from "./plugin-setup.mjs";

test("a drop while running reconnects and keeps the totals", async () => {
	await service.acquire("k");
	await service.start();
	await beltRuns();
	await helper.run("treadmill.seconds = 100");
	await until(() => service.lastStatus.elapsedSeconds === 100, "100 s");
	await service.pause();
	await until(() => service.isBeltStopped, "paused");
	await service.resume();
	await beltRuns();
	await helper.run("treadmill.seconds = 20");
	await until(() => service.lastStatus.elapsedSeconds === 120, "120 s");
	await helper.run("treadmill.dropLink(); treadmill.seconds = 25");
	await until(() => !service.isConnected, "dropped");
	await connected();
	assert.equal(service.lastStatus.elapsedSeconds, 125);
});

test("a drop while paused reconnects and stays paused", async () => {
	await service.acquire("k");
	await service.start();
	await beltRuns();
	await helper.run("treadmill.seconds = 100; treadmill.speed = 5");
	await until(() => service.lastStatus.elapsedSeconds === 100, "100 s");
	await service.pause();
	await until(() => service.isBeltStopped, "paused");
	await helper.run("treadmill.dropLink()");
	await until(() => !service.isConnected, "dropped");
	await connected();
	assert.ok(service.isPaused);
	assert.equal(service.lastStatus.elapsedSeconds, 100);
	await service.resume();
	await until(async () => (await helper.run()).commands.includes("speed 5"), "the speed is restored");
});

test("a drop while running that can't be recovered ends the workout", async () => {
	await service.acquire("k");
	await workouts.startWorkout({ ...plugin.DEFAULT_PLANS[0] });
	await helper.run("noble.present = false; treadmill.dropLink()");
	await until(() => service.attempt?.recovering, "recovering");
	assert.ok(workouts.isActive);
	assert.ok(service.attempt.deadline - Date.now() > 55_000);
	expireAttempt();
	assert.equal(workouts.isActive, false);
	assert.equal(service.connectionState, "disconnected");
	await until(async () => !(await helper.run()).scanning, "not scanning");
});

test("a drop while idle stays disconnected", async () => {
	await service.acquire("k");
	await helper.run("treadmill.dropLink()");
	await until(() => !service.isConnected, "dropped");
	await sleep(1000);
	assert.equal((await helper.run()).scanCalls, 1);
});
