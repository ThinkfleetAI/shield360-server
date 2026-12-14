"use client";

/**
 * SHIELD: feature flags — automatic flips: when a budget reaches a threshold
 * (once per budget period) or a detection rule fires (at most once per
 * cooldown), change a flag. Firing goes through change control as the
 * automation's author: applied, waiting for approval, or held by a freeze,
 * and alerted each way.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD, type CommentMode } from "@/lib/platform/change-control/types";
import type { AutomationTrigger, AutomationView, FlagAction, FlagView } from "@/lib/platform/flags/types";
import { AUTOMATIONS_URL, FlagApiError, flagChange, useFlagData, when } from "./api";
import ActionEditor, { actionText, actionValid, defaultAction } from "./action-editor";
import ConfirmChange, { type PendingConfirm } from "./confirm-change";
import NeedsFlagNote from "./needs-flag";

type Option = { id: string; name: string };
type AutomationList = { automations: AutomationView[]; options: { budgets: Option[]; detectionRules: Option[] }; canManage: boolean };

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";

function AutomationEditor({ open, flags, options, commentMode, onClose, onSaved }: { open: boolean; flags: FlagView[]; options: AutomationList["options"]; commentMode: CommentMode; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const live = flags.filter((f) => !f.archived);
	const [flagId, setFlagId] = useState("");
	const [name, setName] = useState("");
	const [trigger, setTrigger] = useState<AutomationTrigger>("budget");
	const [budgetId, setBudgetId] = useState("");
	const [threshold, setThreshold] = useState("90");
	const [ruleId, setRuleId] = useState("");
	const [cooldown, setCooldown] = useState("60");
	const [action, setAction] = useState<FlagAction>({ kind: "off" });
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const flag = live.find((f) => f.id === flagId) ?? null;

	useEffect(() => {
		if (!open) return;
		const first = live[0] ?? null;
		setFlagId(first?.id ?? "");
		setName("");
		setTrigger("budget");
		setBudgetId(options.budgets[0]?.id ?? "");
		setThreshold("90");
		setRuleId(options.detectionRules[0]?.id ?? "");
		setCooldown("60");
		setAction(defaultAction(first));
		setComment("");
		setProblem(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const save = async () => {
		if (!flag) return setProblem(m.FLAGS_PICK_FLAG);
		if (!name.trim()) return setProblem(m.FLAG_ERRORS.name_required);
		if (!actionValid(action, flag)) return setProblem(m.FLAG_AUTOMATIC_ACTION_INVALID);
		if (trigger === "budget" && !budgetId) return setProblem(m.FLAG_AUTOMATION_BUDGET_UNKNOWN);
		if (trigger === "detection" && !ruleId) return setProblem(m.FLAG_AUTOMATION_RULE_UNKNOWN);
		if (commentMissing(commentMode, comment)) return setProblem(m.CHANGE_COMMENT_REQUIRED);
		setBusy(true);
		setProblem(null);
		try {
			await flagChange(AUTOMATIONS_URL, "POST", {
				flagId: flag.id,
				name: name.trim(),
				triggerType: trigger,
				...(trigger === "budget" ? { budgetId, threshold: Number(threshold) } : { detectionRuleId: ruleId, cooldownMinutes: Number(cooldown) }),
				action,
				...(comment.trim() ? { [CHANGE_COMMENT_FIELD]: comment.trim() } : {}),
			});
			toast.success(m.FLAGS_AUTOMATION_CREATED_TOAST, { id: "flags" });
			onSaved();
			onClose();
		} catch (e) {
			const where = e instanceof FlagApiError && e.detail?.path ? ` (${e.detail.path})` : "";
			setProblem(e instanceof Error ? `${e.message}${where}` : m.FLAGS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{m.FLAGS_AUTOMATION_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.FLAGS_AUTOMATION_EDITOR_HELP}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.FLAGS_FIELD_NAME}>
							<Input value={name} maxLength={120} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder={m.FLAGS_AUTOMATION_NAME_PLACEHOLDER} />
						</Field>
						<Field label={m.FLAGS_FLAG}>
							<select
								className={SELECT_CLASSES}
								value={flagId}
								disabled={busy}
								onChange={(e) => {
									setFlagId(e.target.value);
									setAction(defaultAction(live.find((f) => f.id === e.target.value)));
								}}
							>
								{live.map((f) => (
									<option key={f.id} value={f.id}>
										{f.name} ({f.key})
									</option>
								))}
							</select>
						</Field>
						<Field label={m.FLAGS_AUTOMATION_TRIGGER}>
							<select className={SELECT_CLASSES} value={trigger} disabled={busy} onChange={(e) => setTrigger(e.target.value as AutomationTrigger)}>
								<option value="budget">{m.FLAGS_AUTOMATION_TRIGGER_BUDGET}</option>
								<option value="detection">{m.FLAGS_AUTOMATION_TRIGGER_DETECTION}</option>
							</select>
						</Field>
						{trigger === "budget" ? (
							<>
								<Field label={m.FLAGS_AUTOMATION_BUDGET} help={options.budgets.length ? undefined : m.FLAGS_AUTOMATION_NO_BUDGETS}>
									<select className={SELECT_CLASSES} value={budgetId} disabled={busy || !options.budgets.length} onChange={(e) => setBudgetId(e.target.value)}>
										{options.budgets.map((b) => (
											<option key={b.id} value={b.id}>
												{b.name}
											</option>
										))}
									</select>
								</Field>
								<Field label={m.FLAGS_AUTOMATION_THRESHOLD}>
									<Input type="number" min={1} max={1000} value={threshold} disabled={busy} onChange={(e) => setThreshold(e.target.value)} />
								</Field>
							</>
						) : (
							<>
								<Field label={m.FLAGS_AUTOMATION_RULE} help={options.detectionRules.length ? undefined : m.FLAGS_AUTOMATION_NO_RULES}>
									<select className={SELECT_CLASSES} value={ruleId} disabled={busy || !options.detectionRules.length} onChange={(e) => setRuleId(e.target.value)}>
										{options.detectionRules.map((r) => (
											<option key={r.id} value={r.id}>
												{r.name}
											</option>
										))}
									</select>
								</Field>
								<Field label={m.FLAGS_AUTOMATION_COOLDOWN}>
									<Input type="number" min={1} max={10080} value={cooldown} disabled={busy} onChange={(e) => setCooldown(e.target.value)} />
								</Field>
							</>
						)}
					</div>
					<section className="space-y-1">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.FLAGS_AUTOMATION_ACTION}</h3>
						<ActionEditor idPrefix="automation" value={action} flag={flag} disabled={busy} onChange={setAction} />
					</section>
					<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={busy} />
					{problem ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-400">
							{problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{m.FLAGS_CANCEL}
					</Button>
					<Button type="button" disabled={busy || !flag} onClick={save}>
						{busy ? m.FLAGS_SAVING : m.FLAGS_AUTOMATION_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function AutomationsPanel({ flags, onCreateFlag, commentMode }: { flags: FlagView[]; onCreateFlag?: () => void; commentMode: CommentMode }) {
	const m = getMessage();
	const [load, reload] = useFlagData<AutomationList>(AUTOMATIONS_URL);
	const [creating, setCreating] = useState(false);
	const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
	const automations = load.state === "ready" && Array.isArray(load.data?.automations) ? load.data.automations : [];
	const options = load.state === "ready" && load.data?.options ? load.data.options : { budgets: [], detectionRules: [] };
	const canManage = load.state === "ready" && load.data.canManage;

	const send = async (url: string, method: "PATCH" | "DELETE", body: Record<string, unknown>, done: string) => {
		try {
			await flagChange(url, method, body);
			toast.success(done, { id: "flags" });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.FLAGS_SAVE_FAILED, { id: "flags" });
		}
	};
	const url = (a: AutomationView) => `${AUTOMATIONS_URL}/${encodeURIComponent(a.id)}`;

	const askToggle = (a: AutomationView, enabled: boolean) =>
		setConfirm({
			title: enabled ? m.FLAGS_AUTOMATION_ENABLE_TITLE(a.name) : m.FLAGS_AUTOMATION_DISABLE_TITLE(a.name),
			description: m.FLAGS_AUTOMATION_TOGGLE_HELP,
			confirmLabel: enabled ? m.FLAGS_AUTOMATION_ENABLE : m.FLAGS_AUTOMATION_DISABLE,
			run: (comment) => send(url(a), "PATCH", { enabled, ...(comment ? { [CHANGE_COMMENT_FIELD]: comment } : {}) }, m.FLAGS_AUTOMATION_SAVED_TOAST),
		});
	const askDelete = (a: AutomationView) =>
		setConfirm({
			title: m.FLAGS_AUTOMATION_DELETE_TITLE(a.name),
			description: m.FLAGS_AUTOMATION_DELETE_HELP,
			confirmLabel: m.FLAGS_AUTOMATION_DELETE,
			destructive: true,
			run: (comment) => send(url(a), "DELETE", comment ? { [CHANGE_COMMENT_FIELD]: comment } : {}, m.FLAGS_AUTOMATION_DELETED_TOAST),
		});

	const trigger = (a: AutomationView) =>
		a.triggerType === "budget" ? m.FLAGS_AUTOMATION_WHEN_BUDGET(a.budgetName ?? m.FLAGS_UNKNOWN, a.threshold ?? 0) : m.FLAGS_AUTOMATION_WHEN_RULE(a.detectionRuleName ?? m.FLAGS_UNKNOWN, a.cooldownMinutes);

	const body = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		if (!automations.length) return <Empty>{m.FLAGS_AUTOMATIONS_EMPTY}</Empty>;
		return (
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_AUTOMATION_COLUMN}</th>
							<th className={TH}>{m.FLAGS_AUTOMATION_TRIGGER}</th>
							<th className={TH}>{m.FLAGS_AUTOMATION_ACTION}</th>
							<th className={TH}>{m.FLAGS_AUTOMATION_LAST}</th>
							<th className={TH}>
								<span className="sr-only">{m.ACTIONS}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{automations.map((a) => (
							<tr key={a.id} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<div className="font-medium text-stone-900 dark:text-stone-100">{a.name}</div>
									<code className="text-xs text-stone-500 dark:text-stone-400">{a.flagKey}</code>
								</td>
								<td className={`${TD} text-xs`}>{trigger(a)}</td>
								<td className={`${TD} text-xs`}>{actionText(a.action)}</td>
								<td className={`${TD} text-xs`}>{a.lastFiredAt ? `${when(a.lastFiredAt)} · ${m.FLAGS_OUTCOME_LABELS[a.lastOutcome ?? ""] || a.lastOutcome || ""}` : m.FLAGS_AUTOMATION_NEVER}</td>
								<td className={`${TD} whitespace-nowrap`}>
									<div className="flex items-center gap-2">
										<Switch checked={a.enabled} disabled={!canManage} aria-label={m.FLAGS_AUTOMATION_TOGGLE_LABEL(a.name)} onCheckedChange={(on) => askToggle(a, on)} />
										{canManage ? (
											<Button size="icon" variant="ghost" aria-label={m.FLAGS_AUTOMATION_DELETE_LABEL(a.name)} onClick={() => askDelete(a)}>
												<Trash2 className="size-4" aria-hidden />
											</Button>
										) : null}
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	};

	return (
		<div className="space-y-3">
			<div className="flex items-start justify-between gap-3">
				<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-300">{m.FLAGS_AUTOMATIONS_HELP}</p>
				{canManage ? (
					<Button size="sm" disabled={!flags.some((f) => !f.archived)} onClick={() => setCreating(true)}>
						<Zap className="mr-1 size-3.5" aria-hidden />
						{m.FLAGS_AUTOMATION_NEW}
					</Button>
				) : null}
			</div>
			{load.state === "ready" && !canManage ? <ReadOnlyNote /> : null}
			{canManage && !flags.some((f) => !f.archived) ? <NeedsFlagNote what="automations" onCreateFlag={onCreateFlag} /> : null}
			{body()}
			<AutomationEditor open={creating} flags={flags} options={options} commentMode={commentMode} onClose={() => setCreating(false)} onSaved={reload} />
			<ConfirmChange pending={confirm} commentMode={commentMode} onClose={() => setConfirm(null)} />
		</div>
	);
}
