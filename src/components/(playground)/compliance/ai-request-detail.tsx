"use client";

/**
 * SHIELD: AI intake — one request: what was asked, the reviewer's question
 * and the answer, the decision and what it changed, every step taken (who
 * and when), and the steps the caller may take next. The server decides
 * those steps (`nextActions`) and checks them again on every change; a
 * reviewer never gets review steps on their own request.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import { FormField, dayFromNow } from "@/components/(playground)/compliance/finding-form";
import { IntakeFormDialog, IntakeStatusBadge } from "@/components/(playground)/compliance/ai-request-form";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import { RISK_RATINGS, type RiskRating } from "@/lib/platform/governance/inventory/types";
import { INTAKE_LIMITS, shownChangedFields, type IntakeDetail, type IntakeRiskView, type IntakeView } from "@/lib/platform/governance/intake/types";
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export type IntakeDetailData = {
	request: IntakeDetail;
	nextActions: string[];
	riskView: IntakeRiskView | null;
	names: Record<string, string>;
	suggestedExpiry: string;
	canReview: boolean;
	own: boolean;
	/** SHIELD: EU AI Act Art. 5 — the caller may answer the screening this request is held for. */
	answerScreening?: boolean;
};

const REVIEW_STEPS = ["start_review", "request_info", "approve", "reject"];
const day = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");
const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const HEADING = "text-sm font-medium text-stone-900 dark:text-stone-100";
const SECTION = "flex flex-col gap-3 border-t border-stone-100 pt-3 dark:border-stone-800";

function Recorded({ label, value, children }: { label: string; value?: string; children?: React.ReactNode }) {
	if (!value && !children) return null;
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			{children ?? <p className="whitespace-pre-wrap wrap-break-word text-sm text-stone-800 dark:text-stone-200">{value}</p>}
		</div>
	);
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5">
			<dt className={MUTED}>{label}</dt>
			<dd className="text-sm tabular-nums text-stone-800 dark:text-stone-200">{value}</dd>
		</div>
	);
}

