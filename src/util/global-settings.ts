import streamDeck from "@elgato/streamdeck";
import type { CadenceProfile, FitDeckGlobalSettings, WorkoutPlan } from "../types";

let current: FitDeckGlobalSettings = {};

export function rememberGlobalSettings(settings: FitDeckGlobalSettings): void {
	current = settings;
}

export function cadenceSettings(): { profiles: CadenceProfile[]; selected?: CadenceProfile } {
	const profiles = current.cadenceProfiles ?? [];
	return { profiles, selected: profiles.find((p) => p.id === current.cadenceProfileId) };
}

/** Stream Deck replaces all global settings at once, so keep the ones that don't change. */
export function updateGlobalSettings(changes: {
	plans?: WorkoutPlan[];
	footPod?: boolean;
	cadenceProfiles?: CadenceProfile[];
	cadenceProfileId?: string;
}): Promise<void> {
	current = { ...current, ...changes } as FitDeckGlobalSettings;
	return streamDeck.settings.setGlobalSettings(current);
}
