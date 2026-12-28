/** When FitDeck lets go of the treadmill, which accepts one Bluetooth connection at a time. */
export const RELEASE_IDLE_MS = 60_000;
export const RELEASE_PAUSED_MS = 10 * 60_000;
/** With the foot pod on, there is time to pair a watch, set up a run or take a break. */
export const RELEASE_FOOT_POD_MS = 10 * 60_000;

/** IDLE, END, STOPPED, ERROR, SAFETY_STOP. Unknown codes don't count as stopped. */
const STOPPED_CODES = [0, 1, 4, 5, 6];

/** The treadmill reports STOPPED as soon as it starts slowing down, so the speed has to be 0 too. */
export function isBeltStopped(belt: { statusCode: number; speed: number }): boolean {
	return STOPPED_CODES.includes(belt.statusCode) && belt.speed === 0;
}

export interface ReleaseInput {
	/** Status code reported by the treadmill itself, not the emulated PAUSED. */
	statusCode: number;
	speed: number;
	/** Emulated pause (the treadmill sees a stopped belt). */
	paused: boolean;
	/** A start was sent and the belt hasn't reacted yet. */
	starting: boolean;
	workoutActive: boolean;
	/** The foot pod for a watch is on. */
	footPod: boolean;
	/** Time since the last press or the last moving belt, whichever is later. */
	idleMs: number;
}

export function decideRelease(i: ReleaseInput): "keep" | "release" {
	if (!isBeltStopped(i) || i.starting) return "keep";
	// Before the workout check: a workout left paused for too long ends too
	if (i.paused) return i.idleMs >= RELEASE_PAUSED_MS ? "release" : "keep";
	if (i.workoutActive) return "keep";
	return i.idleMs >= (i.footPod ? RELEASE_FOOT_POD_MS : RELEASE_IDLE_MS) ? "release" : "keep";
}
