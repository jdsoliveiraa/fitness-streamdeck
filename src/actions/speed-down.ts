import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { treadmillService } from "../services/treadmill-service";
import { connectForPress } from "../util/controls";
import { connectionLabel } from "../util/connection-label";
import type { SpeedSettings } from "../types";

@action({ UUID: "com.jdsoliveiraa.fitdeck.speed-down" })
export class SpeedDownAction extends SingletonAction<SpeedSettings> {
	private listening = false;

	private refresh = () => {
		const title = treadmillService.isConnected
			? `${treadmillService.currentSpeed.toFixed(1)}\nkm/h`
			: connectionLabel(treadmillService.connectionState);
		for (const action of this.actions) {
			if (action.isKey()) action.setTitle(title);
		}
	};

	override async onWillAppear(_ev: WillAppearEvent<SpeedSettings>): Promise<void> {
		if (!this.listening) {
			treadmillService.on("status", this.refresh);
			treadmillService.on("connection-change", this.refresh);
			this.listening = true;
		}
		treadmillService.ensureHelper();
		this.refresh();
	}

	override async onWillDisappear(_ev: WillDisappearEvent<SpeedSettings>): Promise<void> {
		if ([...this.actions].length === 0) {
			treadmillService.off("status", this.refresh);
			treadmillService.off("connection-change", this.refresh);
			this.listening = false;
		}
	}

	override async onKeyDown(ev: KeyDownEvent<SpeedSettings>): Promise<void> {
		if (!treadmillService.isConnected) {
			await connectForPress(ev.action);
			return;
		}
		treadmillService.touch();
		if (!treadmillService.isRunning) {
			if (ev.action.isKey()) ev.action.showAlert();
			return;
		}
		const step = ev.payload.settings.stepSize ?? 0.5;
		const newSpeed = Math.max(treadmillService.currentSpeed - step, treadmillService.minSpeed);
		await treadmillService.setSpeed(newSpeed);
	}
}
