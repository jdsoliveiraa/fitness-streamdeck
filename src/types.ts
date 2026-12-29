import type { JsonObject } from "@elgato/utils";

// --- Treadmill State ---

export interface TreadmillStatus {
	status: string;
	statusCode: number;
	speed: number;
	incline: number;
	elapsedSeconds: number;
	distance: number;
	calories: number;
	steps: number;
	heartRate: number;
}

/** Emulated pause phases: belt winding down, stopped, or restarting. */
export type PauseState = "pausing" | "paused" | "resuming";

export type ConnectionState = "disconnected" | "scanning" | "connecting" | "connected";

export interface TreadmillDeviceInfo {
	maxSpeed: number;
	minSpeed: number;
	maxIncline: number;
	minIncline: number;
}

// --- Workout Plans ---

export type GoalType = "time" | "distance" | "calories";

export interface WorkoutPlan {
	id: string;
	name: string;
	goalType: GoalType;
	goalValue: number;
	speed: number;
	incline: number;
	description: string;
	goalOnly?: boolean;
}

export interface WorkoutProgress {
	plan: WorkoutPlan;
	startedAt: number;
	initialCalories: number;
	initialDistance: number;
	initialSeconds: number;
	currentValue: number;
	targetValue: number;
	percentComplete: number;
	lastSessionCal: number;
	lastSessionDist: number;
	lastSessionSec: number;
	isComplete: boolean;
	isAborted: boolean;
	pauseState: PauseState | null;
}

// --- Action Settings ---

export interface StartStopSettings extends JsonObject {
	// no per-instance settings
}

export interface SpeedSettings extends JsonObject {
	stepSize?: number;
}

export interface StatusDisplaySettings extends JsonObject {
	viewMode?: number;
}

export interface WorkoutKeySettings extends JsonObject {
	selectedPlanId?: string;
}

export interface SpeedDialSettings extends JsonObject {
	stepSize?: number;
}

export interface WorkoutDialSettings extends JsonObject {
	selectedPlanIndex?: number;
}

export interface StatusDialSettings extends JsonObject {
	currentView?: number;
}

// --- Global Settings ---

export type FitDeckGlobalSettings = JsonObject & {
	plans?: WorkoutPlan[];
	/** Show the Mac to a watch as a foot pod. */
	footPod?: boolean;
	cadenceProfiles?: CadenceProfile[];
	/** The profile the foot pod uses. Without one it sends no cadence. */
	cadenceProfileId?: string;
};

/** km/h, steps per minute */
export type CadencePoint = [number, number];

export type CadenceProfile = {
	id: string;
	name: string;
	/** By ascending speed. */
	points: CadencePoint[];
};
