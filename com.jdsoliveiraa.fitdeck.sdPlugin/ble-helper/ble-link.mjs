/**
 * BleLink — the Bluetooth side of the helper, without the socket.
 *
 * It follows orders: it only scans or connects between connect() and the
 * attempt's deadline, and never reconnects by itself after a link is lost.
 *
 * noble on macOS has no working cancelConnect(), and neither connectAsync() nor
 * disconnectAsync() is guaranteed to settle once an attempt is cancelled. So a
 * pending connection is cancelled with disconnect(), and every wait races
 * against the attempt being aborted.
 */
const SERVICE_UUID = "fff0";
const WRITE_CHAR_UUIDS = ["fff2", "ffe1"]; // main, alternative
const NOTIFY_CHAR_UUIDS = ["fff1", "ffe4"];
const KNOWN_PREFIXES = ["FS-", "FIT-", "BF70", "WINFITA", "LJJ"];

export const DEFAULT_TIMING = {
	scanTimeoutMs: 15000,
	// Real connections take 1–6 s. Two timeouts plus a self-restart must fit in a 30 s attempt.
	connectTimeoutMs: 8000,
	retryDelayMs: 3000,
	disconnectTimeoutMs: 1000,
	maxConnectFailures: 2,
};

function isTreadmill(p) {
	const name = p.advertisement.localName || "";
	const uuids = p.advertisement.serviceUuids || [];
	return KNOWN_PREFIXES.some((pfx) => name.startsWith(pfx)) || uuids.some((u) => u.toLowerCase().includes(SERVICE_UUID));
}

function findCharacteristic(characteristics, uuids) {
	for (const uuid of uuids) {
		const found = characteristics.find((c) => c.uuid === uuid);
		if (found) return found;
	}
	return null;
}

export class BleLink {
	/**
	 * @param noble   noble instance (or a fake one)
	 * @param hooks   onState(state), onData(buffer), onSetup() to send the first packets, onLinked(),
	 *                onUnlinked() when it is gone, onWedged() → true if the process restarts itself
	 */
	constructor({ noble, log = () => {}, hooks = {}, timing = {} }) {
		this.noble = noble;
		this.log = log;
		this.hooks = hooks;
		this.timing = { ...DEFAULT_TIMING, ...timing };

		this.state = "disconnected";
		/** The plugin wants a connection. Only connect() sets it. */
		this.wanted = false;
		this.deadline = 0;
		this.deadlineTimer = null;
		this.attempt = null;
		/** Peripheral being connected or connected. Any other one that connects is unwanted. */
		this.target = null;
		this.linked = false;
		this.writeChar = null;
		this.writeWithoutResponse = false;
		this.connectFailures = 0;

		noble.on("stateChange", (s) => this.#onAdapterState(s));
	}

	/** Scan and connect, retrying until `timeoutMs` has passed. */
	connect(timeoutMs) {
		if (this.linked) { this.log("connect: already connected"); return; }
		if (!(timeoutMs > 0)) { this.log("connect: ignored, no time left"); return; }
		this.wanted = true;
		this.deadline = Date.now() + timeoutMs;
		clearTimeout(this.deadlineTimer);
		this.deadlineTimer = setTimeout(() => {
			this.log("Connection attempt reached its deadline");
			this.release();
		}, timeoutMs);
		if (!this.attempt) this.#run();
	}

	/** Stop everything and let go of the treadmill. Resolves when the link is down (bounded wait). */
	release() {
		this.wanted = false;
		clearTimeout(this.deadlineTimer);
		this.deadlineTimer = null;

		const attempt = this.attempt;
		this.attempt = null;
		attempt?.stopScan(); // now, not when the abort unwinds: a new connect() may scan right away
		attempt?.abort();

		const p = this.target;
		this.#unlink();
		this.#setState("disconnected");
		return p ? this.#drop(p) : Promise.resolve();
	}

	async write(packet) {
		if (!this.writeChar) return;
		await this.writeChar.writeAsync(packet, this.writeWithoutResponse);
	}

	// --- Attempt ---

	/** Still wanted, still this attempt, and still in time. */
	#isLive(attempt) {
		return this.wanted && this.attempt === attempt && Date.now() < this.deadline;
	}

	async #run() {
		const attempt = { abort: () => {}, failPhase: () => {}, stopScan: () => {} };
		const aborted = new Promise((_, reject) => { attempt.abort = () => reject(new Error("Released")); });
		aborted.catch(() => {});
		this.attempt = attempt;

