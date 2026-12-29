/**
 * FitDeck BLE Helper — runs as a separate .app with Bluetooth permission.
 * Communicates with the SD plugin via a Unix socket using JSON lines.
 *
 * It never decides to connect: the plugin sends `connect` and `release`. With no
 * plugin on the socket it lets go of the treadmill and exits.
 */
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { BleLink } from "./ble-link.mjs";
import { FootPod } from "./foot-pod.mjs";

const PLUGIN_DIR = process.argv[2] || process.cwd();
const SOCKET_PATH = process.env.FITDECK_BLE_SOCKET || "/tmp/fitdeck-ble.sock"; // overridden by the tests
const FOOT_POD = process.env.FITDECK_FOOT_POD // overridden by the tests
	|| path.join(PLUGIN_DIR, "ble-helper", "FitDeckBLE.app", "Contents", "MacOS", "FitDeckFootPod");
const LOG_DIR = path.join(PLUGIN_DIR, "logs");
const LOG_PATH = path.join(LOG_DIR, "ble-helper.log");
const LOG_PREV_PATH = path.join(LOG_DIR, "ble-helper.prev.log");
const LOG_MAX_BYTES = 1024 * 1024; // 1 MB

// Rotate log on startup if too large
try {
	const stat = fs.statSync(LOG_PATH);
	if (stat.size > LOG_MAX_BYTES) {
		fs.renameSync(LOG_PATH, LOG_PREV_PATH);
	}
} catch { /* file doesn't exist yet, that's fine */ }

// File-based logging (stdout is lost when launched via `open`)
function log(...args) {
	const ts = new Date().toISOString();
	const msg = `[${ts}] ${args.join(" ")}\n`;
	fs.appendFileSync(LOG_PATH, msg);
}
function logError(...args) {
	log("[ERROR]", ...args);
}

// Load noble from the plugin's node_modules
const require = createRequire(PLUGIN_DIR + "/package.json");
const noble = require("@abandonware/noble");

// --- FitShow Protocol Constants ---
const SYS_INFO = 0x50;
const SYS_STATUS = 0x51;
const SYS_CONTROL = 0x53;
const CTRL_USER = 0x00;
const CTRL_START = 0x01;
const CTRL_SET_TARGET = 0x02;
const CTRL_STOP = 0x03;
const CTRL_PAUSE = 0x06;

const STATUS_NAMES = {
	0: "IDLE", 1: "END", 2: "STARTING", 3: "RUNNING",
	4: "STOPPED", 5: "ERROR", 6: "SAFETY_STOP", 7: "STUDY", 10: "PAUSED",
};

const POLL_INTERVAL_MS = 500;
const DEFAULT_CONNECT_MS = 30000;
// Exit after this long without a client, so the helper never outlives Stream Deck
const NO_CLIENT_EXIT_MS = 10000;

// --- State ---
let pollInterval = null;
let lastStatus = null;
let deviceInfo = { maxSpeed: 14, minSpeed: 1, maxIncline: 0, minIncline: 0 };

const clients = new Set();

// --- Packet Helpers ---
function buildPacket(payload) {
	let xor = 0;
	for (const b of payload) xor ^= b;
	return Buffer.from([0x02, ...payload, xor, 0x03]);
}

function parseStatusPacket(data) {
	if (data[0] !== 0x02 || data[data.length - 1] !== 0x03) return null;
	const payload = data.slice(1, data.length - 2);
	if (payload[0] !== SYS_STATUS || payload.length < 2) return null;
	const statusCode = payload[1];
	const result = {
		status: STATUS_NAMES[statusCode] || `UNKNOWN(${statusCode})`,
		statusCode, speed: 0, incline: 0, elapsedSeconds: 0,
		distance: 0, calories: 0, steps: 0, heartRate: 0,
	};
	if (payload.length >= 13) {
		result.speed = payload[2] / 10;
		result.incline = payload[3];
		result.elapsedSeconds = payload[4] | (payload[5] << 8);
		result.distance = (payload[6] | (payload[7] << 8)) / 1000;
		result.calories = (payload[8] | (payload[9] << 8)) / 10;
		result.steps = payload[10] | (payload[11] << 8);
		result.heartRate = payload[12];
	}
	return result;
}

