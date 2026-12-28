import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadPlugin, tempDir } from "./harness.mjs";

const dir = tempDir();
let decide;
before(async () => {
	const { decideRelease } = await loadPlugin(dir);
	decide = (input) => decideRelease({ statusCode: 0, speed: 0, paused: false, starting: false, workoutActive: false, footPod: false, idleMs: 0, ...input });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;

test("stopped belt: released after 60 s", () => {
	for (const statusCode of [0, 1, 4, 5, 6]) {
		assert.equal(decide({ statusCode, idleMs: MIN - 1 }), "keep");
		assert.equal(decide({ statusCode, idleMs: MIN }), "release");
	}
});

test("a belt that is still slowing down is not stopped", () => {
	// Readings from a real stop: STOPPED from the first moment, IDLE only at standstill
	for (const speed of [12.9, 2.8, 0.4]) assert.equal(decide({ statusCode: 4, speed, idleMs: Infinity }), "keep");
	assert.equal(decide({ statusCode: 4, speed: 0, idleMs: MIN }), "release");
});

test("never released while starting, running or in an unknown state", () => {
	for (const statusCode of [2, 3, 7, 42]) assert.equal(decide({ statusCode, idleMs: Infinity }), "keep");
	assert.equal(decide({ starting: true, idleMs: Infinity }), "keep");
});

test("never released while pausing or resuming", () => {
	assert.equal(decide({ statusCode: 3, paused: true, idleMs: Infinity }), "keep");
	assert.equal(decide({ paused: true, starting: true, idleMs: Infinity }), "keep");
});

test("paused: kept for 10 minutes, also with a workout", () => {
	for (const workoutActive of [false, true]) {
		assert.equal(decide({ paused: true, workoutActive, idleMs: 10 * MIN - 1 }), "keep");
		assert.equal(decide({ paused: true, workoutActive, idleMs: 10 * MIN }), "release");
	}
});

test("the foot pod keeps a stopped belt for 10 minutes", () => {
	assert.equal(decide({ footPod: true, idleMs: 10 * MIN - 1 }), "keep");
	assert.equal(decide({ footPod: true, idleMs: 10 * MIN }), "release");
});

test("an active workout keeps the treadmill", () => {
	assert.equal(decide({ workoutActive: true, idleMs: Infinity }), "keep");
});
