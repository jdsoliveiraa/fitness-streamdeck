/** FootPod — shows the belt's speed to a watch as a foot pod, through foot-pod.swift. */
import fs from "node:fs";
import { spawn } from "node:child_process";

const RESTART_MS = 5000;
const RUNNING = 3;

/**
 * Steps per minute at a speed, from [km/h, steps] points by ascending speed. Follows the line
 * between points and below the first; stays at the last above it.
 */
export function cadenceAt(points, speed) {
	if (!points.length || !(speed > 0)) return 0;
	if (points.length === 1) return points[0][1];
	if (speed >= points.at(-1)[0]) return points.at(-1)[1];
	const i = Math.max(1, points.findIndex(([s]) => s >= speed));
	const [[s0, c0], [s1, c1]] = [points[i - 1], points[i]];
	return Math.min(255, Math.max(0, Math.round(c0 + (c1 - c0) * (speed - s0) / (s1 - s0))));
}

export class FootPod {
	constructor({ command, log = () => {}, onWatch = () => {} }) {
		Object.assign(this, { command, log, onWatch });
		this.enabled = false; // the user's choice
		this.linked = false; // the treadmill is connected
		this.connected = false; // a watch is
		this.cadence = []; // see cadenceAt
		this.child = null;
	}

	get isOpen() { return this.enabled && this.linked; }

	setEnabled(enabled) { this.enabled = enabled; this.#update(); }
	setCadence(points) { this.cadence = points; }
	setLinked(linked) { this.linked = linked; this.#update(); }

	/** 0 as soon as the belt is told to stop, so the watch pauses without waiting for it to slow down. */
	onStatus(status) {
		if (!this.isOpen) return;
		const speed = status.statusCode === RUNNING ? status.speed : 0;
		this.#tell({ speed, cadence: cadenceAt(this.cadence, speed) });
	}

	#update() {
		if (this.isOpen && !this.child) return this.#launch();
		this.#tell({ open: this.isOpen });
		if (!this.isOpen) this.#setConnected(false);
	}

	#launch() {
		if (!fs.existsSync(this.command)) {
			this.log("No foot pod in this build:", this.command);
			return;
		}
		const child = this.child = spawn(this.command, [], { stdio: ["pipe", "pipe", "ignore"] });
		let buffer = "";
		child.stdout.on("data", (chunk) => {
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop();
			for (const line of lines) {
				let message;
				try { message = JSON.parse(line); } catch { continue; }
				if (message.event === "log") this.log("Foot pod:", message.message);
				if (message.event === "watch" && this.isOpen) this.#setConnected(message.connected);
			}
		});
		child.stdin.on("error", () => {}); // "close" follows
		child.on("error", (err) => this.log("[ERROR] Foot pod:", err.message));
		child.on("close", (code) => {
			this.log("Foot pod ended:", code);
			this.child = null;
			this.#setConnected(false);
			setTimeout(() => { if (this.isOpen && !this.child) this.#launch(); }, RESTART_MS);
		});
		this.#tell({ open: true });
	}

	#tell(order) {
		this.child?.stdin.write(JSON.stringify(order) + "\n");
	}

	#setConnected(connected) {
		if (connected === this.connected) return;
		this.connected = connected;
		this.log(connected ? "Watch connected" : "Watch disconnected");
		this.onWatch(connected);
	}
}
