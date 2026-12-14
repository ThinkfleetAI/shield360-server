// SHIELD: plans (SaaS base + add-ons) — on Settings → Billing: what the plan
// and its add-ons include, and what is used against it. Presentation only;
// the server enforces the limits it enforces (computers, telemetry, and
// production apps at ingest). Logs and retention are recorded but not metered or
// applied yet, and the panel says so rather than showing a number it lacks.

import getMessage from "@/constants/messages";
import type { PlanLimits } from "@/lib/base316/plans";

function Bar({ label, used, allowed }: { label: string; used: number; allowed: number | null }) {
	const percent = allowed && allowed > 0 ? Math.min(100, (used / allowed) * 100) : allowed === 0 ? 100 : 0;
	const tone = percent >= 100 ? "bg-red-500 dark:bg-red-400" : percent >= 90 ? "bg-amber-500 dark:bg-amber-400" : "bg-primary";
	if (allowed === null) return null;
	return (
		<div
			className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800"
			role="progressbar"
			aria-label={label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(percent)}
		>
			<div className={`h-full ${tone}`} style={{ width: `${percent}%` }} />
		</div>
	);
}

export default function PlanAllowances({
	limits,
	used,
	fromBase316,
}: {
	limits: Pick<PlanLimits, "productionApps" | "devices" | "logGbPerMonth" | "retentionDays">;
	used: { productionApps: number; computers: number };
	fromBase316: boolean;
}) {
	const m = getMessage();
	const metered = [
		{ key: "productionApps" as const, used: used.productionApps, allowed: limits.productionApps },
		{ key: "computers" as const, used: used.computers, allowed: limits.devices },
	];
	return (
		<section aria-labelledby="plan-allowances-title" className="flex flex-col gap-3" data-testid="plan-allowances">
			<div>
				<h2 id="plan-allowances-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.BILLING_ALLOWANCES_TITLE}
				</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_ALLOWANCES_DESCRIPTION(fromBase316)}</p>
			</div>
			<ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{metered.map((row) => (
					<li key={row.key} className="flex flex-col gap-1.5 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid={`plan-allowance-${row.key}`}>
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.BILLING_ALLOWANCE_NAMES[row.key]}</p>
							<p className="text-sm tabular-nums text-stone-700 dark:text-stone-300">{m.BILLING_ALLOWANCE_USED_OF(row.used, row.allowed)}</p>
						</div>
						<Bar label={m.BILLING_ALLOWANCE_NAMES[row.key]} used={row.used} allowed={row.allowed} />
					</li>
				))}
				<li className="flex flex-col gap-1 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="plan-allowance-logs">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.BILLING_ALLOWANCE_NAMES.logGbPerMonth}</p>
					<p className="text-sm text-stone-700 dark:text-stone-300">{m.BILLING_ALLOWANCE_TEXT.logGbPerMonth(limits.logGbPerMonth)}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_ALLOWANCE_NOT_METERED}</p>
				</li>
				<li className="flex flex-col gap-1 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="plan-allowance-retention">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.BILLING_ALLOWANCE_NAMES.retentionDays}</p>
					<p className="text-sm text-stone-700 dark:text-stone-300">{m.BILLING_ALLOWANCE_TEXT.retentionDays(limits.retentionDays)}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BILLING_ALLOWANCE_NOT_ENFORCED}</p>
				</li>
			</ul>
		</section>
	);
}
