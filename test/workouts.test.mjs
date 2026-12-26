import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, until } from "./harness.mjs";
import { plugin, service, workouts, helper, fakeKey, fakeDial, appear, replaceHelper } from "./plugin-setup.mjs";

test("workout key: connects, then starts the workout", async () => {
	const { instance, ev } = await appear(plugin.WorkoutAction, fakeKey("w"), { selectedPlanId: "brisk-walk" });
	await instance.onKeyDown(ev);
	assert.equal(workouts.progress.plan.id, "brisk-walk");
	await until(async () => (await helper.run()).commands.includes("speed 5"), "the plan's speed is set");
	assert.deepEqual((await helper.run()).commands, ["start", "speed 5"]);
	await workouts.abortWorkout();
});

test("workout dial: browsing doesn't connect, pressing a plan does, pressing again cancels", async () => {
	await helper.run("noble.present = false");
	const { instance, ev } = await appear(plugin.WorkoutDialAction, fakeDial("w"));
	await instance.onDialRotate({ ...ev, payload: { ticks: 1, settings: {} } });
	await sleep(300);
	assert.equal((await helper.run()).scanCalls, 0);
	const down = instance.onDialDown(ev);
	await until(async () => (await helper.run()).scanning, "scanning");
	await instance.onDialDown(ev);
	await down;
	await helper.run("noble.present = true; noble.advertise()");
	await sleep(700);
	assert.equal(workouts.isActive, false);
	assert.deepEqual((await helper.run()).commands, []);

	await instance.onDialDown(ev);
	assert.equal(workouts.progress.plan.id, plugin.DEFAULT_PLANS[1].id);
	await workouts.abortWorkout();
});

test("a helper that restarts during an attempt gets the order again", async () => {
	await helper.run("noble.present = false");
	const acquired = service.acquire("k");
	await until(async () => (await helper.run()).scanning, "scanning");
	await replaceHelper();
	await acquired;
	assert.ok(service.isConnected);
});
