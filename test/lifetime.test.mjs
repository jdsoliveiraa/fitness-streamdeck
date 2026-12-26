import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { startHelper, tempDir, until } from "./harness.mjs";

test("without a client the helper releases the treadmill and exits", async () => {
	const own = tempDir();
	const h = startHelper(own);
	const started = Date.now();
	let client;
	await until(() => new Promise((r) => {
		client = net.connect(path.join(own, "ble.sock"), () => r(true)).on("error", () => r(false));
	}), "the helper listens");
	client.write('{"method":"connect","timeoutMs":5000}\n');
	await until(async () => (await h.run()).linkUp, "connected");
	client.destroy();
	const neverUsed = startHelper(path.join(own, "b"));
	await Promise.all([h.exited, neverUsed.exited]);
	assert.ok(Date.now() - started < 15_000);
	assert.match(fs.readFileSync(path.join(own, "logs/ble-helper.log"), "utf8"), /connected -> disconnected[\s\S]*Process exiting/);
	fs.rmSync(own, { recursive: true, force: true });
});
