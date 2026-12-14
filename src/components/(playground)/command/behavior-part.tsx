"use client";

/**
 * SHIELD: Command — the behavior engine's panel: active findings across the
 * projects the caller may read (/api/command/behavior), worst first, narrowed
 * to the chosen app and severity here. Each opens the Behavior tab in its own
 * project and environment.
 */

import { ScanEye } from "lucide-react";
import { Panel } from "@/components/(playground)/compliance/parts";
import { BehaviorSeverityBadge } from "@/components/(playground)/behavior/behavior-page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { findingSummary, findingTitle } from "@/lib/behavior/describe";
import type { CommandBehavior, CommandBehaviorItem } from "@/lib/behavior/shared";
import { ALL_APPS, appKey, meetsSeverity, type CommandFilters } from "@/lib/command/view";
import { useCommandPoll } from "./use-command-poll";

const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const LINK = "text-left font-medium text-sky-700 hover:underline dark:text-sky-400";

type Open = (target: { projectId: string; environment: string; databaseConfigId: string }, path: string) => void;

export function filterBehavior(items: CommandBehaviorItem[], filters: CommandFilters): CommandBehaviorItem[] {
	return items.filter((item) => (filters.app === ALL_APPS || appKey({ projectId: item.projectId, app: item.entity }) === filters.app) && meetsSeverity(item.severity, filters.severity));
}

export default function BehaviorPart({ url, resetKey, filters, onOpen }: { url: string | null; resetKey: string | null; filters: CommandFilters; onOpen: Open }) {
	const m = getMessage();
	const poll = useCommandPoll<CommandBehavior>(url, resetKey);
	const data = poll.data;
	let body: React.ReactNode;
	if (poll.status === "denied" || poll.status === "locked") body = <p className={MUTED}>{poll.error || m.COMMAND_VIEW_PART_HIDDEN}</p>;
	else if (!data) body = <p className={MUTED}>{poll.status === "error" ? poll.error || m.COMMAND_ERROR_LOAD_FAILED : m.COMMAND_VIEW_UPDATING}</p>;
	else if (!data.visible) body = <p className={MUTED}>{m.COMMAND_VIEW_PART_HIDDEN}</p>;
	else {
		const items = filterBehavior(data.items, filters);
		body = !data.items.length ? (
			<p className={MUTED}>{m.BEHAVIOR_COMMAND_EMPTY}</p>
		) : !items.length ? (
			<p className={MUTED}>{m.COMMAND_VIEW_EMPTY_FILTERED}</p>
		) : (
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{m.COMMAND_VIEW_COL_SEVERITY}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_FINDING}</TableHead>
							<TableHead>{m.COMMAND_VIEW_COL_PROJECT}</TableHead>
							<TableHead>{m.COMMAND_VIEW_COL_ENVIRONMENT}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{items.map((item) => (
							<TableRow key={item.id} data-testid="command-behavior-row">
								<TableCell>
									<BehaviorSeverityBadge severity={item.severity} />
								</TableCell>
								<TableCell className="max-w-lg">
									<button
										type="button"
										className={LINK}
										onClick={() => onOpen({ projectId: item.projectId, environment: item.environment, databaseConfigId: item.databaseConfigId }, `/telemetry/behavior?finding=${encodeURIComponent(item.id)}`)}
									>
										{findingTitle(item)}
									</button>
									<div className="text-stone-600 dark:text-stone-300">{findingSummary(item)}</div>
								</TableCell>
								<TableCell>{item.projectName}</TableCell>
								<TableCell>{item.environment}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		);
	}
	return (
		<Panel title={m.BEHAVIOR_COMMAND_TITLE} actions={<ScanEye className="h-4 w-4 text-stone-400" aria-hidden />}>
			<div className="flex flex-col gap-2">
				{body}
				{data?.truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.BEHAVIOR_COMMAND_TRUNCATED}</p> : null}
			</div>
		</Panel>
	);
}
