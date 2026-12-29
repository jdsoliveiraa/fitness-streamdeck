/**
 * TreadmillService — IPC client that talks to the BLE helper app.
 *
 * The BLE helper runs as a separate macOS .app bundle with Bluetooth
 * permissions (NSBluetoothAlwaysUsageDescription). Communication is
 * via JSON lines over a Unix socket.
 *
 * This class owns the connection policy; the helper only follows orders. The
 * treadmill accepts one connection at a time, so it is taken on a press
 * (acquire) and let go when idle (see release-policy).
 */
import { EventEmitter } from "events";
import { connect, type Socket } from "node:net";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import streamDeck from "@elgato/streamdeck";
import { decideRelease, isBeltStopped } from "../util/release-policy";
import type { CadencePoint, TreadmillStatus, TreadmillDeviceInfo, ConnectionState, PauseState } from "../types";

const SOCKET_PATH = process.env.FITDECK_BLE_SOCKET || "/tmp/fitdeck-ble.sock"; // overridden by the tests
const SOCKET_RETRY_MS = 500;
const MAX_SOCKET_RETRIES = 16;

/** Longest a press may take to connect, retries included. */
const ACQUIRE_TIMEOUT_MS = 30_000;
/** How long to retry when the connection drops during a session. */
const RECOVER_TIMEOUT_MS = 60_000;
/** The belt should react to a start within this time. */
const START_GRACE_MS = 10_000;
const POLICY_TICK_MS = 1000;

// The treadmill has no native pause (FitShow 0x06 is ignored, FTMS pause acts as stop),
// so pause is emulated: stop the belt, carry the session counters, restart on resume.
const RESUME_SPEED_DELAY_MS = 1000;
// If the belt is still RUNNING this long after a pause, the stop was lost — drop the pause.
const PAUSE_CONFIRM_MS = 5000;

type Counters = Pick<TreadmillStatus, "elapsedSeconds" | "distance" | "calories" | "steps">;
const ZERO_COUNTERS: Counters = { elapsedSeconds: 0, distance: 0, calories: 0, steps: 0 };
const ACTIVE_CODES = [2, 3];

/** Pause phase of a session status, for UI labels. */
export function pauseStateOf(status: TreadmillStatus | null | undefined): PauseState | null {
	if (!status) return null;
	if (status.status === "PAUSING") return "pausing";
	if (status.statusCode === 10) return "paused";
	if (status.status === "RESUMING") return "resuming";
	return null;
}

function countersOf(s: TreadmillStatus): Counters {
	return { elapsedSeconds: s.elapsedSeconds, distance: s.distance, calories: s.calories, steps: s.steps };
}

export class AcquireError extends Error {
	constructor(readonly reason: "timeout" | "cancelled") {
		super(`Treadmill connection ${reason}`);
	}
}

/** One connection attempt, shared by every press made while it lasts. */
interface Attempt {
	deadline: number;
	timer: ReturnType<typeof setTimeout>;
	/** Started by a dropped connection rather than a press. */
	recovering: boolean;
	waiters: { owner: string; resolve: () => void; reject: (e: Error) => void }[];
}

export interface TreadmillServiceEvents {
	status: (status: TreadmillStatus) => void;
	"connection-change": (state: ConnectionState) => void;
	info: (info: any) => void;
	/** The session is over: the treadmill was released or couldn't be reached again. */
	released: () => void;
}

export class TreadmillService extends EventEmitter {
	private socket: Socket | null = null;
	private buffer = "";
	private openingHelper = false;
	private helperLaunched = false;
	private requestId = 0;
	private pendingRequests = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

	/** What the UI sees. "connected" only once this connection has delivered a status. */
	connectionState: ConnectionState = "disconnected";
	/** Link state as reported by the helper. */
	private helperState: ConnectionState = "disconnected";
	private ready = false;
	private attempt: Attempt | null = null;
	/** Last press, or last time the belt was moving. */
	private lastUsedAt = 0;
	private startRequestedAt = 0;
	private policyTimer: ReturnType<typeof setInterval> | null = null;
	footPodEnabled = false;
	/** Steps per minute by speed, for the foot pod. Empty: none is sent. */
	private cadence: CadencePoint[] = [];
	/** A watch is connected to the foot pod. */
	watchConnected = false;
	/** Set by the workout manager. */
	isWorkoutActive: () => boolean = () => false;

