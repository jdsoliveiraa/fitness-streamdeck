/**
 * WorkoutManager — tracks goal-based workouts and auto-stops when complete.
 *
 * Ports the goal workout logic from poc/control.js to a reusable service
 * that Stream Deck actions can subscribe to.
 */
import { EventEmitter } from "events";
import { treadmillService, pauseStateOf } from "./treadmill-service";
import type { WorkoutPlan, WorkoutProgress, TreadmillStatus, FitDeckGlobalSettings } from "../types";

export const DEFAULT_PLANS: WorkoutPlan[] = [
	{ id: "quick-walk", name: "Quick Walk", goalType: "time", goalValue: 10, speed: 3.5, incline: 0, description: "10 min at 3.5 km/h" },
	{ id: "brisk-walk", name: "Brisk Walk", goalType: "time", goalValue: 20, speed: 5.0, incline: 0, description: "20 min at 5.0 km/h" },
	{ id: "fat-burn", name: "Fat Burn", goalType: "time", goalValue: 30, speed: 4.5, incline: 2, description: "30 min at 4.5 km/h, 2%" },
	{ id: "5k-run", name: "5K Run", goalType: "distance", goalValue: 5.0, speed: 8.0, incline: 0, description: "5 km at 8.0 km/h" },
	{ id: "100-cal-burn", name: "100 Cal Burn", goalType: "calories", goalValue: 100, speed: 5.5, incline: 0, description: "100 cal at 5.5 km/h" },
];

