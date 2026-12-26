/** Shared by the test files that run the plugin against the real helper process and a fake treadmill. */
import { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadPlugin, startHelper, tempDir, until } from "./harness.mjs";

const dir = tempDir();
process.env.FITDECK_BLE_SOCKET = path.join(dir, "ble.sock");

export let plugin, service, workouts, helper;

export function fakeKey(id) {
	return {
		id, title: null, alerts: 0,
		isKey: () => true, isDial: () => false,
		async setTitle(t) { this.title = t; },
		async setImage() {}, async setState() {}, async showOk() {},
		async showAlert() { this.alerts++; },
	};
}
export function fakeDial(id) {
	return { id, isKey: () => false, isDial: () => true, async setFeedback() {}, async setFeedbackLayout() {}, async setSettings() {} };
}
export async function appear(ActionClass, action, settings = {}) {
	const instance = new ActionClass();
	instance.actions = [action];
	const ev = { action, payload: { settings } };
	await instance.onWillAppear(ev);
	return { instance, ev };
}
export const connected = () => until(() => service.isConnected, "connected");
export const beltRuns = () => until(() => service.isRunning, "the belt runs");
/** Run the attempt's timeout now instead of waiting 30 or 60 s. */
export function expireAttempt() {
	const { timer } = service.attempt;
	const expire = timer._onTimeout;
	clearTimeout(timer);
	expire();
}

before(async () => {
	plugin = await loadPlugin(dir);
	service = plugin.treadmillService;
	workouts = plugin.workoutManager;
	service.helperLaunched = true; // the tests start the helper themselves
});
beforeEach(async () => {
	helper = startHelper(dir);
	await service.ensureHelper();
	assert.ok(service.socket);
});
afterEach(async () => {
	service.release();
	service.removeAllListeners("status");
	service.removeAllListeners("connection-change");
	helper.child.kill("SIGKILL");
	await helper.exited;
	await until(() => !service.socket, "the socket closes");
});
after(async () => {
	service.openingHelper = true; // stop looking for a helper, so the process can end
	fs.rmSync(dir, { recursive: true, force: true });
});

/** Kill the helper as its self-restart does, and start another. */
export async function replaceHelper() {
	helper.child.kill("SIGKILL");
	await helper.exited;
	helper = startHelper(dir);
}

