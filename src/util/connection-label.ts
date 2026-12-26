import type { ConnectionState } from "../types";

export function connectionLabel(state: ConnectionState): string {
	switch (state) {
		case "connected": return "Waiting...";
		case "disconnected": return "Offline";
		default: return "Connecting...";
	}
}