/** Sends one step and reports how it went. */
function useStep(id: string, onDone: () => void) {
	const m = getMessage();
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ request: IntakeView }>();
	const send = (path: "" | "/review", method: "PATCH" | "POST", body: Record<string, unknown>) => {
		setErr("");
		fireRequest({
			requestType: method,
			url: `/api/governance/intake/${encodeURIComponent(id)}${path}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(m.INTAKE_UI_SAVED, { id: "intake-step" });
				onDone();
			},
			failureCb: (message?: string) => {
				setErr(message || m.INTAKE_UI_SAVE_FAILED);
				toast.error(message || m.INTAKE_UI_SAVE_FAILED, { id: "intake-step" });
			},
		});
	};
	return { send, busy: isLoading, err };
}

function StepError({ err }: { err: string }) {
	if (!err) return null;
	return (
		<p role="alert" className="text-xs text-red-700 dark:text-red-400">
			{err}
		</p>
	);
}

/** What Shield360 already observed about the asset: counts only. */
function RiskViewPanel({ view }: { view: IntakeRiskView }) {
	const m = getMessage();
	const count = (n: number) => n.toLocaleString();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="intake-risk-view">
			<span className={HEADING}>{m.INTAKE_UI_RISK_VIEW_TITLE}</span>
			<p className={MUTED}>{m.INTAKE_UI_RISK_VIEW_HINT(view.lookbackDays)}</p>
			{!view.known ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.INTAKE_UI_RISK_VIEW_NOT_KNOWN}</p> : null}
			<dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Fact label={m.INTAKE_UI_RV_IN_USE} value={view.inUse ? m.INTAKE_UI_YES : m.INTAKE_UI_NO} />
				<Fact label={m.INTAKE_UI_RV_PEOPLE} value={count(view.people)} />
				<Fact label={m.INTAKE_UI_RV_MACHINES} value={count(view.machines)} />
				<Fact label={m.INTAKE_UI_RV_FIRST_SEEN} value={view.firstSeen ? day(view.firstSeen) : "—"} />
				<Fact label={m.INTAKE_UI_RV_LAST_SEEN} value={view.lastSeen ? day(view.lastSeen) : "—"} />
				<Fact label={m.INTAKE_UI_RV_STATUS} value={view.status ? m.INVENTORY_STATUS_LABELS[view.status] || view.status : "—"} />
				<Fact label={m.INTAKE_UI_RV_APPROVAL} value={view.approval ? m.INVENTORY_APPROVAL_LABELS[view.approval] || view.approval : "—"} />
				<Fact label={m.INTAKE_UI_RV_POLICY} value={view.policyEnabled ? m.INTAKE_UI_ON : m.INTAKE_UI_OFF} />
				<Fact label={m.INTAKE_UI_RV_SENSITIVE} value={count(view.sensitiveDataEvents)} />
				<Fact label={m.INTAKE_UI_RV_INJECTION} value={count(view.injectionEvents)} />
				<Fact label={m.INTAKE_UI_RV_UNAPPROVED} value={count(view.unapprovedModelEvents)} />
				<Fact label={m.INTAKE_UI_RV_KEY_ISSUES} value={count(view.keyIssues)} />
				<Fact
					label={m.INTAKE_UI_RV_SCORE}
					value={view.score === null ? "—" : `${view.score}${view.scoreLevel ? ` · ${m.INVENTORY_RISK_LABELS[view.scoreLevel] || view.scoreLevel}` : ""}`}
				/>
				<Fact label={m.INTAKE_UI_RV_SUGGESTED} value={m.INVENTORY_RISK_LABELS[view.suggestedRating] || view.suggestedRating} />
			</dl>
			{view.reasons.length ? (
				<div className="flex flex-col gap-0.5">
					<span className={MUTED}>{m.INTAKE_UI_RV_REASONS}</span>
					<ul className="list-disc pl-5 text-xs text-stone-700 dark:text-stone-300">
						{view.reasons.map((r) => (
							<li key={r}>{m.INTAKE_RISK_REASON_LABELS[r] || r}</li>
						))}
					</ul>
				</div>
			) : null}
			{view.unavailable.length ? (
				<p className="text-xs text-amber-700 dark:text-amber-400">
					{m.INTAKE_UI_RISK_VIEW_UNAVAILABLE(view.unavailable.map((u) => m.INTAKE_UI_RISK_VIEW_INPUT_LABELS[u] || u).join(", "))}
				</p>
			) : null}
		</div>
	);
}

/** The reviewer's steps: start the review, ask for more, approve or reject. */
function ReviewForm({ detail, onDone }: { detail: IntakeDetailData; onDone: () => void }) {
	const m = getMessage();
	const r = detail.request;
	const actions = detail.nextActions;
	const requester = detail.names[r.requesterUserId] || "";
	const { send, busy, err } = useStep(r.id, onDone);
	const [question, setQuestion] = useState("");
	const [rating, setRating] = useState<RiskRating>(detail.riskView?.suggestedRating ?? "medium");
	const [owner, setOwner] = useState(requester);
	const [conditions, setConditions] = useState("");
	const [expiresOn, setExpiresOn] = useState(detail.suggestedExpiry);
	const [raiseRisk, setRaiseRisk] = useState(false);
	const [reason, setReason] = useState("");

	useEffect(() => {
		setQuestion("");
		setRating(detail.riskView?.suggestedRating ?? "medium");
		setOwner(requester);
		setConditions("");
		setExpiresOn(detail.suggestedExpiry);
		setRaiseRisk(false);
		setReason("");
	}, [r.id, r.status, detail.riskView?.suggestedRating, detail.suggestedExpiry, requester]);

	const review = (body: Record<string, unknown>) => send("/review", "POST", body);
	const reasonOk = reason.trim().length >= INTAKE_LIMITS.reasonMin;

	return (
		<div className="flex flex-col gap-3" data-testid="intake-review">
			{actions.includes("start_review") ? (
				<DemoReadOnly>
					<Button size="sm" className="w-fit" disabled={busy} onClick={() => review({ action: "start_review" })}>
						{m.INTAKE_ACTION_LABELS.start_review}
					</Button>
				</DemoReadOnly>
			) : null}
			{actions.includes("approve") ? (
				<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="intake-approve">
					<span className={HEADING}>{m.INTAKE_ACTION_LABELS.approve}</span>
					<div className="grid gap-2 sm:grid-cols-3">
						<FormField id="intake-rating" label={m.INTAKE_UI_FIELD_RATING}>
							<Select
								value={rating}
								onValueChange={(v) => {
									setRating(v as RiskRating);
									if (v !== "high") setRaiseRisk(false);
								}}
								disabled={busy}
							>
								<SelectTrigger id="intake-rating" className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{RISK_RATINGS.map((rt) => (
										<SelectItem key={rt} value={rt}>
											{m.INVENTORY_RISK_LABELS[rt] || rt}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormField>
						<FormField id="intake-owner" label={m.INTAKE_UI_FIELD_OWNER}>
							<Input id="intake-owner" className="h-8 text-sm" maxLength={INTAKE_LIMITS.owner} value={owner} onChange={(e) => setOwner(e.target.value)} disabled={busy} />
						</FormField>
						<FormField id="intake-expires" label={m.INTAKE_UI_FIELD_EXPIRES}>
							<Input
								id="intake-expires"
								type="date"
								className="h-8 text-sm"
								min={dayFromNow(1)}
								max={dayFromNow(INTAKE_LIMITS.expiryMaxDays)}
								value={expiresOn}
								onChange={(e) => setExpiresOn(e.target.value)}
								disabled={busy}
							/>
						</FormField>
					</div>
					<p className={MUTED}>{m.INTAKE_UI_FIELD_OWNER_HINT}</p>
					<FormField id="intake-conditions" label={m.INTAKE_UI_FIELD_CONDITIONS}>
						<Textarea id="intake-conditions" rows={3} className="text-sm" maxLength={INTAKE_LIMITS.conditions} value={conditions} onChange={(e) => setConditions(e.target.value)} disabled={busy} />
					</FormField>
					<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
						<input type="checkbox" checked={raiseRisk} disabled={busy || rating !== "high"} onChange={(e) => setRaiseRisk(e.target.checked)} />
						{m.INTAKE_UI_RAISE_RISK}
						{rating !== "high" ? <span className={MUTED}>· {m.INTAKE_UI_RAISE_RISK_HINT}</span> : null}
					</label>
					<DemoReadOnly>
						<Button
							size="sm"
							className="w-fit"
							disabled={busy || !owner.trim() || !expiresOn}
							onClick={() =>
								review({ action: "approve", riskRating: rating, owner: owner.trim(), conditions: conditions.trim(), expiresOn, raiseRisk: rating === "high" && raiseRisk })
							}
						>
							{m.INTAKE_ACTION_LABELS.approve}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("request_info") ? (
				<div className="flex flex-col gap-2">
					<FormField id="intake-question" label={m.INTAKE_UI_FIELD_QUESTION}>
						<Textarea id="intake-question" rows={2} className="text-sm" maxLength={INTAKE_LIMITS.question} value={question} onChange={(e) => setQuestion(e.target.value)} disabled={busy} />
					</FormField>
					<DemoReadOnly>
						<Button size="sm" variant="outline" className="w-fit" disabled={busy || !question.trim()} onClick={() => review({ action: "request_info", question: question.trim() })}>
							{m.INTAKE_ACTION_LABELS.request_info}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("reject") ? (
				<div className="flex flex-col gap-2">
					<FormField id="intake-reason" label={m.INTAKE_UI_FIELD_REASON} hint={m.INTAKE_UI_REASON_HINT(INTAKE_LIMITS.reasonMin)}>
						<Textarea id="intake-reason" rows={2} className="text-sm" maxLength={INTAKE_LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
					</FormField>
					<DemoReadOnly>
						<Button size="sm" variant="destructive" className="w-fit" disabled={busy || !reasonOk} onClick={() => review({ action: "reject", reason: reason.trim() })}>
							{m.INTAKE_ACTION_LABELS.reject}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			<StepError err={err} />
		</div>
	);
}

/**
 * SHIELD: EU AI Act Art. 5 — a request filed without the screening (from
 * Microsoft Copilot, the Office add-in, or before screening existed) is held:
 * its requester answers it here. Opens by itself from the link Copilot, the
 * add-in and the reminder email give (`&screening=1`).
 */
function AnswerScreening({ request, onDone }: { request: IntakeView; onDone: () => void }) {
	const m = getMessage();
	const params = useSearchParams();
	const [open, setOpen] = useState(() => params?.get("screening") === "1");
	return (
		<div className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900/60 dark:bg-amber-950/30" data-testid="intake-screening-held">
			<p className="text-xs text-amber-800 dark:text-amber-300">{m.EU_SCREENING_HELD_NOTICE}</p>
			<DemoReadOnly>
				<Button size="sm" className="w-fit shrink-0" onClick={() => setOpen(true)}>
					{m.EU_SCREENING_ANSWER}
				</Button>
			</DemoReadOnly>
			<IntakeFormDialog
				open={open}
				prefill={null}
				existing={request}
				screeningOnly
				onClose={() => setOpen(false)}
				onSaved={() => {
					setOpen(false);
					onDone();
				}}
			/>
		</div>
	);
}

/** The requester's steps: answer the reviewer, change the details, withdraw. */
function RequesterForm({ detail, onDone }: { detail: IntakeDetailData; onDone: () => void }) {
	const m = getMessage();
	const r = detail.request;
	const actions = detail.nextActions;
	const { send, busy, err } = useStep(r.id, onDone);
	const [answer, setAnswer] = useState("");
	const [confirming, setConfirming] = useState(false);
	const [editing, setEditing] = useState(false);

	useEffect(() => {
		setAnswer("");
		setConfirming(false);
	}, [r.id, r.status]);

	return (
		<div className="flex flex-col gap-3" data-testid="intake-requester-actions">
			{actions.includes("respond") ? (
				<div className="flex flex-col gap-2">
					<FormField id="intake-answer" label={m.INTAKE_UI_FIELD_ANSWER}>
						<Textarea id="intake-answer" rows={3} className="text-sm" maxLength={INTAKE_LIMITS.answer} value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={busy} />
					</FormField>
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={busy || !answer.trim()} onClick={() => send("", "PATCH", { action: "respond", answer: answer.trim() })}>
							{m.INTAKE_ACTION_LABELS.respond}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			<div className="flex flex-wrap items-center gap-2">
				{actions.includes("update") ? (
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
							{m.INTAKE_UI_EDIT_DETAILS}
						</Button>
					</DemoReadOnly>
				) : null}
				{actions.includes("withdraw") && !confirming ? (
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(true)}>
							{m.INTAKE_ACTION_LABELS.withdraw}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>
			{actions.includes("withdraw") && confirming ? (
				<div className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-900/60 dark:bg-red-950/30" role="alertdialog" aria-label={m.INTAKE_ACTION_LABELS.withdraw}>
					<p className="text-xs text-red-700 dark:text-red-300">{m.INTAKE_UI_WITHDRAW_CONFIRM}</p>
					<div className="flex gap-2">
						<DemoReadOnly>
							<Button size="sm" variant="destructive" disabled={busy} onClick={() => send("", "PATCH", { action: "withdraw" })}>
								{m.INTAKE_UI_CONFIRM_WITHDRAW}
							</Button>
						</DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
							{m.INTAKE_UI_CANCEL}
						</Button>
					</div>
				</div>
			) : null}
			<StepError err={err} />
			<IntakeFormDialog
				open={editing}
				prefill={null}
				existing={r}
				onClose={() => setEditing(false)}
				onSaved={() => {
					setEditing(false);
					onDone();
				}}
			/>
		</div>
	);
}

export default function AiRequestDetail({ id, reloadKey, onChanged }: { id: string; reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<IntakeDetailData>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/intake/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => load(), [load, reloadKey]);
	const detail = data as IntakeDetailData | null;

	if (error && !detail) {
		return (
			<Panel title={m.INTAKE_PAGE_TITLE}>
				<div className="flex flex-col gap-2">
					<p className="text-sm text-red-700 dark:text-red-300">{typeof error === "string" ? error : m.INTAKE_UI_DETAIL_FAILED}</p>
					<Button size="sm" variant="outline" className="w-fit" onClick={load}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			</Panel>
		);
	}
	if (!detail || detail.request.id !== id) return isLoading ? <IntermediateState type="loading" /> : null;

	const r = detail.request;
	const name = (userId: string | null) => (userId ? detail.names[userId] || m.INTAKE_UI_PERSON_UNRESOLVED : "");
	const changed = () => {
		load();
		onChanged();
	};
	const reviewing = detail.nextActions.some((a) => REVIEW_STEPS.includes(a));
	const requesting = detail.nextActions.some((a) => !REVIEW_STEPS.includes(a));
	const readOnly = !detail.canReview && !detail.own;
	const fieldNames: Record<string, string> = {
		purpose: m.INTAKE_UI_FIELD_PURPOSE,
		useCase: m.INTAKE_UI_FIELD_USE_CASE,
		users: m.INTAKE_UI_FIELD_USERS,
		justification: m.INTAKE_UI_FIELD_JUSTIFICATION,
		dataCategories: m.INTAKE_UI_FIELD_DATA,
		requestedDays: m.INTAKE_UI_FIELD_DAYS,
		infoQuestion: m.INTAKE_UI_QUESTION,
		infoAnswer: m.INTAKE_UI_ANSWER,
		riskRating: m.INTAKE_UI_FIELD_RATING,
		owner: m.INTAKE_UI_FIELD_OWNER,
		conditions: m.INTAKE_UI_FIELD_CONDITIONS,
		decisionExpiresAt: m.INTAKE_UI_FIELD_EXPIRES,
		rejectionReason: m.INTAKE_UI_FIELD_REASON,
		prohibitedScreening: m.EU_SCREENING_TITLE,
	};

	return (
		<Panel title={r.name} actions={<IntakeStatusBadge status={r.status} />}>
			<div className="flex flex-col gap-4" data-testid="intake-detail">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
					<span>{m.INVENTORY_TYPE_LABELS[r.assetType] || r.assetType}</span>
					{r.vendor ? <span>{vendorName(r.vendor)}</span> : null}
					<span>{m.INTAKE_UI_REQUESTED_BY(name(r.requesterUserId))}</span>
					<span>{m.INTAKE_UI_SUBMITTED_ON(day(r.createdAt))}</span>
					{r.reviewOverdue ? (
						<span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							{m.INTAKE_UI_PAST_TARGET}
						</span>
					) : null}
				</div>

				<div className="grid gap-3 md:grid-cols-2">
					<Recorded label={m.INTAKE_UI_FIELD_PURPOSE} value={r.purpose} />
					<Recorded label={m.INTAKE_UI_FIELD_USE_CASE} value={r.useCase} />
					<Recorded label={m.INTAKE_UI_FIELD_USERS} value={r.users} />
					<Recorded label={m.INTAKE_UI_FIELD_DAYS} value={m.INTAKE_UI_DAYS(r.requestedDays)} />
					<Recorded label={m.INTAKE_UI_FIELD_DATA}>
						{r.dataCategories.length ? (
							<div className="flex flex-wrap gap-1">
								{r.dataCategories.map((c) => (
									<span key={c} className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">
										{m.COLLECTOR_POLICY_AI_KIND_LABELS[c] || c}
									</span>
								))}
							</div>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.INTAKE_UI_FIELD_DATA_NONE}</p>
						)}
					</Recorded>
					{r.assetKey ? (
						<Recorded label={m.INTAKE_UI_FIELD_ASSET_KEY}>
							<div className="flex flex-col gap-0.5">
								{/* SHIELD: the asset by name; its inventory key is on hover. */}
								<span className="text-sm text-stone-800 dark:text-stone-200" title={r.assetKey} data-testid="intake-asset-name">
									{m.INTAKE_UI_ASSET_NAMED(detail.riskView?.assetName || assetDisplayName({ key: r.assetKey, type: r.assetType, name: r.name }), m.INVENTORY_TYPE_LABELS[r.assetType] || "")}
								</span>
								<Link href={assetHref(r.assetKey)} className="w-fit text-xs text-sky-700 hover:underline dark:text-sky-400" data-testid="intake-asset-link">
									{m.INTAKE_UI_OPEN_IN_INVENTORY}
								</Link>
							</div>
						</Recorded>
					) : null}
				</div>
				<Recorded label={m.INTAKE_UI_FIELD_JUSTIFICATION} value={r.justification} />
				{/* SHIELD: EU AI Act Art. 5 — the screening's result; a flagged practice blocks approval. */}
				<Recorded label={m.EU_SCREENING_TITLE}>
					<p data-testid="intake-screening-result" className={`text-sm ${r.prohibitedScreening?.flagged.length ? "font-medium text-red-700 dark:text-red-400" : "text-stone-700 dark:text-stone-300"}`}>
						{!r.prohibitedScreening
							? m.EU_SCREENING_NOT_ANSWERED
							: r.prohibitedScreening.flagged.length
								? m.EU_SCREENING_FLAGGED_LIST(r.prohibitedScreening.flagged.map((p) => m.EU_PROHIBITED_SHORT[p] || p).join(", "))
								: m.EU_SCREENING_CLEAR}
					</p>
				</Recorded>
				{detail.answerScreening ? <AnswerScreening request={r} onDone={changed} /> : null}
				<Recorded label={m.INTAKE_UI_QUESTION} value={r.infoQuestion} />
				<Recorded label={m.INTAKE_UI_ANSWER} value={r.infoAnswer} />

				{r.status === "approved" || r.status === "rejected" ? (
					<div className={SECTION} data-testid="intake-decision">
						<span className={HEADING}>{m.INTAKE_UI_DECISION_TITLE}</span>
						{r.decidedAt ? <p className={MUTED}>{m.INTAKE_UI_DECIDED_BY(name(r.reviewerUserId) || "—", day(r.decidedAt))}</p> : null}
						{r.status === "approved" ? (
							<dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
								<Fact label={m.INTAKE_UI_FIELD_RATING} value={r.riskRating ? m.INVENTORY_RISK_LABELS[r.riskRating] || r.riskRating : m.INVENTORY_RISK_UNRATED} />
								<Fact label={m.INTAKE_UI_FIELD_OWNER} value={r.owner || "—"} />
								<Fact
									label={m.INTAKE_UI_FIELD_EXPIRES}
									value={
										r.expired ? (
											<span className="font-medium text-red-700 dark:text-red-400">
												{m.INTAKE_UI_LAPSED} · {day(r.decisionExpiresAt)}
											</span>
										) : (
											day(r.decisionExpiresAt) || "—"
										)
									}
								/>
							</dl>
						) : null}
						<Recorded label={m.INTAKE_UI_FIELD_CONDITIONS} value={r.conditions} />
						<Recorded label={m.INTAKE_UI_FIELD_REASON} value={r.rejectionReason} />
						{r.riskId ? (
							<Link href={`/compliance/risk-register?risk=${encodeURIComponent(r.riskId)}`} className="w-fit text-xs text-sky-700 hover:underline dark:text-sky-400">
								{m.INTAKE_UI_LINKED_RISK}
							</Link>
						) : null}
						{r.effects.length ? (
							<div className="flex flex-col gap-0.5">
								<span className={MUTED}>{m.INTAKE_UI_EFFECTS_TITLE}</span>
								<ul className="flex flex-col gap-0.5 text-xs text-stone-700 dark:text-stone-300" data-testid="intake-effects">
									{r.effects.map((e) => (
										<li key={`${e.kind}/${e.code}`} className={e.outcome === "failed" ? "text-red-700 dark:text-red-400" : undefined}>
											{m.INTAKE_EFFECT_LABELS[`${e.kind}/${e.code}`] || `${e.kind}: ${e.code}`}
										</li>
									))}
								</ul>
							</div>
						) : null}
					</div>
				) : null}

				{reviewing ? (
					<div className={SECTION}>
						<span className={HEADING}>{m.INTAKE_UI_REVIEW_TITLE}</span>
						{detail.riskView ? <RiskViewPanel view={detail.riskView} /> : null}
						<ReviewForm detail={detail} onDone={changed} />
					</div>
				) : null}
				{requesting ? (
					<div className={SECTION}>
						<span className={HEADING}>{m.INTAKE_UI_NEXT_STEP}</span>
						<RequesterForm detail={detail} onDone={changed} />
					</div>
				) : null}
				{detail.canReview && detail.own && !reviewing && (r.status === "submitted" || r.status === "in_review" || r.status === "more_info") ? (
					<p className={`flex items-center gap-1.5 ${MUTED}`} data-testid="intake-self-review">
						<Lock className="h-3.5 w-3.5" />
						{m.INTAKE_UI_SELF_REVIEW_NOTE}
					</p>
				) : null}
				{readOnly ? (
					<p className={`flex items-center gap-1.5 ${MUTED}`}>
						<Lock className="h-3.5 w-3.5" />
						{m.INTAKE_UI_READ_ONLY}
					</p>
				) : null}

				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className={HEADING}>{m.INTAKE_UI_TIMELINE}</span>
					<ol className="flex flex-col gap-2" data-testid="intake-timeline">
						{r.events.map((e) => (
							<li key={e.id} className="flex flex-col border-l-2 border-stone-200 pl-3 text-xs dark:border-stone-700">
								<span className="font-medium text-stone-800 dark:text-stone-200">
									{m.INTAKE_EVENT_LABELS[e.action] || e.action}
									{e.fromStatus && e.fromStatus !== e.toStatus ? ` · ${m.INTAKE_STATUS_LABELS[e.fromStatus]} → ${m.INTAKE_STATUS_LABELS[e.toStatus]}` : ""}
								</span>
								<span className="text-stone-500 dark:text-stone-400">
									{formatDateTime(e.at)}
									{e.actorUserId ? ` · ${m.INTAKE_UI_EVENT_BY(name(e.actorUserId))}` : ""}
									{shownChangedFields(e.action, e.changed, fieldNames).length
										? ` · ${m.INTAKE_UI_EVENT_CHANGED(shownChangedFields(e.action, e.changed, fieldNames).map((label) => label.toLowerCase()).join(", "))}`
										: ""}
								</span>
							</li>
						))}
					</ol>
				</div>
			</div>
		</Panel>
	);
}
