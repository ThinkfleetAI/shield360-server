import type { ListSpec } from "@/lib/query-dashboards/definition";

// SHIELD: logs and traces list panels — the request each list sends to the
// existing Engineering reads (POST /api/telemetry/logs, POST
// /api/telemetry/trace), so a panel shows exactly what the explorers would
// for the same filters, under the same permission and module checks. Pure.

export const LIST_ENDPOINTS = { logs: "/api/telemetry/logs", traces: "/api/telemetry/trace" } as const;

export function listRequest(kind: "logs" | "traces", spec: ListSpec, window: { start: number; end: number }) {
	const timeLimit = { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), type: "CUSTOM" };
	const base = { timeLimit, limit: spec.limit, offset: 0, sorting: { type: "Timestamp", direction: "desc" } };
	if (kind === "logs") {
		return {
			...base,
			selectedConfig: {
				...(spec.service ? { serviceNames: [spec.service] } : {}),
				...(spec.severities.length ? { severities: spec.severities } : {}),
				...(spec.search ? { search: spec.search } : {}),
			},
		};
	}
	return {
		...base,
		selectedConfig: {
			...(spec.service ? { serviceNames: [spec.service] } : {}),
			statuses: spec.status === "any" ? ["ok", "error"] : [spec.status],
		},
	};
}

export type ListRow = { key: string; at: string; service: string; primary: string; secondary: string; tone: "error" | "warning" | null };

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** The rows a list answer holds, in the panel's own shape. */
export function listRows(kind: "logs" | "traces", records: unknown): ListRow[] {
	if (!Array.isArray(records)) return [];
	return records.slice(0, 100).map((raw, i) => {
		const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
		if (kind === "logs") {
			const sev = str(r.SeverityText).toUpperCase();
			return {
				key: str(r.rowId) || `${i}`,
				at: str(r.Timestamp),
				service: str(r.ServiceName),
				primary: str(r.Body).slice(0, 500),
				secondary: sev,
				tone: sev.startsWith("ERR") || sev.startsWith("FATAL") ? "error" : sev.startsWith("WARN") ? "warning" : null,
			};
		}
		const ns = Number(r.Duration);
		const status = str(r.StatusCode);
		return {
			key: str(r.SpanId) || `${i}`,
			at: str(r.Timestamp),
			service: str(r.ServiceName),
			primary: str(r.SpanName),
			secondary: Number.isFinite(ns) ? `${(ns / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })} ms` : "",
			tone: /error/i.test(status) ? "error" : null,
		};
	});
}

/** SHIELD: text panels — only web and mail links survive; anything else (javascript:, data:, relative paths) is dropped. */
export function safeMarkdownUrl(url: string): string {
	const u = url.trim();
	return /^(https?:\/\/|mailto:)/i.test(u) && !/[\u0000-\u001f\s]/.test(u) ? u : "";
}
