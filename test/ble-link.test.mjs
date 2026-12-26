import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BleLink } from "../com.jdsoliveiraa.fitdeck.sdPlugin/ble-helper/ble-link.mjs";

const { FakeNoble } = createRequire(import.meta.url)("./fake-noble.cjs");

let noble, treadmill, link, states, wedged;

/** Let pending promises and setImmediate callbacks run (setImmediate isn't mocked). */
async function settle() {
	for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}
async function advance(ms) {
	for (let left = ms; left > 0; left -= 500) {
		mock.timers.tick(Math.min(500, left));
		await settle();
	}
}

beforeEach(() => {
	mock.timers.enable({ apis: ["setTimeout", "Date"] });
	noble = new FakeNoble();
	treadmill = noble.treadmill;
	states = [];
	wedged = 0;
	link = new BleLink({ noble, hooks: { onState: (s) => states.push(s), onWedged: () => { wedged++; return false; } } });
});
afterEach(() => mock.timers.reset());

test("stays idle at startup and when the adapter powers on", async () => {
	noble.setAdapter("poweredOff");
	noble.setAdapter("poweredOn");
	await advance(60_000);
	assert.equal(noble.scanCalls, 0);
	assert.deepEqual(states, []);
});

test("connects on order and stays connected past the deadline", async () => {
	link.connect(30_000);
	await settle();
	assert.deepEqual(states, ["scanning", "connecting", "connected"]);
	assert.equal(noble.scanning, false);
	await advance(60_000);
	assert.equal(link.state, "connected");
	assert.equal(treadmill.linkUp, true);
});

test("release disconnects and stays disconnected", async () => {
	link.connect(30_000);
	await settle();
	link.release();
	await advance(60_000);
	assert.equal(treadmill.linkUp, false);
	assert.equal(link.state, "disconnected");
	assert.equal(noble.scanCalls, 1);
});

test("release during a scan stops it, and a later discovery is ignored", async () => {
	noble.present = false;
	link.connect(30_000);
	await settle();
	assert.equal(noble.scanning, true);
	link.release();
	assert.equal(noble.scanning, false);
	noble.emit("discover", treadmill);
	await advance(60_000);
	assert.equal(treadmill.connectCalls, 0);
	assert.equal(noble.scanCalls, 1);
	assert.equal(link.state, "disconnected");
});

test("release in the same tick as the discovery doesn't connect", async () => {
	noble.present = false;
	link.connect(30_000);
	await settle();
	noble.emit("discover", treadmill);
	link.release();
	await advance(10_000);
	assert.equal(treadmill.connectCalls, 0);
});

test("release during a connection attempt cancels it", async () => {
	treadmill.manualConnect = true;
	link.connect(30_000);
	await settle();
	assert.equal(link.state, "connecting");
	link.release();
	assert.equal(treadmill.disconnectCalls, 1);
	assert.equal(link.state, "disconnected");
	await advance(60_000);
	assert.equal(treadmill.connectCalls, 1);
});

test("a connection that comes up after a release is disconnected", async () => {
	treadmill.manualConnect = true;
	link.connect(30_000);
	await settle();
	link.release();
	treadmill.finishConnect();
	await settle();
	assert.equal(treadmill.linkUp, false);
	assert.equal(link.state, "disconnected");
});

test("connect right after release starts a working scan", async () => {
	noble.present = false;
	link.connect(30_000);
	await settle();
	link.release();
	link.connect(30_000);
	await settle();
	assert.equal(noble.scanning, true);
	noble.present = true;
	noble.advertise();
	await settle();
	assert.equal(link.state, "connected");
	assert.equal(treadmill.linkUp, true);
});

test("gives up at the deadline", async () => {
	noble.present = false;
	link.connect(30_000);
	await advance(29_000);
	assert.equal(link.state, "scanning");
	await advance(1000);
	assert.equal(link.state, "disconnected");
	assert.equal(noble.scanning, false);
	const scans = noble.scanCalls;
	noble.present = true;
	await advance(60_000);
	assert.equal(noble.scanCalls, scans);
	assert.equal(treadmill.connectCalls, 0);
});

test("the deadline also cancels a pending connection", async () => {
	treadmill.manualConnect = true;
	link.connect(5000);
	await advance(5000);
	assert.equal(link.state, "disconnected");
	assert.ok(treadmill.disconnectCalls >= 1);
	treadmill.finishConnect();
	await settle();
	assert.equal(treadmill.linkUp, false);
});

test("reports an unexpected disconnect and doesn't reconnect", async () => {
	link.connect(30_000);
	await settle();
	treadmill.dropLink();
	assert.equal(link.state, "disconnected");
	await advance(60_000);
	assert.equal(noble.scanCalls, 1);
	assert.equal(link.state, "disconnected");
});

test("adapter off while connected: disconnected, and no scan when it comes back", async () => {
	link.connect(30_000);
	await settle();
	noble.setAdapter("poweredOff");
	assert.equal(link.state, "disconnected");
	noble.setAdapter("poweredOn");
	await advance(60_000);
	assert.equal(noble.scanCalls, 1);
});

test("an order given while the adapter is off waits for it, until the deadline", async () => {
	noble.setAdapter("poweredOff");
	link.connect(10_000);
	await advance(2000);
	assert.equal(noble.scanCalls, 0);
	noble.setAdapter("poweredOn");
	await settle();
	assert.equal(link.state, "connected");

	link.release();
	await settle();
	noble.setAdapter("poweredOff");
	link.connect(10_000);
	await advance(10_000);
	const scans = noble.scanCalls;
	noble.setAdapter("poweredOn");
	await advance(10_000);
	assert.equal(noble.scanCalls, scans);
});

test("two connect timeouts report a wedged stack within one attempt", async () => {
	treadmill.manualConnect = true;
	link.connect(30_000);
	await advance(22_000);
	assert.equal(wedged, 1);
});