function parseInfoPacket(data) {
	if (data[0] !== 0x02 || data[data.length - 1] !== 0x03) return null;
	const payload = data.slice(1, data.length - 2);
	if (payload[0] !== SYS_INFO) return null;
	const subCmd = payload[1];
	switch (subCmd) {
		case 0x02: return { type: "speed_range", maxSpeed: payload[2] / 10, minSpeed: payload[3] / 10 };
		case 0x03: return { type: "incline_range", maxIncline: payload[2], minIncline: payload[3] };
		default: return null;
	}
}

// --- Broadcast to all connected plugin clients ---
function broadcast(event, data) {
	const msg = JSON.stringify({ event, data }) + "\n";
	for (const client of clients) {
		try { client.write(msg); } catch { /* ignore dead clients */ }
	}
}

// --- Watch ---
const footPod = new FootPod({ command: FOOT_POD, log, onWatch: (connected) => broadcast("watch", { connected }) });

// --- BLE Operations ---
const link = new BleLink({
	noble,
	log,
	hooks: {
		onState: (state) => broadcast("connection-change", { state }),
		onData,
		onSetup: setupTreadmill,
		onLinked: () => {
			startPolling();
			log("Connected — polling started");
			broadcast("device-info", deviceInfo);
			footPod.setLinked(true);
		},
		onUnlinked: () => {
			footPod.setLinked(false);
			stopPolling();
			lastStatus = null; // a new client must not get an old "running"
		},
		onWedged: restartSelf,
	},
});

async function bleWrite(payload) {
	await link.write(buildPacket(payload));
}

/** First packets on a new connection: user data, then device info queries. */
async function setupTreadmill() {
	await bleWrite([SYS_CONTROL, CTRL_USER, 0xaa, 0x13, 110, 30, 75, 170]);
	const now = new Date();
	await bleWrite([SYS_INFO, 0x00, now.getFullYear() - 2000, now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]);
	await bleWrite([SYS_INFO, 0x02]);
	await bleWrite([SYS_INFO, 0x03]);
}

function startPolling() {
	stopPolling();
	let pollErrorCount = 0;
	pollInterval = setInterval(async () => {
		try {
			await bleWrite([SYS_STATUS]);
			pollErrorCount = 0;
		} catch (err) {
			pollErrorCount++;
			if (pollErrorCount <= 3) logError("Poll write failed:", err.message);
		}
	}, POLL_INTERVAL_MS);
}

function onData(data) {
	const status = parseStatusPacket(data);
	if (status) {
		lastStatus = status;
		footPod.onStatus(status);
		broadcast("status", status);
		return;
	}
	const info = parseInfoPacket(data);
	if (info) {
		if (info.type === "speed_range") {
			deviceInfo.maxSpeed = info.maxSpeed;
			deviceInfo.minSpeed = info.minSpeed;
		}
		if (info.type === "incline_range") {
			deviceInfo.maxIncline = info.maxIncline;
			deviceInfo.minIncline = info.minIncline;
		}
		broadcast("info", info);
	}
}

// Relaunch as a fresh process to recover from a wedged CoreBluetooth stack.
// Launches via `open -n` so the new instance keeps the .app bundle's Bluetooth
// entitlement (TCC), then exits so the fresh instance takes over the socket. The new
// process starts idle; the plugin sends `connect` again with the time it has left.
// Returns false if it can't relaunch, so the caller keeps retrying in this process.
function restartSelf() {
	const appPath = path.join(PLUGIN_DIR, "ble-helper", "FitDeckBLE.app");
	if (!fs.existsSync(appPath)) {
		// e.g. dev without a built app
		logError("restartSelf: app bundle not found:", appPath);
		return false;
	}
	log("Restarting helper process to clear wedged Bluetooth stack...");
	try {
		const child = spawn("open", ["-n", appPath], { detached: true, stdio: "ignore" });
		child.on("error", (e) => logError("restartSelf spawn error:", e.message));
		child.unref();
	} catch (err) {
		logError("restartSelf failed to spawn:", err.message);
	}
	// Exit promptly (before the new instance boots and binds the socket) so our
	// exit-time socket cleanup can't clobber the successor's socket file.
	setTimeout(() => process.exit(0), 250);
	return true;
}

function stopPolling() {
	if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
}

