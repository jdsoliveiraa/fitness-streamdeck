/** A noble stand-in with one FitShow treadmill, controllable by the tests. */
const { EventEmitter } = require("node:events");

const packet = (payload) => Buffer.from([0x02, ...payload, payload.reduce((a, b) => a ^ b, 0), 0x03]);

class FakeCharacteristic extends EventEmitter {
	constructor(uuid, properties, onWrite) {
		super();
		Object.assign(this, { uuid, properties, onWrite });
	}
	async subscribeAsync() {}
	async writeAsync(buf) { this.onWrite?.(buf); }
}

class FakeTreadmill extends EventEmitter {
	constructor(noble) {
		super();
		this.noble = noble;
		this.uuid = "fake";
		this.advertisement = { localName: "FIT-TM-1234", serviceUuids: [] };
		this.linkUp = false;
		/** Hold connections back until finishConnect(). */
		this.manualConnect = false;
		this.connectCalls = 0;
		this.disconnectCalls = 0;
		// Belt
		this.code = 0;
		this.speed = 0;
		this.seconds = 0;
		this.commands = [];
	}
	connectAsync() {
		this.connectCalls++;
		// Like noble, every pending call settles on the next "connect" event
		const p = new Promise((resolve) => this.once("connect", resolve));
		if (!this.manualConnect) setImmediate(() => this.finishConnect());
		return p;
	}
	finishConnect() {
		this.linkUp = true;
		this.emit("connect");
	}
	/** Also what noble uses to cancel a pending connection. */
	disconnect() {
		this.disconnectCalls++;
		if (this.linkUp) setImmediate(() => this.dropLink());
	}
	dropLink() {
		if (!this.linkUp) return;
		this.linkUp = false;
		this.emit("disconnect");
	}
	async discoverAllServicesAndCharacteristicsAsync() {
		this.notify = new FakeCharacteristic("fff1", ["notify"]);
		const write = new FakeCharacteristic("fff2", ["write"], (buf) => this.onPacket(buf));
		return { characteristics: [this.notify, write] };
	}
	onPacket(buf) {
		const p = buf.subarray(1, -2);
		if (p[0] === 0x51) {
			const s = this.seconds;
			this.notify.emit("data", packet([0x51, this.code, this.speed * 10, 0, s & 255, s >> 8, 0, 0, 0, 0, 0, 0, 0]));
		} else if (p[0] === 0x53 && p[1] === 0x01) {
			this.commands.push("start");
			this.code = 3;
			this.speed = 1;
		} else if (p[0] === 0x53 && p[1] === 0x02) {
			this.commands.push(`speed ${p[2] / 10}`);
			this.speed = p[2] / 10;
		} else if (p[0] === 0x53 && p[1] === 0x03) {
			this.commands.push("stop");
			this.code = 0;
			this.speed = 0;
			this.seconds = 0;
		}
	}
}

class FakeNoble extends EventEmitter {
	constructor() {
		super();
		this.state = "poweredOn";
		this.scanning = false;
		this.scanCalls = 0;
		this.present = true;
		this.treadmill = new FakeTreadmill(this);
	}
	startScanning() {
		if (this.state !== "poweredOn") throw new Error("not poweredOn");
		this.scanning = true;
		this.scanCalls++;
		setImmediate(() => this.advertise());
	}
	/** The treadmill only advertises while nobody is connected to it. */
	advertise() {
		if (this.scanning && this.present && !this.treadmill.linkUp) this.emit("discover", this.treadmill);
	}
	stopScanning() { this.scanning = false; }
	setAdapter(state) {
		this.state = state;
		if (state !== "poweredOn") this.scanning = false;
		this.emit("stateChange", state);
	}
}

module.exports = { FakeNoble };