export function generateDescription(plan: WorkoutPlan): string {
	const unit = plan.goalType === "time" ? "min" : plan.goalType === "distance" ? "km" : "cal";
	if (plan.goalOnly) {
		return `${plan.goalValue} ${unit} goal`;
	}
	let desc = `${plan.goalValue} ${unit} at ${plan.speed} km/h`;
	if (plan.incline > 0) desc += `, ${plan.incline}%`;
	return desc;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WorkoutManager extends EventEmitter {
	activeWorkout: WorkoutProgress | null = null;
	private statusHandler: ((status: TreadmillStatus) => void) | null = null;
	private _plans: WorkoutPlan[] | null = null;
	private starting = false;

	constructor() {
		super();
		treadmillService.isWorkoutActive = () => this.isActive;
		// The treadmill was released or lost for good, so there is nothing left to track or stop
		treadmillService.on("released", () => {
			if (!this.activeWorkout || !this.isActive) return;
			this.activeWorkout.isAborted = true;
			this.cleanup();
			this.emit("aborted", this.activeWorkout);
		});
	}

	get plans(): WorkoutPlan[] {
		return this._plans ?? DEFAULT_PLANS;
	}

	loadPlans(globalSettings: FitDeckGlobalSettings): void {
		// Plans saved while the settings panel's dropdown was empty were stored with a blank id
		const plans = globalSettings.plans?.map((p) => (p.id ? p : { ...p, id: "custom-recovered" }));
		this._plans = plans?.length ? plans : null;
		this.emit("plans-changed", this.plans);
	}

	savePlan(plan: WorkoutPlan): WorkoutPlan[] {
		if (!plan.id) plan.id = `custom-${Date.now()}`;
		const list = [...this.plans];
		const idx = list.findIndex((p) => p.id === plan.id);
		plan.description = generateDescription(plan);
		if (idx >= 0) list[idx] = plan;
		else list.push(plan);
		this._plans = list;
		this.emit("plans-changed", this.plans);
		return this.plans;
	}

	deletePlan(planId: string): WorkoutPlan[] {
		const list = this.plans.filter((p) => p.id !== planId);
		this._plans = list.length ? list : null;
		this.emit("plans-changed", this.plans);
		return this.plans;
	}

	resetPlans(): WorkoutPlan[] {
		this._plans = null;
		this.emit("plans-changed", this.plans);
		return this.plans;
	}

	get isActive(): boolean {
		return this.activeWorkout !== null && !this.activeWorkout.isComplete && !this.activeWorkout.isAborted;
	}

	get progress(): WorkoutProgress | null {
		return this.activeWorkout;
	}

	async startWorkout(plan: WorkoutPlan): Promise<void> {
		if (this.isActive || this.starting) return;
		// Two presses can wait for the same connection; only the first may start a workout
		this.starting = true;
		try {
			await this.runStart(plan);
		} finally {
			this.starting = false;
		}
	}

	private async runStart(plan: WorkoutPlan): Promise<void> {
		let initial: TreadmillStatus;
		try {
			// Wait for a status to capture baseline
			initial = await treadmillService.waitForStatus();
		} catch {
			// Timeout — BLE helper is not sending status updates
			return;
		}

		const targetValue = plan.goalType === "time" ? Math.round(plan.goalValue * 60) : plan.goalValue;

		const workout: WorkoutProgress = this.activeWorkout = {
			plan,
			startedAt: Date.now(),
			initialCalories: initial.calories ?? 0,
			initialDistance: initial.distance ?? 0,
			initialSeconds: initial.elapsedSeconds ?? 0,
			currentValue: 0,
			targetValue,
			percentComplete: 0,
			lastSessionCal: 0,
			lastSessionDist: 0,
			lastSessionSec: 0,
			isComplete: false,
			isAborted: false,
			pauseState: null,
		};

		this.emit("progress", this.activeWorkout);

		// Start treadmill if not already running. Plans set their own speed, so don't
		// restore a pre-pause speed over it.
		if (initial.statusCode !== 3) {
			await treadmillService.start({ restoreSpeed: !!plan.goalOnly });
			try {
				await treadmillService.waitForStatus((s) => s.statusCode === 3);
			} catch {
				// Timeout waiting for RUNNING state — abort
				if (workout.isAborted) return;
				workout.isAborted = true;
				this.emit("aborted", workout);
				return;
			}
			await sleep(500);
			if (workout.isAborted) return;
		}

		// Set speed — goal-only plans let the user control speed manually
		if (!plan.goalOnly) {
			await sleep(500);
			if (workout.isAborted) return;
			if (plan.incline > 0) {
				await treadmillService.setSpeedAndIncline(plan.speed, plan.incline);
			} else {
				await treadmillService.setSpeed(plan.speed);
			}
		}

		// Start monitoring
		this.statusHandler = (status: TreadmillStatus) => this.onStatus(status);
		treadmillService.on("status", this.statusHandler);
	}

	async abortWorkout(): Promise<void> {
		if (!this.activeWorkout || this.activeWorkout.isComplete) return;

		this.activeWorkout.isAborted = true;
		this.cleanup();
		await treadmillService.stop();
		this.emit("aborted", this.activeWorkout);
	}

	private onStatus(status: TreadmillStatus): void {
		if (!this.activeWorkout || this.activeWorkout.isComplete || this.activeWorkout.isAborted) return;

		const w = this.activeWorkout;

		// A real stop (not an emulated pause, which reports PAUSED) ends the workout
		if (status.statusCode === 0 || status.statusCode === 1 || status.statusCode === 4) {
			w.isAborted = true;
			this.cleanup();
			this.emit("aborted", w);
			return;
		}

		const pauseState = pauseStateOf(status);
		if (pauseState !== w.pauseState) {
			w.pauseState = pauseState;
			this.emit("progress", w);
		}

		// Only track progress while RUNNING
		if (status.statusCode !== 3) return;

		const sessionCal = (status.calories ?? 0) - w.initialCalories;
		const sessionDist = (status.distance ?? 0) - w.initialDistance;
		const sessionSec = (status.elapsedSeconds ?? 0) - w.initialSeconds;

		// Track last good values (treadmill resets on stop)
		w.lastSessionCal = sessionCal;
		w.lastSessionDist = sessionDist;
		w.lastSessionSec = sessionSec;

		switch (w.plan.goalType) {
			case "calories":
				w.currentValue = sessionCal;
				break;
			case "distance":
				w.currentValue = sessionDist;
				break;
			case "time":
				w.currentValue = sessionSec;
				break;
		}

		w.percentComplete = Math.min((w.currentValue / w.targetValue) * 100, 100);
		this.emit("progress", w);

		// Goal reached
		if (w.currentValue >= w.targetValue) {
			w.isComplete = true;
			w.percentComplete = 100;
			this.cleanup();
			treadmillService.stop();
			this.emit("complete", w);
		}
	}

	private cleanup(): void {
		if (this.statusHandler) {
			treadmillService.off("status", this.statusHandler);
			this.statusHandler = null;
		}
	}
}

export const workoutManager = new WorkoutManager();