	/** Treadmill status as reported by the helper (counters reset on every stop). */
	private rawStatus: TreadmillStatus | null = null;
	/** Counters carried over from treadmill runs before the last emulated pause. */
	private carried: Counters = { ...ZERO_COUNTERS };
	/** Latest counters of the current treadmill run. */
	private segment: Counters = { ...ZERO_COUNTERS };
	private paused = false;
	private resuming = false;
	private pausedAt = 0;
	private resumeSpeed: number | null = null;
	private restoreSpeedPending = false;
	lastStatus: TreadmillStatus | null = null;
	deviceInfo: TreadmillDeviceInfo = { maxSpeed: 14, minSpeed: 1, maxIncline: 0, minIncline: 0 };

	// --- Connection to BLE Helper ---

	/** Launch the helper and open its socket. Never scans or connects by itself. */
	async ensureHelper(): Promise<void> {
		if (this.socket || this.openingHelper) return;
		this.openingHelper = true;

		try {
			// On first connect, kill any stale helper from a previous plugin run and relaunch
			if (!this.helperLaunched) {
				await this.restartHelper();
			}

			// Try connecting to the socket with retries
			if (await this.openSocketLoop()) return;

			// Exhausted retries with no socket — the helper is likely dead or its
			// launch failed. Relaunch a fresh one and try once more so we always
			// recover automatically instead of requiring a Stream Deck restart.
			streamDeck.logger.warn("[FitDeck] No BLE helper socket after retries — relaunching helper");
			await this.restartHelper();
			await this.openSocketLoop();
		} finally {
			this.openingHelper = false;
			// Someone is still waiting for a connection: keep trying until its deadline
			if (!this.socket && this.attempt) setTimeout(() => this.sendConnect(), SOCKET_RETRY_MS);
		}
	}

	private async openSocketLoop(): Promise<boolean> {
		for (let i = 0; i < MAX_SOCKET_RETRIES; i++) {
			try {
				await this.connectSocket();
				if (this.attempt) this.sendConnect();
				return true;
			} catch {
				await new Promise((r) => setTimeout(r, SOCKET_RETRY_MS));
			}
		}
		return false;
	}

	private async restartHelper(): Promise<void> {
		// If an old helper is still running from a previous plugin session, tell it to quit
		try {
			const tempSocket = connect({ path: SOCKET_PATH });
			await new Promise<void>((resolve) => {
				// The socket closes when the helper has released the treadmill and exited
				const timeout = setTimeout(() => { tempSocket.destroy(); resolve(); }, 2000);
				tempSocket.on("connect", () => tempSocket.write(JSON.stringify({ method: "quit" }) + "\n"));
				tempSocket.on("close", () => { clearTimeout(timeout); resolve(); });
				tempSocket.on("error", () => { clearTimeout(timeout); resolve(); });
				tempSocket.resume();
			});
			// Give it a moment to shut down
			await new Promise((r) => setTimeout(r, 500));
		} catch {
			// No stale helper running, that's fine
		}
		this.launchHelper();
	}

	private launchHelper(): void {
		// Find the helper .app relative to the plugin directory
		// The plugin runs from .sdPlugin/bin/plugin.js, so go up to .sdPlugin/
		const helperApp = join(this.getPluginDir(), "ble-helper", "FitDeckBLE.app");

		if (!existsSync(helperApp)) {
			streamDeck.logger.error("[FitDeck] BLE helper app not found at:", helperApp);
			return;
		}

		// Use 'open' to launch the .app bundle (ensures TCC checks its Info.plist)
		this.helperLaunched = true;
		execFile("open", [helperApp], (err) => {
			if (err) {
				streamDeck.logger.error("[FitDeck] Failed to launch BLE helper:", err.message);
				this.helperLaunched = false;
			}
		});
	}

