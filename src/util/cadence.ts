import type { CadencePoint } from "../types";

/** Reads "5:110, 6:120" (km/h:steps per minute; "5,5" works too). Throws with a message for the user. */
export function parseCadence(text: string): CadencePoint[] {
	const pair = /(\d+(?:[.,]\d+)?)\s*:\s*(\d+)/g;
	if (text.replace(pair, "").replace(/[\s,;]/g, "")) throw new Error("Write it as speed:steps, such as 5:110, 6:120");
	const points = [...text.matchAll(pair)]
		.map(([, speed, steps]): CadencePoint => [parseFloat(speed.replace(",", ".")), parseInt(steps, 10)])
		.sort((a, b) => a[0] - b[0]);
	if (!points.length) throw new Error("Add at least one speed, such as 5:110");
	for (const [i, [speed, steps]] of points.entries()) {
		if (speed <= 0 || speed > 25) throw new Error(`${speed} km/h is out of range`);
		if (steps < 30 || steps > 255) throw new Error(`${steps} steps/min is out of range (30 to 255)`);
		if (points[i - 1]?.[0] === speed) throw new Error(`${speed} km/h is there twice`);
	}
	return points;
}

export function formatCadence(points: CadencePoint[]): string {
	return points.map(([speed, steps]) => `${speed}:${steps}`).join(", ");
}
