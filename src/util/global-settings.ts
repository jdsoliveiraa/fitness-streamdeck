import streamDeck from "@elgato/streamdeck";
import type { FitDeckGlobalSettings, WorkoutPlan } from "../types";

let current: FitDeckGlobalSettings = {};

export function rememberGlobalSettings(settings: FitDeckGlobalSettings): void {
	current = settings;
}

/** Stream Deck replaces all global settings at once, so keep the ones that don't change. */
export function updateGlobalSettings(changes: { plans?: WorkoutPlan[]; footPod?: boolean }): Promise<void> {
	current = { ...current, ...changes } as FitDeckGlobalSettings;
	return streamDeck.settings.setGlobalSettings(current);
}
