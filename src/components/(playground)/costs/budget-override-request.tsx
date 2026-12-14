"use client";

/**
 * SHIELD: budget enforcement — the override request page.
 *
 * The link in a warn, throttle or block message opens this with the budget
 * (and the person the enforcement point saw) filled in: the reason and a
 * duration, then one click. It says who approves, and shows a request already
 * pending or an override already in force instead of asking twice.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { CircleDollarSign } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { budgetsApi, useBudgetsData } from "@/components/(playground)/costs/budgets";
import getMessage from "@/constants/messages";
import { OVERRIDE_DURATIONS_MINUTES, type BudgetOverrideView, type OverrideContext } from "@/lib/budgets/enforcement/shared";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function RequestForm({ budgetId, person }: { budgetId: string; person: string }) {
	const m = getMessage();
	const [load, reload, update] = useBudgetsData<OverrideContext>(`/api/budgets/overrides/context?budget=${encodeURIComponent(budgetId)}`);
	const [reason, setReason] = useState("");
	const [minutes, setMinutes] = useState<number>(240);
	const [busy, setBusy] = useState(false);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={m.BUDGET_OVERRIDE_PAGE_FAILED} onRetry={reload} />;
	const { budget, pending, active } = load.data;

	const submit = async () => {
		setBusy(true);
		try {
			const sent = await budgetsApi<BudgetOverrideView>("/api/budgets/overrides", {
				method: "POST",
				body: JSON.stringify({ budgetId: budget.id, reason: reason.trim(), minutes, person: person || null }),
			});
			toast.success(m.BUDGET_OVERRIDE_PAGE_SENT);
			update((current) => ({ ...current, pending: sent }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.BUDGETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="max-w-xl space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="space-y-1">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BUDGET_OVERRIDE_PAGE_BUDGET(budget.name, budget.scope)}</h2>
				{budget.percent !== null && budget.periodKey ? (
					<p className="text-xs text-stone-600 dark:text-stone-300">{m.BUDGET_OVERRIDE_PAGE_AT(budget.percent, budget.periodKey)}</p>
				) : null}
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUDGET_OVERRIDE_PAGE_APPROVER(budget.ownerEmail)}</p>
			</div>
			{active?.expiresAt ? (
				<p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
					{m.BUDGET_OVERRIDE_PAGE_ACTIVE(new Date(active.expiresAt).toLocaleString())}
				</p>
			) : pending ? (
				<p role="status" className="text-sm text-amber-700 dark:text-amber-400">
					{m.BUDGET_OVERRIDE_PAGE_PENDING(new Date(pending.createdAt).toLocaleString())}
				</p>
			) : !budget.overridable ? (
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.BUDGET_OVERRIDE_PAGE_NOT_OVERRIDABLE}</p>
			) : (
				<div className="space-y-3">
					{person ? (
						<p className="text-xs text-stone-600 dark:text-stone-300">
							{m.BUDGET_OVERRIDE_PAGE_FOR}: <span className="font-medium">{person}</span>
						</p>
					) : null}
					<Field label={m.BUDGET_OVERRIDE_PAGE_REASON}>
						<textarea
							className="min-h-20 w-full rounded-md border border-stone-200 bg-white p-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
							maxLength={500}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
					</Field>
					<Field label={m.BUDGETS_OVERRIDE_DURATION}>
						<select className={SELECT_CLASSES} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
							{OVERRIDE_DURATIONS_MINUTES.map((d) => (
								<option key={d} value={d}>
									{m.BUDGETS_OVERRIDE_DURATIONS[d]}
								</option>
							))}
						</select>
					</Field>
					<Button onClick={submit} disabled={busy || reason.trim().length < 3}>
						{m.BUDGET_OVERRIDE_PAGE_SUBMIT}
					</Button>
				</div>
			)}
		</section>
	);
}

export default function BudgetOverrideRequest() {
	const m = getMessage();
	const params = useSearchParams();
	const budgetId = params.get("budget") ?? "";
	const person = (params.get("person") ?? "").slice(0, 256);
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SPEND} title={m.BUDGET_OVERRIDE_PAGE_TITLE} description={m.BUDGET_OVERRIDE_PAGE_HINT} icon={<CircleDollarSign className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{ID.test(budgetId) ? <RequestForm budgetId={budgetId} person={person} /> : <Failed message={m.BUDGET_OVERRIDE_PAGE_MISSING} onRetry={() => window.location.reload()} />}
				<Link href="/costs?tab=budgets" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.BUDGET_OVERRIDE_PAGE_BACK}
				</Link>
			</div>
		</div>
	);
}