	private getPluginDir(): string {
		// When running in SD, CWD is the .sdPlugin/ directory
		return process.cwd();
	}

	private connectSocket(): Promise<void> {
		return new Promise((resolve, reject) => {
			const socket = connect({ path: SOCKET_PATH });

			const timeout = setTimeout(() => {
				socket.destroy();
				reject(new Error("Socket connect timeout"));
			}, 3000);

			socket.on("connect", () => {
				clearTimeout(timeout);
				this.socket = socket;
				this.buffer = "";
				this.setupSocket(socket);
				this.sendFootPod();
				resolve();
			});

			socket.on("error", (err) => {
				clearTimeout(timeout);
				reject(err);
			});
		});
	}

	private setupSocket(socket: Socket): void {
		socket.on("data", (chunk) => {
			this.buffer += chunk.toString();
			let idx;
			while ((idx = this.buffer.indexOf("\n")) !== -1) {
				const line = this.buffer.substring(0, idx).trim();
				this.buffer = this.buffer.substring(idx + 1);
				if (!line) continue;
				try {
					this.handleMessage(JSON.parse(line));
				} catch {
					// ignore parse errors
				}
			}
		});

		socket.on("close", () => {
			if (this.socket !== socket) return;
			this.socket = null;
			this.onWatch(false);
			this.onHelperState("disconnected");
			// Get a helper back after a delay. It stays idle unless an attempt is waiting.
			setTimeout(() => this.ensureHelper(), SOCKET_RETRY_MS);
		});

		socket.on("error", () => {}); // "close" follows
	}

	private handleMessage(msg: any): void {
		// Response to a request
		if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
			const req = this.pendingRequests.get(msg.id)!;
			this.pendingRequests.delete(msg.id);
			if (msg.error) req.reject(new Error(msg.error));
			else req.resolve(msg.result);
			return;
		}

