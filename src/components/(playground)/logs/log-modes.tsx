"use client";

// SHIELD: log triage — the log stream's other views, beside Raw and Table:
//   Groups    the lines grouped by a field, with counts; a row drills down
//   Patterns  the existing patterns view (log-patterns.tsx), reused as is
//   Triage    which values set the error lines apart from the rest
// All three read the stream's own filter and time range, so switching views
// never changes what is selected. Drilling down (a group, a triage "+ filter",
// a pattern's "show these lines") changes the filter and goes back to the
// stream.

import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getUpdateFilter } from "@/selectors/filter";
import { useFilterBar } from "@/components/(playground)/filter-bar/filter-bar-context";
import { listRangeLabel } from "@/components/(playground)/observability/list-paging";
import { useIsAgentScoped } from "@/components/(playground)/agents/agent-scope-provider";
import type { ChartState } from "@/components/charts/chart-frame";
import { getDisplayTimeZone } from "@/utils/date";
import TriageView, { type ValueTarget } from "@/components/(playground)/triage/triage-view";
import { useModeQuery } from "@/components/(playground)/triage/use-mode-query";
import LogPatterns, { type LogPatternRow } from "./log-patterns";
import LogGroups from "./log-groups";
// SHIELD: AI Defense — new and bursting log patterns above the patterns list.
import NewPatterns from "./new-patterns";

export const LOG_MODE_IDS = ["groups", "patterns", "triage"] as const;
export type LogModeId = (typeof LOG_MODE_IDS)[number];
export type LogStreamExtraView = { id: string; label: string; render: () => React.ReactNode };

function PatternsMode({ body, onShow }: { body: Record<string, unknown> | null; onShow: (search: string) => void }) {
	const m = getMessage();
	const scopedToApp = useIsAgentScoped();
	const result = useModeQuery<{ patterns?: LogPatternRow[]; unsupported?: boolean }>("/api/telemetry/logs/patterns", body);
	const state: ChartState = result.data?.unsupported ? "unavailable" : result.state === "ready" ? "ready" : result.state === "error" ? "error" : "loading";
	return (
		<div className="flex flex-col gap-3">
			<NewPatterns onShow={onShow} />
			<LogPatterns
				patterns={Array.isArray(result.data?.patterns) ? result.data!.patterns! : []}
				state={state}
				error={result.error}
				onRetry={result.retry}
				period={listRangeLabel(body?.timeLimit as Parameters<typeof listRangeLabel>[0])}
				scope={scopedToApp ? m.LOG_EXPLORER_SCOPE_APP : m.LOG_EXPLORER_SCOPE_ALL}
				onShow={onShow}
			/>
		</div>
	);
}

/**
 * The view the stream shows and its extra views, for a stream whose request
 * body is `filter` (range, filters, environment; no paging).
 */
export function useLogModes(filter: Record<string, unknown> | null) {
	const m = getMessage();
	const bar = useFilterBar();
	const updateFilter = useRootStore(getUpdateFilter);
	// SHIELD: AI Defense — ?logView=patterns opens the patterns view (links from alerts and the AI Defense center).
	const params = useSearchParams();
	const [view, setView] = useState<string>(() => (params?.get("logView") === "patterns" ? "patterns" : "raw"));
	const body = useMemo(() => (filter ? { ...filter, timezone: getDisplayTimeZone() } : null), [filter]);

	const drill = useCallback(
		(target: ValueTarget) => {
			bar?.applyValue(target, "include");
			setView("raw");
		},
		[bar]
	);
	const showPattern = useCallback(
		(search: string) => {
			updateFilter("selectedConfig", { search });
			setView("raw");
		},
		[updateFilter]
	);

	const extraViews = useMemo<LogStreamExtraView[]>(
		() => [
			{ id: "groups", label: m.LOG_MODE_GROUPS, render: () => <LogGroups body={body} onDrill={bar ? drill : undefined} /> },
			{ id: "patterns", label: m.LOG_MODE_PATTERNS, render: () => <PatternsMode body={body} onShow={showPattern} /> },
			{
				id: "triage",
				label: m.LOG_MODE_TRIAGE,
				render: () => <TriageView signal="logs" body={body} onAddFilter={bar ? drill : undefined} countBody={bar?.countBody} />,
			},
		],
		[bar, body, drill, m, showPattern]
	);
	return { view, setView, extraViews };
}
