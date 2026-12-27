import streamDeck, { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent, type DidReceiveSettingsEvent, type SendToPluginEvent, type PropertyInspectorDidAppearEvent } from "@elgato/streamdeck";
import { treadmillService } from "../services/treadmill-service";
import { workoutManager } from "../services/workout-manager";
import { connectForPress } from "../util/controls";
import { renderWorkoutKey } from "../util/svg-renderer";
import type { WorkoutKeySettings, WorkoutPlan, WorkoutProgress, FitDeckGlobalSettings } from "../types";
import type { JsonValue } from "@elgato/utils";

function formatProgressLabel(w: WorkoutProgress): string {
	const fmt = (s: number) => {
		const m = Math.floor(s / 60).toString().padStart(2, "0");
		const sec = (s % 60).toString().padStart(2, "0");
		return `${m}:${sec}`;
	};
	switch (w.plan.goalType) {
		case "calories":
			return `${w.currentValue.toFixed(1)} / ${w.targetValue} cal`;
		case "distance":
			return `${w.currentValue.toFixed(3)} / ${w.targetValue} km`;
		case "time":
			return `${fmt(w.currentValue)} / ${fmt(w.targetValue)}`;
		default:
			return "";
	}
}

function sendPlansToPropertyInspector(plans: WorkoutPlan[]): Promise<void> {
	return streamDeck.ui.sendToPropertyInspector({ event: "plans", plans: plans.map((p) => ({ ...p })) });
}

@action({ UUID: "com.jdsoliveiraa.fitdeck.workout" })
export class WorkoutAction extends SingletonAction<WorkoutKeySettings> {
	private listening = false;
	/** Selected plan per visible key, so progress ticks don't need a settings round trip. */
	private selectedPlanIds = new Map<string, string | undefined>();
	/** Last image per visible key, to skip redundant updates. */
	private images = new Map<string, string>();

	/** Keys waiting for the treadmill to connect. */
	private connecting = new Set<string>();

	private renderHandler = () => this.renderAll();

	private completeHandler = (w: WorkoutProgress) => {
		this.renderAll(w);
		for (const action of this.actions) {
			if (action.isKey() && this.planFor(action.id)?.id === w.plan.id) action.showOk();
		}
	};

	private plansChangedHandler = () => {
		if (!workoutManager.isActive) this.renderAll();
	};

	override async onWillAppear(ev: WillAppearEvent<WorkoutKeySettings>): Promise<void> {
		if (!this.listening) {
			workoutManager.on("progress", this.renderHandler);
			workoutManager.on("complete", this.completeHandler);
			workoutManager.on("aborted", this.renderHandler);
			workoutManager.on("plans-changed", this.plansChangedHandler);
			this.listening = true;
		}
		treadmillService.ensureHelper();

		this.selectedPlanIds.set(ev.action.id, ev.payload.settings.selectedPlanId);
		this.images.delete(ev.action.id);
		if (ev.action.isKey()) this.renderKey(ev.action);
	}

	override async onWillDisappear(ev: WillDisappearEvent<WorkoutKeySettings>): Promise<void> {
		this.selectedPlanIds.delete(ev.action.id);
		this.images.delete(ev.action.id);
		if ([...this.actions].length === 0) {
			workoutManager.off("progress", this.renderHandler);
			workoutManager.off("complete", this.completeHandler);
			workoutManager.off("aborted", this.renderHandler);
			workoutManager.off("plans-changed", this.plansChangedHandler);
			this.listening = false;
		}
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<WorkoutKeySettings>): Promise<void> {
		this.selectedPlanIds.set(ev.action.id, ev.payload.settings.selectedPlanId);
		if (ev.action.isKey()) this.renderKey(ev.action);
	}

	override async onKeyDown(ev: KeyDownEvent<WorkoutKeySettings>): Promise<void> {
		this.selectedPlanIds.set(ev.action.id, ev.payload.settings.selectedPlanId);
		const plan = this.planFor(ev.action.id);

		if (workoutManager.isActive) {
			// Only the key that shows the running workout may stop it
			if (plan?.id !== workoutManager.progress?.plan.id) return;
			// Reconnecting after a drop: a stop can't reach the belt, so don't pretend it did
			if (treadmillService.isConnected) await workoutManager.abortWorkout();
			else if (ev.action.isKey()) ev.action.showAlert();
			return;
		}

		if (!treadmillService.isConnected && !(await this.connect(ev.action))) return;

		if (plan) await workoutManager.startWorkout(plan);
	}

	private async connect(action: KeyDownEvent<WorkoutKeySettings>["action"]): Promise<boolean> {
		// A second press cancels; the first one's call cleans up
		if (this.connecting.has(action.id)) return connectForPress(action);
		this.connecting.add(action.id);
		try {
			const connected = connectForPress(action);
			this.renderKey(action);
			return await connected;
		} finally {
			this.connecting.delete(action.id);
			this.renderKey(action);
		}
	}

	override async onPropertyInspectorDidAppear(_ev: PropertyInspectorDidAppearEvent<WorkoutKeySettings>): Promise<void> {
		await sendPlansToPropertyInspector(workoutManager.plans);
	}

	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, WorkoutKeySettings>): Promise<void> {
		const msg = ev.payload as Record<string, any>;
		let plans: typeof workoutManager.plans;

		switch (msg.action) {
			case "getPlans":
				await sendPlansToPropertyInspector(workoutManager.plans);
				break;
			case "savePlan":
				plans = workoutManager.savePlan(msg.plan);
				await streamDeck.settings.setGlobalSettings({ plans } as FitDeckGlobalSettings);
				await sendPlansToPropertyInspector(plans);
				break;
			case "deletePlan":
				plans = workoutManager.deletePlan(msg.planId);
				await streamDeck.settings.setGlobalSettings({ plans } as FitDeckGlobalSettings);
				await sendPlansToPropertyInspector(plans);
				break;
			case "resetPlans":
				plans = workoutManager.resetPlans();
				await streamDeck.settings.setGlobalSettings({ plans } as FitDeckGlobalSettings);
				await sendPlansToPropertyInspector(plans);
				break;
		}
	}

	/** The key's selected plan, falling back to the first plan. */
	private planFor(actionId: string): WorkoutPlan | undefined {
		const plans = workoutManager.plans;
		return plans.find((p) => p.id === this.selectedPlanIds.get(actionId)) ?? plans[0];
	}

	private renderAll(completed?: WorkoutProgress): void {
		for (const action of this.actions) {
			if (action.isKey()) this.renderKey(action, completed);
		}
	}

	/** Progress (or the completion screen) on keys whose plan is the workout's; the plan itself on the rest. */
	private renderKey(action: { id: string; setImage(svg: string): Promise<void> }, completed?: WorkoutProgress): void {
		const plan = this.planFor(action.id);
		if (!plan) return;

		const active = workoutManager.isActive ? workoutManager.progress : null;
		const w = completed ?? active;
		const svg = w && w.plan.id === plan.id
			? renderWorkoutKey(w.plan.name, w.percentComplete, formatProgressLabel(w), !completed, !!completed, w.pauseState)
			: renderWorkoutKey(plan.name, 0, this.connecting.has(action.id) ? "Connecting..." : plan.description, false, false, null, active !== null);

		if (this.images.get(action.id) === svg) return;
		this.images.set(action.id, svg);
		action.setImage(svg);
	}
}
