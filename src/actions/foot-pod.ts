import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { treadmillService } from "../services/treadmill-service";
import { updateGlobalSettings } from "../util/global-settings";
import { renderFootPodKey } from "../util/svg-renderer";

const EVENTS = ["foot-pod-change", "connection-change"];

/** Turns the foot pod for a watch on or off. Never connects to the treadmill. */
@action({ UUID: "com.jdsoliveiraa.fitdeck.foot-pod" })
export class FootPodAction extends SingletonAction {
	private listening = false;

	private redraw = () => {
		const { footPodEnabled, watchConnected, isConnected } = treadmillService;
		const svg = renderFootPodKey(footPodEnabled, isConnected, watchConnected);
		for (const action of this.actions) {
			if (action.isKey()) action.setImage(svg);
		}
	};

	override async onWillAppear(_ev: WillAppearEvent): Promise<void> {
		if (!this.listening) {
			for (const event of EVENTS) treadmillService.on(event, this.redraw);
			this.listening = true;
		}
		treadmillService.ensureHelper();
		this.redraw();
	}

	override async onWillDisappear(_ev: WillDisappearEvent): Promise<void> {
		if ([...this.actions].length === 0) {
			for (const event of EVENTS) treadmillService.off(event, this.redraw);
			this.listening = false;
		}
	}

	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		// The watch would lose its speed in the middle of a run
		if (treadmillService.isConnected && (!treadmillService.isBeltStopped || treadmillService.isPaused)) {
			await ev.action.showAlert();
			return;
		}
		const footPod = !treadmillService.footPodEnabled;
		treadmillService.setFootPod(footPod);
		await updateGlobalSettings({ footPod });
	}
}
