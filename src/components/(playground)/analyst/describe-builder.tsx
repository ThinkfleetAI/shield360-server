"use client";

/**
 * SHIELD: AI analyst — natural-language alert rules and dashboards. A person
 * describes what they want; the analyst drafts it, the server validates the
 * draft against the save path's own schema, and this dialog previews it.
 * Nothing is saved here: a rule opens in the rule form, a dashboard is
 * created only when the person selects Create dashboard (the import route,
 * with its own permission check).
 */

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

export type RuleDraftView = { input: { name: string; type: string; params: Record<string, unknown>; severity: string; cooldownMinutes: number }; explanation: string };
type DashboardDraftView = { dashboard: Record<string, unknown> & { title: string; description: string }; widgets: { key: string; title: string; type: string; query: string }[] };

type Outcome<T> = { status: "ok"; draft: T; model: string } | { status: "invalid"; error: string } | { status: "refused"; reason: string } | { status: "failed"; errorCode: string };

const MAX = 1000;

async function post<T>(url: string, body: unknown): Promise<T> {
	const res = await fetch(url, { method: "POST", cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
	const json = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof json?.err === "string" ? json.err : typeof json?.error === "string" ? json.error : getMessage().BUILDER_DRAFT_FAILED);
	return (json.data ?? json) as T;
}

function outcomeError<T>(o: Outcome<T>): string | null {
	const m = getMessage();
	if (o.status === "invalid") return o.error;
	if (o.status === "refused") return m.BUILDER_REFUSED[o.reason] ?? m.BUILDER_DRAFT_FAILED;
	if (o.status === "failed") return m.BUILDER_DRAFT_FAILED;
	return null;
}

function DescribeDialog<T>({
	open,
	onOpenChange,
	title,
	hint,
	url,
	preview,
	footer,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	hint: string;
	url: string;
	preview: (draft: T) => React.ReactNode;
	footer: (draft: T) => React.ReactNode;
}) {
	const m = getMessage();
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [draft, setDraft] = useState<T | null>(null);
	const run = async () => {
		setBusy(true);
		setError(null);
		setDraft(null);
		try {
			const outcome = await post<Outcome<T>>(url, { description: text.trim() });
			const err = outcomeError(outcome);
			if (err) setError(err);
			else if (outcome.status === "ok") setDraft(outcome.draft);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.BUILDER_DRAFT_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{hint}</DialogDescription>
				</DialogHeader>
				<Textarea value={text} maxLength={MAX} rows={4} onChange={(e) => setText(e.target.value)} aria-label={m.BUILDER_DESCRIPTION_LABEL} placeholder={m.BUILDER_DESCRIPTION_LABEL} />
				<div>
					<Button size="sm" variant="outline" onClick={run} disabled={busy || text.trim().length < 3}>
						{busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="mr-1 h-3.5 w-3.5" aria-hidden />}
						{busy ? m.BUILDER_DRAFTING : m.BUILDER_DRAFT}
					</Button>
				</div>
				{error ? (
					<p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
						{error}
					</p>
				) : null}
				{draft ? (
					<section className="space-y-2 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
						<h3 className="font-semibold text-stone-900 dark:text-stone-100">{m.BUILDER_PREVIEW}</h3>
						{preview(draft)}
					</section>
				) : null}
				{draft ? <DialogFooter>{footer(draft)}</DialogFooter> : null}
			</DialogContent>
		</Dialog>
	);
}

/** Alerts → Rules: "Describe a rule". The draft opens in the rule form; the form saves it. */
export function DescribeRuleButton({ typeLabel, onUse }: { typeLabel: (type: string) => string; onUse: (draft: RuleDraftView) => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button size="sm" variant="outline" onClick={() => setOpen(true)}>
				<Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.BUILDER_DESCRIBE_RULE}
			</Button>
			{open ? (
				<DescribeDialog<RuleDraftView>
					open
					onOpenChange={setOpen}
					title={m.BUILDER_DESCRIBE_RULE_TITLE}
					hint={m.BUILDER_DESCRIBE_RULE_HINT}
					url="/api/alerting/rules/draft"
					preview={(d) => (
						<>
							<p className="font-medium text-stone-800 dark:text-stone-200">{d.input.name}</p>
							{d.explanation ? <p className="text-stone-600 dark:text-stone-300">{d.explanation}</p> : null}
							<p className="text-xs text-stone-500 dark:text-stone-400">
								{m.BUILDER_PREVIEW_TYPE(typeLabel(d.input.type))} · {m.BUILDER_PREVIEW_SEVERITY(d.input.severity)}
							</p>
							<details>
								<summary className="cursor-pointer text-xs text-stone-500 dark:text-stone-400">{m.BUILDER_PREVIEW_PARAMS}</summary>
								<pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-sm bg-stone-50 p-2 text-xs dark:bg-stone-900">{JSON.stringify(d.input.params, null, 2)}</pre>
							</details>
						</>
					)}
					footer={(d) => (
						<Button
							size="sm"
							onClick={() => {
								setOpen(false);
								onUse(d);
							}}
						>
							{m.BUILDER_OPEN_IN_FORM}
						</Button>
					)}
				/>
			) : null}
		</>
	);
}

/** Dashboards: "Describe a dashboard". Created through the import route only when the person says so. */
export function DescribeDashboardButton({ onCreated }: { onCreated?: (id: string | null) => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const create = async (d: DashboardDraftView) => {
		setCreating(true);
		try {
			const result = await post<{ id?: string }>("/api/manage-dashboard/board/layout/import", d.dashboard);
			toast.success(m.BUILDER_DASHBOARD_CREATED);
			setOpen(false);
			onCreated?.(result?.id ?? null);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.BUILDER_DRAFT_FAILED);
		} finally {
			setCreating(false);
		}
	};
	return (
		<>
			<Button size="sm" variant="outline" onClick={() => setOpen(true)}>
				<Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.BUILDER_DESCRIBE_DASHBOARD}
			</Button>
			{open ? (
				<DescribeDialog<DashboardDraftView>
					open
					onOpenChange={setOpen}
					title={m.BUILDER_DESCRIBE_DASHBOARD_TITLE}
					hint={m.BUILDER_DESCRIBE_DASHBOARD_HINT}
					url="/api/manage-dashboard/board/draft"
					preview={(d) => (
						<>
							<p className="font-medium text-stone-800 dark:text-stone-200">{d.dashboard.title}</p>
							{d.dashboard.description ? <p className="text-stone-600 dark:text-stone-300">{d.dashboard.description}</p> : null}
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.BUILDER_PREVIEW_WIDGETS(d.widgets.length)}</p>
							<ul className="space-y-2">
								{d.widgets.map((w) => (
									<li key={w.key}>
										<p className="text-stone-800 dark:text-stone-200">
											{w.title} <span className="text-xs text-stone-500 dark:text-stone-400">· {w.type}</span>
										</p>
										<details>
											<summary className="cursor-pointer text-xs text-stone-500 dark:text-stone-400">{m.BUILDER_PREVIEW_QUERY}</summary>
											<pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-sm bg-stone-50 p-2 text-xs dark:bg-stone-900">{w.query}</pre>
										</details>
									</li>
								))}
							</ul>
						</>
					)}
					footer={(d) => (
						<Button size="sm" onClick={() => create(d)} disabled={creating}>
							{creating ? m.BUILDER_CREATING : m.BUILDER_CREATE_DASHBOARD}
						</Button>
					)}
				/>
			) : null}
		</>
	);
}
