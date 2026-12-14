import { stripFilterParams } from "@/helpers/client/filter-persistence";
import type { WorkspaceHref } from "@/lib/workspaces/routes";
import type {
	CustomFilter,
	FilterConfig,
} from "@/types/store/filter";

// Links out of a call graph node. Browser-safe: no server modules here.

export type NodeLinkTarget = { name: string; kind: "span" | "tool" };

export type NodeLinkTimeLimit = {
	type?: string;
	start?: Date | string;
	end?: Date | string;
};

/** Must match the separator TracesFilter uses for `cf` params. */
const CF_SEP = "|";
const TOOL_ATTRIBUTE = "gen_ai.tool.name";

function iso(value: Date | string | undefined): string | null {
	if (!value) return null;
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The trace detail page for one span, in the format the Monitoring list uses. */
export function traceDetailHref(spanId: string, from: string, inWorkspace: WorkspaceHref = (href) => href): string | null {
	// SHIELD: workspace isolation — Engineering's trace page, through the caller's gate (Security's explorer in Security).
	return inWorkspace(`/telemetry/traces/${spanId}?from=${encodeURIComponent(from)}`);
}

/**
 * The agent page's Monitoring tab, filtered to the spans behind a node.
 *
 * A span node filters on `spanNames`; a tool node on the tool name recorded
 * on the span, since tools are attributes rather than spans. The current time
 * range travels with the link, and any other filters are dropped so the list
 * shows exactly this node.
 */
export function buildMonitoringHref({
	pathname,
	search,
	node,
	timeLimit,
}: {
	pathname: string;
	search: string;
	node: NodeLinkTarget;
	timeLimit: NodeLinkTimeLimit;
}): string {
	const params = new URLSearchParams(search);
	stripFilterParams(params);
	params.delete("selected");
	params.delete("traceId");
	params.set("tab", "monitoring");

	if (timeLimit.type) params.set("tr", timeLimit.type);
	if (timeLimit.type === "CUSTOM") {
		const ts = iso(timeLimit.start);
		const te = iso(timeLimit.end);
		if (ts && te) {
			params.set("ts", ts);
			params.set("te", te);
		}
	}

	if (node.kind === "tool") {
		params.append("cf", ["SpanAttributes", TOOL_ATTRIBUTE, node.name].join(CF_SEP));
	} else if (node.name.includes(",")) {
		// `spanNames` is comma-separated; a name containing a comma matches
		// exactly through the SpanName column filter instead.
		params.append("cf", ["Field", "SpanName", node.name].join(CF_SEP));
	} else {
		params.set("spanNames", node.name);
	}
	return `${pathname}?${params.toString()}`;
}

/**
 * The node filter a Monitoring link carries, read back from the URL.
 *
 * The Monitoring list resets its filters when it mounts, after the filter bar
 * has read the URL, so the tab re-applies these once it is mounted.
 */
export function linkedMonitoringFilter(
	params: URLSearchParams
): Partial<FilterConfig> | null {
	const config: Partial<FilterConfig> = {};
	const spanNames = (params.get("spanNames") || "")
		.split(",")
		.filter(Boolean);
	if (spanNames.length) config.spanNames = spanNames;
	const customFilters: CustomFilter[] = params
		.getAll("cf")
		.map((raw) => {
			const [attributeType, key, ...rest] = raw.split(CF_SEP);
			return {
				attributeType: (attributeType || "SpanAttributes") as CustomFilter["attributeType"],
				key: key || "",
				value: rest.join(CF_SEP),
			};
		})
		.filter((f) => f.key && f.value);
	if (customFilters.length) config.customFilters = customFilters;
	return Object.keys(config).length ? config : null;
}

export function formatNodeLatency(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0ms";
	if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
	if (ms >= 1) return `${Math.round(ms)}ms`;
	return `${ms.toFixed(2)}ms`;
}

export function formatNodeCost(cost: number): string {
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: 2,
		maximumFractionDigits: cost > 0 && cost < 1 ? 4 : 2,
	}).format(Number.isFinite(cost) ? cost : 0);
}
