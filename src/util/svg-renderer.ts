import type { TreadmillStatus, ConnectionState, PauseState } from "../types";
import { connectionLabel } from "./connection-label";
import { pauseLabel, PAUSE_COLOR, STOP_COLOR } from "./pause-label";

function formatTime(seconds: number): string {
	const m = Math.floor(seconds / 60).toString().padStart(2, "0");
	const s = (seconds % 60).toString().padStart(2, "0");
	return `${m}:${s}`;
}

function escapeXml(str: string): string {
	return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderStatusKey(status: TreadmillStatus | null, connectionState: ConnectionState): string {
	if (connectionState !== "connected" || !status) {
		const label = connectionLabel(connectionState);
		return `data:image/svg+xml,${encodeURIComponent(`
			<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144">
				<rect width="144" height="144" fill="#1a1a2e" rx="12"/>
				<text x="72" y="76" text-anchor="middle" fill="#666" font-family="Arial" font-size="14" font-weight="bold">${escapeXml(label)}</text>
			</svg>
		`)}`;
	}

	const speed = status.speed.toFixed(1);
	const dist = status.distance < 1 ? `${(status.distance * 1000).toFixed(0)}m` : `${status.distance.toFixed(2)}km`;
	const time = formatTime(status.elapsedSeconds);
	const cal = status.calories.toFixed(1);
	const isPauseFlow = status.statusCode === 10 || status.status === "RESUMING";
	const stateColor = status.statusCode === 3 ? "#00cc66" : status.statusCode === 2 || isPauseFlow ? PAUSE_COLOR : "#666666";

	return `data:image/svg+xml,${encodeURIComponent(`
		<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144">
			<rect width="144" height="144" fill="#1a1a2e" rx="12"/>
			<circle cx="72" cy="8" r="4" fill="${stateColor}"/>
			<text x="72" y="48" text-anchor="middle" fill="#ffffff" font-family="Arial" font-size="28" font-weight="bold">${speed}</text>
			<text x="72" y="62" text-anchor="middle" fill="#888" font-family="Arial" font-size="10">km/h</text>
			<line x1="20" y1="72" x2="124" y2="72" stroke="#333" stroke-width="1"/>
			<text x="36" y="92" text-anchor="middle" fill="#aaa" font-family="Arial" font-size="12">${escapeXml(time)}</text>
			<text x="108" y="92" text-anchor="middle" fill="#aaa" font-family="Arial" font-size="12">${escapeXml(dist)}</text>
			<text x="72" y="116" text-anchor="middle" fill="#ff9900" font-family="Arial" font-size="14" font-weight="bold">${cal} cal</text>
			<text x="72" y="136" text-anchor="middle" fill="${isPauseFlow ? PAUSE_COLOR : "#555"}" font-family="Arial" font-size="9" font-weight="${isPauseFlow ? "bold" : "normal"}">${escapeXml(status.status)}</text>
		</svg>
	`)}`;
}

export function renderWorkoutKey(
	planName: string,
	percentComplete: number,
	progressLabel: string,
	isActive: boolean,
	isComplete: boolean,
	pauseState: PauseState | null = null,
	/** Another workout is running, so this key can't start one. */
	isBlocked = false,
): string {
	const barWidth = Math.round((percentComplete / 100) * 104);
	const barColor = isComplete ? "#00cc66" : "#ff9900";
	const label = isComplete ? "DONE!" : isActive ? `${Math.round(percentComplete)}%` : planName;

	return `data:image/svg+xml,${encodeURIComponent(`
		<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144">
			<rect width="144" height="144" fill="#1a1a2e" rx="12"/>
			<text x="72" y="40" text-anchor="middle" fill="#ffffff" font-family="Arial" font-size="13" font-weight="bold">${escapeXml(label)}</text>
			<rect x="20" y="54" width="104" height="10" rx="5" fill="#333"/>
			<rect x="20" y="54" width="${barWidth}" height="10" rx="5" fill="${barColor}"/>
			<text x="72" y="84" text-anchor="middle" fill="#aaa" font-family="Arial" font-size="11">${escapeXml(progressLabel)}</text>
			<text x="72" y="110" text-anchor="middle" fill="${pauseState ? PAUSE_COLOR : isActive ? '#00cc66' : '#666'}" font-family="Arial" font-size="10" font-weight="${pauseState ? 'bold' : 'normal'}">${pauseState ? pauseLabel(pauseState) : isActive ? 'TAP TO STOP' : isBlocked ? '' : 'TAP TO START'}</text>
		</svg>
	`)}`;
}

/** Start/Stop key while held: a ring fills over the hold time around a stop square. */
export function renderHoldKey(pct: number): string {
	const r = 52;
	const circumference = 2 * Math.PI * r;
	const dash = (Math.min(pct, 100) / 100) * circumference;
	return `data:image/svg+xml,${encodeURIComponent(`
		<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144">
			<rect width="144" height="144" fill="#1a1a2e" rx="12"/>
			<circle cx="72" cy="64" r="${r}" fill="none" stroke="#333" stroke-width="8"/>
			<circle cx="72" cy="64" r="${r}" fill="none" stroke="${STOP_COLOR}" stroke-width="8" stroke-linecap="round"
				stroke-dasharray="${dash.toFixed(1)} ${circumference.toFixed(1)}" transform="rotate(-90 72 64)"/>
			<rect x="56" y="48" width="32" height="32" rx="4" fill="${STOP_COLOR}"/>
			<text x="72" y="136" text-anchor="middle" fill="#fff" font-family="Arial" font-size="13" font-weight="bold">HOLD TO STOP</text>
		</svg>
	`)}`;
}

export function renderFootPodKey(enabled: boolean, treadmillConnected: boolean, watchConnected: boolean): string {
	const color = watchConnected ? "#00cc66" : enabled ? "#ff9900" : "#666";
	const detail = !enabled ? "" : watchConnected ? "WATCH CONNECTED" : treadmillConnected ? "WAITING FOR WATCH" : "READY";
	return `data:image/svg+xml,${encodeURIComponent(`
		<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144">
			<rect width="144" height="144" fill="#1a1a2e" rx="12"/>
			<path d="M60 28 L63 12 H81 L84 28 M60 64 L63 80 H81 L84 64" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round"/>
			<circle cx="72" cy="46" r="21" fill="none" stroke="${color}" stroke-width="5"/>
			<text x="72" y="105" text-anchor="middle" fill="#fff" font-family="Arial" font-size="16" font-weight="bold">POD ${enabled ? "ON" : "OFF"}</text>
			<text x="72" y="128" text-anchor="middle" fill="${color}" font-family="Arial" font-size="11" font-weight="bold">${detail}</text>
		</svg>
	`)}`;
}
