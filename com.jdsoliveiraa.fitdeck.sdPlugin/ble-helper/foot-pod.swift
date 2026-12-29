// Makes the Mac look like a Bluetooth foot pod (Running Speed and Cadence service), so a
// watch's own Treadmill activity uses the belt's speed. noble can only connect to devices,
// not be one, hence Swift.
//
// JSON lines, on stdin   {"open": true}  {"open": false}  {"speed": 5.5, "cadence": 115}
//                        (km/h, steps per minute)
// and on stdout          {"event": "watch", "connected": true}  {"event": "log", "message": "..."}
// Ends when stdin closes, so it never outlives the helper.
import CoreBluetooth
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ message: [String: Any]) {
	guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
	print(String(decoding: data, as: UTF8.self))
}
func log(_ message: String) { emit(["event": "log", "message": message]) }

final class FootPod: NSObject, CBPeripheralManagerDelegate {
	private let name = "FitDeck Pod"
	private let serviceId = CBUUID(string: "1814")
	private let measurement = CBMutableCharacteristic(
		type: CBUUID(string: "2A53"), properties: .notify, value: nil, permissions: .readable)
	private lazy var service: CBMutableService = {
		let s = CBMutableService(type: serviceId, primary: true)
		s.characteristics = [
			measurement,
			// RSC Feature: walking/running status supported
			CBMutableCharacteristic(type: CBUUID(string: "2A54"), properties: .read, value: Data([0b100, 0]), permissions: .readable),
			// Sensor Location: other
			CBMutableCharacteristic(type: CBUUID(string: "2A5D"), properties: .read, value: Data([0]), permissions: .readable),
		]
		return s
	}()
	private var isOpen = false
	private var watches = Set<UUID>()
	private var kmh = 0.0
	private var cadence: UInt8 = 0
	private var speedAt = Date.distantPast
	private var manager: CBPeripheralManager!

	override init() {
		super.init()
		manager = CBPeripheralManager(delegate: self, queue: .main)
		Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [self] _ in
			if !watches.isEmpty { _ = manager.updateValue(packet(), for: measurement, onSubscribedCentrals: nil) }
		}
	}

	func setSpeed(_ value: Double, cadence steps: Int) {
		kmh = value
		cadence = UInt8(clamping: (steps + 1) / 2)
		speedAt = Date()
	}

	func setOpen(_ open: Bool) {
		guard open != isOpen else { return }
		isOpen = open
		guard manager.state == .poweredOn else { return }
		if open { manager.add(service) } else {
			manager.stopAdvertising()
			manager.removeAllServices()
			forgetWatches()
			log("Hidden from the watch")
		}
	}

	/// Flags, speed in 1/256 m/s (UInt16 LE), strides (two steps) per minute: a Garmin
	/// shows twice this number. Without fresh data both are 0.
	private func packet() -> Data {
		let isFresh = Date().timeIntervalSince(speedAt) < 3
		let speed = isFresh ? kmh : 0
		let raw = UInt16(min(max(speed / 3.6 * 256, 0), 65535).rounded())
		return Data([speed >= 7 ? 0b100 : 0, UInt8(raw & 0xff), UInt8(raw >> 8), isFresh ? cadence : 0]) // bit 2: running, not walking
	}

	private func forgetWatches() {
		guard !watches.isEmpty else { return }
		watches.removeAll()
		emit(["event": "watch", "connected": false])
	}

	func peripheralManagerDidUpdateState(_ p: CBPeripheralManager) {
		log("Bluetooth state: \(p.state.rawValue)") // 3 = no permission, 4 = off, 5 = on
		guard p.state == .poweredOn else { return forgetWatches() }
		if isOpen {
			p.removeAllServices()
			p.add(service)
		}
	}

	func peripheralManager(_ p: CBPeripheralManager, didAdd s: CBService, error: Error?) {
		if let error { return log("Adding the service failed: \(error)") }
		guard isOpen else { return p.removeAllServices() }
		p.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [serviceId], CBAdvertisementDataLocalNameKey: name])
	}

	func peripheralManagerDidStartAdvertising(_ p: CBPeripheralManager, error: Error?) {
		log(error.map { "Advertising failed: \($0)" } ?? "Visible to the watch as \(name)")
	}

	func peripheralManager(_ p: CBPeripheralManager, central: CBCentral, didSubscribeTo c: CBCharacteristic) {
		watches.insert(central.identifier)
		if watches.count == 1 { emit(["event": "watch", "connected": true]) }
	}

	func peripheralManager(_ p: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom c: CBCharacteristic) {
		if watches.remove(central.identifier) != nil, watches.isEmpty { emit(["event": "watch", "connected": false]) }
	}
}

let pod = FootPod()
Thread.detachNewThread {
	while let line = readLine() {
		guard let order = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
		DispatchQueue.main.async {
			if let open = order["open"] as? Bool { pod.setOpen(open) }
			if let speed = order["speed"] as? Double { pod.setSpeed(speed, cadence: order["cadence"] as? Int ?? 0) }
		}
	}
	exit(0)
}
RunLoop.main.run()