		// Event from helper
		if (msg.event) {
			switch (msg.event) {
				case "status":
					this.onRawStatus(msg.data);
					break;
				case "connection-change":
					this.onHelperState(msg.data.state);
					break;
				case "device-info":
					if (msg.data) {
						this.deviceInfo = { ...this.deviceInfo, ...msg.data };
					}
					break;
				case "watch":
					this.onWatch(msg.data.connected);
					break;
				case "info":
					this.emit("info", msg.data);
					break;
			}
		}
	}

	// --- Acquire / release ---

	/**
	 * Connect for a press. Joins an attempt that is already running. Resolves once the
	 * treadmill is connected and has sent a fresh status; rejects with AcquireError on
	 * timeout or cancel. `owner` identifies the key or dial, for cancelAcquire().
	 */
	acquire(owner: string): Promise<void> {
		this.touch();
		if (this.isConnected) return Promise.resolve();
		if (!this.attempt) this.beginAttempt(ACQUIRE_TIMEOUT_MS, false);
		const attempt = this.attempt!;
		return new Promise((resolve, reject) => attempt.waiters.push({ owner, resolve, reject }));
	}

	/**
	 * Cancel if `owner` is waiting for a connection. Every waiting press is dropped, so
	 * nothing starts afterwards; only the recovery of a running session goes on.
	 */
	cancelAcquire(owner: string): boolean {
		const attempt = this.attempt;
		if (!attempt?.waiters.some((w) => w.owner === owner)) return false;
		const error = new AcquireError("cancelled");
		if (attempt.recovering) {
			for (const w of attempt.waiters.splice(0)) w.reject(error);
		} else {
			this.release(error);
		}
		return true;
	}

	/** Let go of the treadmill and end the session. */
	release(reason: AcquireError = new AcquireError("cancelled")): void {
		const attempt = this.attempt;
		this.attempt = null;
		if (attempt) clearTimeout(attempt.timer);
		this.send({ method: "release" });
		this.helperState = "disconnected";
		this.setReady(false);
		this.resetSession();
		this.updateConnectionState();
		this.emit("released");
		for (const w of attempt?.waiters ?? []) w.reject(reason);
	}

	/** Release on request. Does nothing unless the belt is stopped and nothing is paused or starting. */
	releaseIfIdle(): boolean {
		if (!this.isConnected || this.paused || this.releaseDecision(Infinity) !== "release") return false;
		this.release();
		return true;
	}

	/** Note a press, which postpones the idle release. */
	touch(): void {
		this.lastUsedAt = Date.now();
	}

	private beginAttempt(timeoutMs: number, recovering: boolean): void {
		this.attempt = {
			deadline: Date.now() + timeoutMs,
			timer: setTimeout(() => {
				streamDeck.logger.info(`[FitDeck] Could not ${recovering ? "reconnect" : "connect"} within ${timeoutMs / 1000}s`);
				this.release(new AcquireError("timeout"));
			}, timeoutMs),
			recovering,
			waiters: [],
		};
		this.updateConnectionState();
		this.sendConnect();
	}

	/** Order the helper to connect with whatever time the attempt has left. */
	private sendConnect(): void {
		if (!this.attempt) return;
		const timeoutMs = this.attempt.deadline - Date.now();
		if (timeoutMs <= 0) return; // the attempt's timer is about to fire
		if (this.socket) this.send({ method: "connect", timeoutMs });
		else void this.ensureHelper();
	}

	private onHelperState(state: ConnectionState): void {
		const wasConnected = this.helperState === "connected";
		this.helperState = state;

		if (state === "connected") {
			// Nobody wants this link, e.g. it came up just as the attempt was cancelled
			if (!this.attempt && !this.ready) {
				this.helperState = "disconnected";
				this.send({ method: "release" });
				return;
			}
		} else if (wasConnected) {
			this.onLinkLost();
		}
		this.updateConnectionState();
	}

	/** The connection dropped by itself. */
	private onLinkLost(): void {
		this.setReady(false);
		if (this.attempt) {
			this.sendConnect(); // lost before its first status
		} else if (this.paused || this.isStarting || (this.rawStatus && !isBeltStopped(this.rawStatus))) {
			streamDeck.logger.warn("[FitDeck] Connection lost during a session — reconnecting");
			this.beginAttempt(RECOVER_TIMEOUT_MS, true);
		} else {
			this.resetSession();
			this.updateConnectionState();
			this.emit("released");
		}
	}

	/** First status on a new connection: the attempt has succeeded. */
	private finishAttempt(): void {
		const attempt = this.attempt;
		this.attempt = null;
		if (attempt) clearTimeout(attempt.timer);
		if (!attempt?.recovering) this.touch(); // a reconnect is not a use: a pause keeps its age
		this.updateConnectionState();
		for (const w of attempt?.waiters ?? []) w.resolve();
	}

	private setReady(ready: boolean): void {
		this.ready = ready;
		if (this.policyTimer) clearInterval(this.policyTimer);
		this.policyTimer = ready ? setInterval(() => this.applyReleasePolicy(), POLICY_TICK_MS) : null;
	}

	private applyReleasePolicy(): void {
		if (this.releaseDecision(Date.now() - this.lastUsedAt) !== "release") return;
		streamDeck.logger.info("[FitDeck] Treadmill not in use — releasing it");
		this.release();
	}

	private releaseDecision(idleMs: number): "keep" | "release" {
		if (!this.rawStatus) return "keep";
		return decideRelease({
			statusCode: this.rawStatus.statusCode,
			speed: this.rawStatus.speed,
			paused: this.paused,
			starting: this.isStarting,
			workoutActive: this.isWorkoutActive(),
			footPod: this.footPodEnabled,
			idleMs,
		});
	}

	private updateConnectionState(): void {
		let state: ConnectionState = "disconnected";
		if (this.ready) state = "connected";
		else if (this.attempt) state = this.helperState === "connecting" || this.helperState === "connected" ? "connecting" : "scanning";
		if (state === this.connectionState) return;
		this.connectionState = state;
		this.emit("connection-change", state);
	}

	private resetSession(): void {
		this.paused = false;
		this.resuming = false;
		this.resumeSpeed = null;
		this.restoreSpeedPending = false;
		this.startRequestedAt = 0;
		this.carried = { ...ZERO_COUNTERS };
		this.segment = { ...ZERO_COUNTERS };
		this.rawStatus = null;
		this.lastStatus = null;
	}

	// --- Foot pod ---

	/** Show the Mac to a watch as a foot pod while the treadmill is connected. */
	setFootPod(enabled: boolean): void {
		if (enabled === this.footPodEnabled) return;
		this.footPodEnabled = enabled;
		this.sendFootPod();
		this.emit("foot-pod-change");
	}

	setCadence(points: CadencePoint[]): void {
		this.cadence = points;
		this.sendFootPod();
	}

	private sendFootPod(): void {
		if (this.socket) this.send({ method: "footPod", enabled: this.footPodEnabled, cadence: this.cadence });
	}

	private onWatch(connected: boolean): void {
		if (connected === this.watchConnected) return;
		this.watchConnected = connected;
		// The idle time counts from here, but a pause keeps its age
		if (!this.paused) this.touch();
		this.emit("foot-pod-change");
	}

	// --- Session (emulated pause) ---

	private onRawStatus(raw: TreadmillStatus): void {
		// Only statuses from the current connection count
		if (this.helperState !== "connected") return;
		const first = !this.ready;
		if (first) this.setReady(true);

		this.updateSession(raw);

		if (first) this.finishAttempt();
		this.emitSessionStatus();
	}

	private updateSession(raw: TreadmillStatus): void {
		const prevCode = this.rawStatus?.statusCode;
		this.rawStatus = raw;
		const code = raw.statusCode;
		const startedNow = ACTIVE_CODES.includes(code) && (prevCode === undefined || !ACTIVE_CODES.includes(prevCode));

		if (this.paused && startedNow) {
			// Resumed — from our resume() or the treadmill's own remote
			this.paused = false;
			this.resuming = true;
			this.restoreSpeedPending = this.resumeSpeed !== null;
		} else if (this.paused && code === 3 && Date.now() - this.pausedAt > PAUSE_CONFIRM_MS) {
			streamDeck.logger.warn("[FitDeck] Treadmill still running after pause — dropping pause");
			this.paused = false;
			this.resumeSpeed = null;
		}

		if (code !== 2) this.resuming = false;
		if (!isBeltStopped(raw)) {
			this.startRequestedAt = 0;
			this.touch();
		}

		if (code === 0) {
			// IDLE: the treadmill has reset its counters. Keep them only across an emulated pause.
			if (prevCode !== undefined && prevCode !== 0) {
				this.carried = this.paused ? this.addCounters(this.carried, this.segment) : { ...ZERO_COUNTERS };
			}
			this.segment = { ...ZERO_COUNTERS };
		} else {
			this.segment = countersOf(raw);
		}

		if (code === 3 && this.restoreSpeedPending) {
			this.restoreSpeedPending = false;
			const speed = this.resumeSpeed;
			this.resumeSpeed = null;
			if (speed !== null && speed > raw.speed) {
				setTimeout(() => { if (this.isRunning) this.setSpeed(speed); }, RESUME_SPEED_DELAY_MS);
			}
		}

		this.updateSessionStatus();
	}

	private addCounters(a: Counters, b: Counters): Counters {
		return {
			elapsedSeconds: a.elapsedSeconds + b.elapsedSeconds,
			distance: Math.round((a.distance + b.distance) * 1000) / 1000,
			calories: Math.round((a.calories + b.calories) * 10) / 10,
			steps: a.steps + b.steps,
		};
	}

	private updateSessionStatus(): void {
		if (!this.rawStatus) return;
		const status: TreadmillStatus = { ...this.rawStatus, ...this.addCounters(this.carried, this.segment) };
		if (this.paused) {
			// PAUSING while the belt winds down, PAUSED once the treadmill is idle
			status.status = this.rawStatus.statusCode === 0 ? "PAUSED" : "PAUSING";
			status.statusCode = 10;
			status.speed = 0;
		} else if (this.resuming) {
			status.status = "RESUMING";
		}
		this.lastStatus = status;
	}

	private emitSessionStatus(): void {
		if (this.lastStatus) this.emit("status", this.lastStatus);
	}

	private send(msg: any): void {
		if (!this.socket) return;
		this.socket.write(JSON.stringify(msg) + "\n");
	}

	private request(method: string, params?: any): Promise<any> {
		return new Promise((resolve, reject) => {
			if (!this.socket) {
				reject(new Error("Not connected to BLE helper"));
				return;
			}
			const id = ++this.requestId;
			this.pendingRequests.set(id, { resolve, reject });
			this.socket.write(JSON.stringify({ id, method, ...params }) + "\n");

			// Timeout after 10s
			setTimeout(() => {
				if (this.pendingRequests.has(id)) {
					this.pendingRequests.delete(id);
					reject(new Error("Request timeout"));
				}
			}, 10000);
		});
	}

	// --- Public Control API ---

	get isConnected(): boolean {
		return this.connectionState === "connected";
	}

	get isRunning(): boolean {
		return this.lastStatus?.statusCode === 3;
	}

	get isPaused(): boolean {
		return this.paused;
	}

	/** The belt is not moving, whether idle or fully paused. */
	get isBeltStopped(): boolean {
		return this.rawStatus !== null && isBeltStopped(this.rawStatus);
	}

	private get isStarting(): boolean {
		return Date.now() - this.startRequestedAt < START_GRACE_MS;
	}

	get currentSpeed(): number {
		return this.lastStatus?.speed ?? 0;
	}

	get maxSpeed(): number {
		return this.deviceInfo.maxSpeed;
	}

	get minSpeed(): number {
		return this.deviceInfo.minSpeed;
	}

	/** Start the belt. From an emulated pause this resumes, restoring the pre-pause speed unless told not to. */
	async start(opts: { restoreSpeed?: boolean } = {}): Promise<void> {
		this.touch();
		this.startRequestedAt = Date.now();
		if (opts.restoreSpeed === false) this.resumeSpeed = null;
		this.send({ method: "start" });
	}

	async setSpeed(speedKmh: number): Promise<void> {
		this.send({ method: "setSpeed", speed: speedKmh });
	}

	async setSpeedAndIncline(speedKmh: number, incline: number): Promise<void> {
		this.send({ method: "setSpeedAndIncline", speed: speedKmh, incline });
	}

	/** End the session. From an emulated pause this discards the carried counters. */
	async stop(): Promise<void> {
		this.touch();
		this.startRequestedAt = 0;
		if (this.paused) {
			this.paused = false;
			this.resumeSpeed = null;
			this.carried = { ...ZERO_COUNTERS };
			if (this.rawStatus?.statusCode === 0) this.segment = { ...ZERO_COUNTERS };
			this.updateSessionStatus();
			this.emitSessionStatus();
		}
		if (this.rawStatus?.statusCode !== 0) this.send({ method: "stop" });
	}

	/** Emulated pause: remember speed and counters, then stop the belt. */
	async pause(): Promise<void> {
		if (this.paused || !this.isRunning) return;
		this.touch();
		this.paused = true;
		this.pausedAt = Date.now();
		this.resumeSpeed = this.rawStatus?.speed ?? null;
		this.updateSessionStatus();
		this.emitSessionStatus();
		this.send({ method: "stop" });
	}

	async resume(): Promise<void> {
		if (this.paused) await this.start();
	}

	/** Wait for the next status event matching a condition. */
	waitForStatus(predicate?: (s: TreadmillStatus) => boolean, timeoutMs = 30000): Promise<TreadmillStatus> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.off("status", handler);
				reject(new Error("waitForStatus timeout"));
			}, timeoutMs);
			const handler = (status: TreadmillStatus) => {
				if (!predicate || predicate(status)) {
					clearTimeout(timer);
					this.off("status", handler);
					resolve(status);
				}
			};
			this.on("status", handler);
		});
	}
}

export const treadmillService = new TreadmillService();
