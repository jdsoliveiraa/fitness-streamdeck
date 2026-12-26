import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { treadmillService } from "../services/treadmill-service";
import { connectForPress } from "../util/controls";
import { renderStatusKey } from "../util/svg-renderer";
import type { StatusDisplaySettings, TreadmillStatus, ConnectionState } from "../types";

@action({ UUID: "com.jdsoliveiraa.fitdeck.status-display" })
export class StatusDisplayAction extends SingletonAction<StatusDisplaySettings> {
	private listening = false;

	private statusHandler = (_status: TreadmillStatus) => {
		this.updateAllKeys();
	};

	private connectionHandler = (_state: ConnectionState) => {
		this.updateAllKeys();
	};

	private updateAllKeys(): void {
		const svg = renderStatusKey(treadmillService.lastStatus, treadmillService.connectionState);
		for (const action of this.actions) {
			if (action.isKey()) {
				action.setImage(svg);
			}
		}
	}

	override async onWillAppear(_ev: WillAppearEvent<StatusDisplaySettings>): Promise<void> {
		if (!this.listening) {
			treadmillService.on("status", this.statusHandler);
			treadmillService.on("connection-change", this.connectionHandler);
			this.listening = true;
		}
		treadmillService.ensureHelper();
		this.updateAllKeys();
	}

	override async onWillDisappear(_ev: WillDisappearEvent<StatusDisplaySettings>): Promise<void> {
		if ([...this.actions].length === 0) {
			treadmillService.off("status", this.statusHandler);
			treadmillService.off("connection-change", this.connectionHandler);
			this.listening = false;
		}
	}

	override async onKeyDown(ev: KeyDownEvent<StatusDisplaySettings>): Promise<void> {
		if (!treadmillService.isConnected) {
			await connectForPress(ev.action);
		} else if (!treadmillService.releaseIfIdle()) {
			treadmillService.touch();
		}
	}
}
