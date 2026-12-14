import { Swords, TrendingDown } from "lucide-react";
import getMessage from "@/constants/messages";

const STATUS_STYLES: Record<string, string> = {
	passed: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
	failed: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	error: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	timeout: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	running: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
	queued: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
	pass: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
	fail: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
};

export function statusLabel(status: string): string {
	const m = getMessage();
	const labels: Record<string, string> = {
		passed: m.AGENT_TESTS_STATUS_PASSED,
		failed: m.AGENT_TESTS_STATUS_FAILED,
		error: m.AGENT_TESTS_STATUS_ERROR,
		timeout: m.AGENT_TESTS_STATUS_TIMEOUT,
		running: m.AGENT_TESTS_STATUS_RUNNING,
		queued: m.AGENT_TESTS_STATUS_QUEUED,
		pass: m.AGENT_TESTS_OUTCOME_PASS,
		fail: m.AGENT_TESTS_OUTCOME_FAIL,
	};
	return labels[status] || status;
}

export function StatusBadge({ status }: { status: string }) {
	return (
		<span className={`inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLES[status] || STATUS_STYLES.queued}`}>
			{statusLabel(status)}
		</span>
	);
}

export function RegressionBadge({ count }: { count: number }) {
	if (!count) return null;
	return (
		<span
			className="inline-flex items-center gap-1 rounded-sm border border-red-200 bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
			title={getMessage().AGENT_TESTS_REGRESSION_HELP}
		>
			<TrendingDown className="size-3" />
			{getMessage().AGENT_TESTS_REGRESSIONS(count)}
		</span>
	);
}

/** SHIELD: agent tests red teaming — marks a red-team run, or names the strategy that made a test. */
export function RedTeamBadge({ strategy }: { strategy?: string | null }) {
	const m = getMessage();
	const label = strategy ? m.AGENT_TESTS_STRATEGY_LABELS[strategy] || strategy : m.AGENT_TESTS_RED_TEAM_BADGE;
	return (
		<span
			className="inline-flex items-center gap-1 rounded-sm border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-[11px] font-medium text-orange-700 dark:border-orange-900 dark:bg-orange-950 dark:text-orange-300"
			title={strategy ? m.AGENT_TESTS_STRATEGY_HELP[strategy] || label : m.AGENT_TESTS_RED_TEAM_HELP}
		>
			<Swords className="size-3" />
			{label}
		</span>
	);
}

export function ModelGradedBadge() {
	return (
		<span
			className="inline-flex items-center rounded-sm border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:border-violet-900 dark:bg-violet-950 dark:text-violet-300"
			title={getMessage().AGENT_TESTS_MODEL_GRADED_HELP}
		>
			{getMessage().AGENT_TESTS_MODEL_GRADED}
		</span>
	);
}
