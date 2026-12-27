import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, until } from "./harness.mjs";
import { plugin, service, workouts, helper, beltRuns } from "./plugin-setup.mjs";

test("idle for 60 s: released, and it stays released", async () => {
	await service.acquire("k");
	service.lastUsedAt -= 58_000;
	await sleep(1200);
	assert.ok(service.isConnected);
	await until(() => !service.isConnected, "released", 3000);
	await sleep(1000);
	const fake = await helper.run();
	assert.equal(fake.linkUp, false);
	assert.equal(fake.scanCalls, 1);
});

test("a running belt is kept, and the 60 s count from when it stops", async () => {
	await service.acquire("k");
	await service.start();
	await beltRuns();
	service.lastUsedAt -= 3_600_000;
	await sleep(1500);
	assert.ok(service.isConnected);
	await helper.run("treadmill.code = 4"); // slowing down
	await until(() => service.lastStatus.statusCode === 4, "slowing down");
	service.lastUsedAt -= 3_600_000;
	await sleep(1500);
	assert.ok(service.isConnected);
	await helper.run("treadmill.code = 0; treadmill.speed = 0");
	await until(() => service.isBeltStopped, "stopped");
	await sleep(1500);
	assert.ok(service.isConnected);
});

test("paused for 10 minutes: the session and workout end, and it is released", async () => {
	await service.acquire("k");
	await workouts.startWorkout({ ...plugin.DEFAULT_PLANS[0] });
	assert.ok(workouts.isActive);
	await service.pause();
	await until(() => service.isBeltStopped, "paused");
	service.lastUsedAt -= 9 * 60_000;
	await sleep(1500);
	assert.ok(service.isPaused);
	service.lastUsedAt -= 60_000;
	await until(() => !service.isConnected, "released", 3000);
	assert.equal(workouts.isActive, false);
	assert.equal(service.isPaused, false);
	assert.equal(service.lastStatus, null);
});
