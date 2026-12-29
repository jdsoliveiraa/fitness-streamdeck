import streamDeck, { action, SingletonAction, type KeyDownEvent, type SendToPluginEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { JsonObject, JsonValue } from "@elgato/utils";
import { treadmillService } from "../services/treadmill-service";
import { formatCadence, parseCadence } from "../util/cadence";
import { cadenceSettings, updateGlobalSettings } from "../util/global-settings";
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

	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, JsonObject>): Promise<void> {
		const msg = ev.payload as { action?: string; id?: string; name?: string; text?: string };
		const { profiles } = cadenceSettings();
		const others = profiles.filter((p) => p.id !== msg.id);
		let error: string | undefined;
		switch (msg.action) {
			case "getCadence":
				break;
			case "selectCadence":
				await updateGlobalSettings({ cadenceProfileId: msg.id ?? "" });
				break;
			case "saveCadence":
				try {
					const points = parseCadence(msg.text ?? "");
					const old = profiles.find((p) => p.id === msg.id);
					const saved = { id: old?.id ?? `cadence-${Date.now()}`, name: msg.name?.trim() || "My cadence", points };
					await updateGlobalSettings({
						cadenceProfiles: old ? profiles.map((p) => p === old ? saved : p) : [...profiles, saved],
						cadenceProfileId: saved.id,
					});
				} catch (err) {
					error = (err as Error).message;
				}
				break;
			case "deleteCadence":
				await updateGlobalSettings({ cadenceProfiles: others, cadenceProfileId: "" });
				break;
			default:
				return;
		}
		const now = cadenceSettings();
		if (!error && msg.action !== "getCadence") treadmillService.setCadence(now.selected?.points ?? []);
		await streamDeck.ui.sendToPropertyInspector({
			event: "cadence",
			profiles: now.profiles.map(({ id, name, points }) => ({ id, name, text: formatCadence(points) })),
			selected: now.selected?.id ?? "",
			...(error ? { error } : {}),
		});
	}
}
