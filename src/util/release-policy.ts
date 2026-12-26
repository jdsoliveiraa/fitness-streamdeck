/** When FitDeck lets go of the treadmill, which accepts one Bluetooth connection at a time. */
export const RELEASE_IDLE_MS = 60_000;
export const RELEASE_PAUSED_MS = 10 * 60_000;

/** IDLE, END, STOPPED, ERROR, SAFETY_STOP. Unknown codes don't count as stopped. */
const STOPPED_CODES = [0, 1, 4, 5, 6];

export function isBeltStopped(statusCode: number): boolean {
	return STOPPED_CODES.includes(statusCode);
}

export interface ReleaseInput {
	/** Status code reported by the treadmill itself, not the emulated PAUSED. */
	statusCode: number;
	/** Emulated pause (the treadmill sees a stopped belt). */
	paused: boolean;
	/** A start was sent and the belt hasn't reacted yet. */
	starting: boolean;
	workoutActive: boolean;
	/** Time since the last press or the last moving belt, whichever is later. */
	idleMs: number;
}

export function decideRelease(i: ReleaseInput): "keep" | "release" {
	if (!isBeltStopped(i.statusCode) || i.starting) return "keep";
	// Before the workout check: a workout left paused for too long ends too
	if (i.paused) return i.idleMs >= RELEASE_PAUSED_MS ? "release" : "keep";
	if (i.workoutActive) return "keep";
	return i.idleMs >= RELEASE_IDLE_MS ? "release" : "keep";
}