// --- Command Handlers ---
async function handleCommand(cmd) {
	switch (cmd.method) {
		case "connect":
			link.connect(cmd.timeoutMs ?? DEFAULT_CONNECT_MS);
			return { ok: true };
		case "release":
			await link.release();
			return { ok: true };
		case "getState":
			return { connectionState: link.state, lastStatus, deviceInfo };
		case "start":
			await bleWrite([SYS_CONTROL, CTRL_START, 0x00, 0x00, 0x00, 0x00, cmd.mode || 0, 0x00, 0x00, 0x00]);
			return { ok: true };
		case "stop":
			await bleWrite([SYS_CONTROL, CTRL_STOP]);
			return { ok: true };
		case "pause":
			await bleWrite([SYS_CONTROL, CTRL_PAUSE]);
			return { ok: true };
		case "setSpeed": {
			const speedByte = Math.round((cmd.speed || 0) * 10);
			await bleWrite([SYS_CONTROL, CTRL_SET_TARGET, speedByte, 0x00]);
			return { ok: true };
		}
		case "setSpeedAndIncline": {
			const speedByte = Math.round((cmd.speed || 0) * 10);
			await bleWrite([SYS_CONTROL, CTRL_SET_TARGET, speedByte, cmd.incline || 0]);
			return { ok: true };
		}
		case "footPod":
			footPod.setCadence(cmd.cadence ?? []);
			footPod.setEnabled(!!cmd.enabled);
			return { ok: true };
		case "quit":
			await releaseAndExit("quit command");
			return { ok: true };
		default:
			return { error: `Unknown command: ${cmd.method}` };
	}
}

// --- Lifetime ---
let exiting = false;
async function releaseAndExit(reason) {
	if (exiting) return;
	exiting = true;
	log("Releasing and exiting:", reason);
	await link.release();
	process.exit(0);
}

let noClientTimer = null;
function updateNoClientTimer() {
	clearTimeout(noClientTimer);
	if (clients.size === 0) noClientTimer = setTimeout(() => releaseAndExit("no client"), NO_CLIENT_EXIT_MS);
}

// --- Socket Server ---
try { fs.unlinkSync(SOCKET_PATH); } catch {}
let socketInode = null;

const server = net.createServer((socket) => {
	clients.add(socket);
	updateNoClientTimer();
	log("Client connected");

	// Send current state on connect
	socket.write(JSON.stringify({ event: "connection-change", data: { state: link.state } }) + "\n");
	socket.write(JSON.stringify({ event: "watch", data: { connected: footPod.connected } }) + "\n");
	if (lastStatus) {
		socket.write(JSON.stringify({ event: "status", data: lastStatus }) + "\n");
	}
	socket.write(JSON.stringify({ event: "device-info", data: deviceInfo }) + "\n");

	let buffer = "";
	socket.on("data", (chunk) => {
		buffer += chunk.toString();
		let idx;
		while ((idx = buffer.indexOf("\n")) !== -1) {
			const line = buffer.substring(0, idx).trim();
			buffer = buffer.substring(idx + 1);
			if (!line) continue;
			try {
				const cmd = JSON.parse(line);
				handleCommand(cmd).then((result) => {
					if (cmd.id !== undefined) {
						socket.write(JSON.stringify({ id: cmd.id, result }) + "\n");
					}
				}).catch((err) => {
					if (cmd.id !== undefined) {
						socket.write(JSON.stringify({ id: cmd.id, error: err.message }) + "\n");
					}
				});
			} catch (err) {
				logError("Bad message:", line);
			}
		}
	});

	socket.on("close", () => {
		clients.delete(socket);
		updateNoClientTimer();
		log("Client disconnected");
	});
	socket.on("error", () => {}); // "close" follows
});

server.listen(SOCKET_PATH, () => {
	socketInode = fs.statSync(SOCKET_PATH).ino;
	log(`Listening on ${SOCKET_PATH}`);
});
updateNoClientTimer();

process.on("SIGINT", () => releaseAndExit("SIGINT"));
process.on("SIGTERM", () => releaseAndExit("SIGTERM"));
process.on("exit", () => {
	log("Process exiting");
	// Only remove our own socket, never one a newer helper has put in its place
	try { if (fs.statSync(SOCKET_PATH).ino === socketInode) fs.unlinkSync(SOCKET_PATH); } catch {}
});