		while (this.#isLive(attempt)) {
			let found = null;
			try {
				this.#setState("scanning");
				found = await this.#scan(attempt, aborted);
				if (!this.#isLive(attempt)) break;
				this.log("Found treadmill:", found.advertisement.localName || found.uuid);
				this.#setState("connecting");
				await this.#open(found, attempt, aborted);
				return;
			} catch (err) {
				if (!this.#isLive(attempt)) break;
				if (found) {
					this.connectFailures++;
					this.log(`[ERROR] Connect failed (${this.connectFailures}/${this.timing.maxConnectFailures}):`, err.message);
					this.#unlink();
					this.#drop(found);
					// The treadmill is there but connecting keeps failing: CoreBluetooth is
					// wedged in this process and only a fresh one recovers.
					if (this.connectFailures >= this.timing.maxConnectFailures) {
						this.connectFailures = 0;
						if (this.hooks.onWedged?.()) { this.release(); return; }
					}
				} else {
					this.log("[ERROR] Scan error:", err.message);
				}
			}
			this.#setState("scanning");
			let retry;
			await Promise.race([new Promise((r) => { retry = setTimeout(r, this.timing.retryDelayMs); }), aborted]).catch(() => {});
			clearTimeout(retry);
		}
		// Out of time without the deadline timer having fired yet (e.g. after sleep)
		if (this.attempt === attempt) this.release();
	}

	async #scan(attempt, aborted) {
		const { noble } = this;
		let timer, onDiscover, onState;
		attempt.stopScan = () => {
			attempt.stopScan = () => {};
			clearTimeout(timer);
			noble.removeListener("discover", onDiscover);
			noble.removeListener("stateChange", onState);
			noble.stopScanning();
		};
		try {
			return await Promise.race([
				aborted,
				new Promise((resolve, reject) => {
					timer = setTimeout(() => reject(new Error("No treadmill found")), this.timing.scanTimeoutMs);
					onDiscover = (p) => { if (isTreadmill(p)) resolve(p); };
					const start = () => {
						if (!this.wanted || Date.now() >= this.deadline) return;
						this.log("Starting BLE scan...");
						noble.startScanning([], false);
					};
					// Also restarts a scan that was cut short by the adapter going off
					onState = (s) => { if (s === "poweredOn") start(); };
					noble.on("discover", onDiscover);
					noble.on("stateChange", onState);
					if (noble.state === "poweredOn") start();
				}),
			]);
		} finally {
			attempt.stopScan();
		}
	}

	async #open(p, attempt, aborted) {
		this.target = p;
		let timer;
		const failed = new Promise((_, reject) => {
			attempt.failPhase = reject;
			timer = setTimeout(() => reject(new Error("Connect timeout")), this.timing.connectTimeoutMs);
		});
		failed.catch(() => {});
		const step = (promise) => {
			promise.catch(() => {}); // it may settle after we stopped waiting
			return Promise.race([promise, failed, aborted]);
		};

		p.once("disconnect", () => {
			if (this.linked && this.target === p) this.#onLost("Peripheral disconnected");
			else if (this.attempt === attempt && this.target === p) attempt.failPhase(new Error("Disconnected while connecting"));
		});

		try {
			const connecting = p.connectAsync();
			connecting.then(() => {
				if (this.target !== p) {
					this.log("Connected after the attempt ended — disconnecting");
					this.#drop(p);
				}
			}, () => {});
			await step(connecting);
			const { characteristics } = await step(p.discoverAllServicesAndCharacteristicsAsync());
			const writeChar = findCharacteristic(characteristics, WRITE_CHAR_UUIDS);
			const notifyChar = findCharacteristic(characteristics, NOTIFY_CHAR_UUIDS);
			if (!writeChar || !notifyChar) throw new Error("FitShow characteristics not found");

			this.log("Write char:", writeChar.uuid, "properties:", JSON.stringify(writeChar.properties));
			this.log("Notify char:", notifyChar.uuid, "properties:", JSON.stringify(notifyChar.properties));
			this.writeWithoutResponse = writeChar.properties.includes("writeWithoutResponse");
			this.writeChar = writeChar;

			notifyChar.on("data", (data) => {
				if (this.target === p && this.writeChar === writeChar) this.hooks.onData?.(data);
			});
			await step(notifyChar.subscribeAsync());
			await step(Promise.resolve(this.hooks.onSetup?.()));
			if (!this.#isLive(attempt)) throw new Error("Released");
		} finally {
			clearTimeout(timer);
		}

		this.linked = true;
		this.attempt = null;
		this.connectFailures = 0;
		clearTimeout(this.deadlineTimer);
		this.deadlineTimer = null;
		this.#setState("connected");
		this.hooks.onLinked?.();
	}

	// --- Teardown ---

	/** The link went down without a release. Report it and stay down; the plugin decides. */
	#onLost(reason) {
		this.log(reason);
		this.wanted = false;
		this.#unlink();
		this.#setState("disconnected");
	}

	#unlink() {
		this.linked = false;
		this.target = null;
		this.writeChar = null;
		this.hooks.onUnlinked?.();
	}

	/** Disconnect a peripheral, or cancel its pending connection. */
	#drop(p) {
		return new Promise((resolve) => {
			const timer = setTimeout(done, this.timing.disconnectTimeoutMs);
			function done() {
				clearTimeout(timer);
				p.removeListener("disconnect", done);
				resolve();
			}
			p.once("disconnect", done);
			try {
				p.disconnect();
			} catch (err) {
				this.log("[ERROR] Disconnect failed:", err.message);
				done();
			}
		});
	}

	#onAdapterState(state) {
		this.log("Bluetooth adapter state:", state);
		// poweredOn needs nothing here: only a scan that is already waiting for it starts
		if (state === "poweredOn") return;
		if (this.linked) {
			const p = this.target;
			this.#onLost("Adapter unavailable — connection lost");
			this.#drop(p);
		} else {
			this.attempt?.failPhase(new Error("Adapter unavailable"));
		}
	}

	#setState(state) {
		if (state === this.state) return;
		this.log("State:", this.state, "->", state);
		this.state = state;
		this.hooks.onState?.(state);
	}
}
