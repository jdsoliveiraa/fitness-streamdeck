/**
 * Bundles the plugin's sources with a stubbed Stream Deck SDK, and runs the real
 * ble-server.mjs in a child process with a fake noble. No Bluetooth, no Stream Deck.
 */
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = path.join(ROOT, "com.jdsoliveiraa.fitdeck.sdPlugin/ble-helper/ble-server.mjs");

const SDK_STUB = `
const logger = { info() {}, warn() {}, error() {} };
export default { logger, ui: { async sendToPropertyInspector(m) { globalThis.lastUiMessage = m; } }, settings: { async setGlobalSettings() {} } };
export const action = () => (target) => target;
export class SingletonAction { actions = []; }
`;
const ENTRY = `
export * from "./src/services/treadmill-service";
export * from "./src/services/workout-manager";
export * from "./src/util/release-policy";
export * from "./src/actions/start-stop";
export * from "./src/actions/speed-dial";
export * from "./src/actions/speed-up";
export * from "./src/actions/status-display";
export * from "./src/actions/workout";
export * from "./src/actions/foot-pod";
export * from "./src/actions/workout-dial";
`;

export function tempDir() {
	// Not os.tmpdir(): macOS limits socket paths to 104 characters
	return fs.mkdtempSync(path.join(os.platform() === "darwin" ? "/tmp" : os.tmpdir(), "fitdeck-"));
}

export async function loadPlugin(dir) {
	const bundle = await rollup({
		input: "test-entry",
		external: [/^node:/, "events"],
		plugins: [
			{
				name: "test-modules",
				resolveId(id, importer) {
					if (id === "test-entry") return path.join(ROOT, "test-entry.js");
					if (id === "@elgato/streamdeck") return "\0sdk";
					if (importer?.endsWith("test-entry.js")) return path.join(ROOT, `${id}.ts`);
				},
				load(id) {
					if (id === "\0sdk") return SDK_STUB;
					if (id.endsWith("test-entry.js")) return ENTRY;
				},
			},
			typescript({ tsconfig: path.join(ROOT, "tsconfig.json") }),
		],
	});
	const file = path.join(dir, "plugin.mjs");
	await bundle.write({ file, format: "es" });
	await bundle.close();
	return import(pathToFileURL(file).href);
}

/** The helper process, with commands to drive its fake treadmill. */
export function startHelper(dir) {
	const nobleDir = path.join(dir, "node_modules/@abandonware/noble");
	fs.mkdirSync(nobleDir, { recursive: true });
	fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
	fs.writeFileSync(path.join(nobleDir, "index.js"), `
		const { FakeNoble } = require(${JSON.stringify(path.join(ROOT, "test/fake-noble.cjs"))});
		const noble = module.exports = new FakeNoble();
		process.on("message", ({ id, code }) => {
			new Function("noble", "treadmill", code)(noble, noble.treadmill);
			const { linkUp, commands, code: belt } = noble.treadmill;
			process.send({ id, scanning: noble.scanning, scanCalls: noble.scanCalls, linkUp, commands, belt });
		});
		process.channel.unref();
	`);
	const child = fork(HELPER, [dir], { env: { ...process.env, FITDECK_BLE_SOCKET: path.join(dir, "ble.sock") } });
	let nextId = 0;
	return {
		child,
		exited: new Promise((r) => child.once("exit", r)),
		/** Run code against `noble` / `treadmill` in the helper and return the fake's state. */
		run(code = "") {
			const id = ++nextId;
			return new Promise((resolve) => {
				const onMessage = (m) => {
					if (m.id !== id) return;
					child.off("message", onMessage);
					resolve(m);
				};
				child.on("message", onMessage);
				child.send({ id, code });
			});
		},
	};
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(check, what, timeoutMs = 5000) {
	const end = Date.now() + timeoutMs;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`);
		await sleep(20);
	}
}
