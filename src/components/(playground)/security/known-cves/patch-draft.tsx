"use client";

/**
 * SHIELD: virtual patching — "Draft a patch" on Known CVEs, for an open CVE
 * with no virtual patch of its own (coverage "upgrade" or "generic"). A drawer lists the advisory's
 * drafts for this environment; a person may paste a PoC request and ask for
 * a draft, then review the notes, the rules as delivered, and the test
 * results, and approve the draft as this environment's own patch or reject
 * it. An approved draft makes the CVE "patched" here; Protect turns it on,
 * monitor first. A row whose patch came from a draft offers "Review drafts"
 * so it can be withdrawn. Instead of a model's draft, a pack compiled from a
 * public nuclei exploit template (shield360-nucleicompile) can be pasted; the
 * server checks it and runs the Coraza pack tests before it is listed.
 *
 * Everything the model wrote is shown as text (React escapes it), never as
 * markup. Presentation only: the server checks every permission again.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import type { DraftView } from "@/lib/security/patch-feed/draft-store";
import { MAX_POC } from "@/lib/security/patch-feed/draft";
import { COMPILED_MODEL, MAX_COMPILED_BYTES } from "@/lib/security/patch-feed/compiled-candidate";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import type { LayerTests } from "@/lib/security/patch-feed/draft-tests";
import { canDraft } from "@/lib/security/patch-feed/org-draft";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export const DRAFTS_API = "/api/security/virtual-patching/drafts";

const MUTED = "text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const GOOD = "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900";
const BAD = "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900";
const WAIT = "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900";
const PRE = "max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-xs dark:border-stone-800 dark:bg-stone-950";
const STATUS_TONE = { draft: WAIT, approved: GOOD, rejected: NEUTRAL } as const;

/** Whether the exposure's patch came from one of this environment's drafts. */
export const hasEnvironmentPatch = (e: Pick<Exposure, "protections">) => e.protections.edge.some((p) => /^org-[0-9a-f]{8}$/.test(p.id)) || e.protections.sdk.some((r) => /^vp\.org\.[0-9a-f]{8}$/.test(r.id));

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; drafts: DraftView[] };

function TestRows({ tests, layer, samples }: { tests: LayerTests; layer: "edge" | "sdk"; samples: { hits: { method?: string; path: string; body?: string }[]; misses: { method?: string; path: string; body?: string }[] } }) {
	const m = getMessage();
	return (
		<div className="space-y-1">
			<div className="flex items-center gap-2 text-xs font-medium">
				{m.KCVE_DRAFT_TEST_LAYER[layer]}
				<span className={`${BADGE} ${tests.ok ? GOOD : BAD}`}>{tests.ok ? m.KCVE_DRAFT_TEST_PASS : m.KCVE_DRAFT_TEST_FAIL}</span>
			</div>
			<ul className="space-y-0.5 text-xs">
				{tests.samples.map((s) => {
					const sample = (s.kind === "hit" ? samples.hits : samples.misses)[s.index];
					return (
						<li key={`${layer}-${s.kind}-${s.index}`} className="flex flex-wrap items-center gap-2">
							<span className={`${BADGE} ${s.ok ? GOOD : BAD}`}>{s.ok ? m.KCVE_DRAFT_TEST_PASS : m.KCVE_DRAFT_TEST_FAIL}</span>
							<span>{m.KCVE_DRAFT_TEST_ROW(s.kind, s.index)}</span>
							{sample ? <span className={`font-mono ${MUTED}`}>{m.KCVE_DRAFT_SAMPLE(sample.method ?? (sample.body ? "POST" : "GET"), sample.path.slice(0, 120))}</span> : null}
							{s.unsupported ? <span className={MUTED}>{m.KCVE_DRAFT_TEST_UNSUPPORTED(s.unsupported)}</span> : null}
						</li>
					);
				})}
			</ul>
			{tests.errors.length ? <pre className={PRE}>{tests.errors.join("\n")}</pre> : null}
		</div>
	);
}

function DraftCard({ draft, canDecide, canApproveEdge, busy, onDecide, onDelete }: { draft: DraftView; canDecide: boolean; canApproveEdge: boolean; busy: boolean; onDecide: (d: DraftView, decision: "approve" | "reject") => void; onDelete: (d: DraftView) => void }) {
	const m = getMessage();
	const samples = draft.edgePack ? { hits: draft.edgePack.hits, misses: draft.edgePack.misses } : { hits: [], misses: [] };
	const approveBlocked = !!draft.edgePack && !canApproveEdge;
	return (
		<article className="space-y-3 rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-800" data-testid="patch-draft">
			<div className="flex flex-wrap items-center gap-2">
				<span className={`${BADGE} ${STATUS_TONE[draft.status]}`}>{m.KCVE_DRAFT_STATUS_LABEL[draft.status]}</span>
				<span className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_META(draft.model, formatDateTime(draft.createdAt))}</span>
				{draft.pocProvided ? <span className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_POC_USED}</span> : null}
			</div>
			{draft.error ? <p className="text-xs text-red-700 dark:text-red-300">{m.KCVE_DRAFT_REFUSED(draft.error)}</p> : null}
			{draft.model === COMPILED_MODEL ? (
				draft.notes ? (
					<p className="text-xs">{m.KCVE_COMPILED_FROM(draft.notes)}</p>
				) : null
			) : draft.notes ? (
				<div>
					<div className="text-xs font-medium">{m.KCVE_DRAFT_NOTES}</div>
					<p className="whitespace-pre-wrap text-xs">{draft.notes}</p>
				</div>
			) : null}
			{!draft.error && !draft.requestShaped ? <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{m.KCVE_DRAFT_NOT_REQUEST_SHAPED}</p> : null}
			{draft.edgePack ? (
				<div className="space-y-1">
					<div className="text-xs font-medium">{m.KCVE_DRAFT_EDGE_PACK(draft.edgePack.id)}</div>
					{draft.edgePack.title ? <div className="text-xs">{draft.edgePack.title}</div> : null}
					<pre className={PRE}>{draft.edgePack.rules.join("\n")}</pre>
					<p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_EDGE_NOTE}</p>
				</div>
			) : null}
			{draft.sdkRule ? (
				<div className="space-y-1">
					<div className="text-xs font-medium">{m.KCVE_DRAFT_SDK_RULE(draft.sdkRule.id)}</div>
					<pre className={PRE}>{JSON.stringify(draft.sdkRule.match ?? [], null, 2)}</pre>
					<p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_SDK_NOTE}</p>
				</div>
			) : !draft.error ? (
				<p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_NO_SDK_RULE}</p>
			) : null}
			{draft.tests ? (
				<div className="space-y-2">
					<div className="text-xs font-medium">{m.KCVE_DRAFT_TESTS}</div>
					<p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_ENGINE[draft.tests.engine]}</p>
					{draft.tests.edge ? <TestRows tests={draft.tests.edge} layer="edge" samples={samples} /> : null}
					{draft.tests.sdk ? <TestRows tests={draft.tests.sdk} layer="sdk" samples={samples} /> : null}
					{draft.tests.engine !== "none" ? <p className="text-xs font-medium">{draft.tests.passed ? m.KCVE_DRAFT_TESTS_PASSED : m.KCVE_DRAFT_TESTS_FAILED}</p> : null}
				</div>
			) : null}
			{draft.rawAnswer ? (
				<details>
					<summary className={`cursor-pointer text-xs ${MUTED}`}>{m.KCVE_DRAFT_RAW}</summary>
					<pre className={PRE}>{draft.rawAnswer}</pre>
				</details>
			) : null}
			{canDecide ? (
				<div className="flex flex-wrap items-center gap-2">
					{draft.status === "draft" ? (
						<>
							<Button size="sm" disabled={busy || !draft.approvable || approveBlocked} onClick={() => onDecide(draft, "approve")}>
								{m.KCVE_DRAFT_APPROVE}
							</Button>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(draft, "reject")}>
								{m.KCVE_DRAFT_REJECT}
							</Button>
						</>
					) : null}
					<Button size="sm" variant="ghost" disabled={busy} onClick={() => onDelete(draft)}>
						{draft.status === "approved" ? m.KCVE_DRAFT_WITHDRAW : m.KCVE_DRAFT_DELETE}
					</Button>
					{approveBlocked && draft.status === "draft" ? <span className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_REFUSALS.edge_forbidden}</span> : null}
				</div>
			) : null}
		</article>
	);
}

/** The drawer for one advisory's drafts. */
export function PatchDraftDrawer({ exposure, open, onOpenChange, canManage, canManageEdge, frozen, onChanged }: { exposure: Exposure; open: boolean; onOpenChange: (open: boolean) => void; canManage: boolean; canManageEdge: boolean; frozen: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [poc, setPoc] = useState("");
	const [compiled, setCompiled] = useState("");
	const [busy, setBusy] = useState(false);
	const [compiling, setCompiling] = useState(false);
	const [notice, setNotice] = useState<{ tone: "error" | "info"; text: string } | null>(null);
	const generation = useRef(0);
	const canAct = canManage && !frozen;
	const offerDraft = canDraft(exposure);

	const fetchDrafts = useCallback(async () => {
		const mine = ++generation.current;
		setLoad({ state: "loading" });
		try {
			const response = await fetch(`${DRAFTS_API}?advisory=${encodeURIComponent(exposure.advisory)}`, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => ({}))) as { data?: { drafts: DraftView[] } };
			if (generation.current !== mine) return;
			setLoad(response.ok && body.data ? { state: "ready", drafts: body.data.drafts } : { state: "error" });
		} catch {
			if (generation.current === mine) setLoad({ state: "error" });
		}
	}, [exposure.advisory]);

	useEffect(() => {
		if (open) {
			setNotice(null);
			void fetchDrafts();
		}
	}, [open, fetchDrafts]);

	const send = async (run: () => Promise<Response>, success: (body: Record<string, unknown>) => string, failed: string, changes: boolean) => {
		setBusy(true);
		setNotice(null);
		try {
			const response = await run();
			const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & { err?: string };
			if (!response.ok) setNotice({ tone: "error", text: typeof body.err === "string" ? body.err : failed });
			else {
				setNotice({ tone: "info", text: success(body) });
				if (changes) onChanged();
			}
		} catch {
			setNotice({ tone: "error", text: failed });
		} finally {
			setBusy(false);
			void fetchDrafts();
		}
	};

	const draft = () =>
		send(
			() =>
				fetch(DRAFTS_API, {
					method: "POST",
					headers: getRequestHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({ advisory: exposure.advisory, ...(poc.trim() ? { poc } : {}) }),
				}),
			() => {
				setPoc("");
				return m.KCVE_DRAFT_READY_NOTICE;
			},
			m.KCVE_DRAFT_FAILED,
			false
		);

	// A pack from shield360-nucleicompile: the server checks and tests it in Coraza.
	const addCompiled = async () => {
		let pack: unknown;
		try {
			pack = JSON.parse(compiled);
		} catch {
			setNotice({ tone: "error", text: m.KCVE_COMPILED_NOT_JSON });
			return;
		}
		setCompiling(true);
		try {
			await send(
				() =>
					fetch(`${DRAFTS_API}/compiled`, {
						method: "POST",
						headers: getRequestHeaders({ "Content-Type": "application/json" }),
						body: JSON.stringify({ advisory: exposure.advisory, pack }),
					}),
				() => {
					setCompiled("");
					return m.KCVE_COMPILED_READY_NOTICE;
				},
				m.KCVE_COMPILED_FAILED,
				false
			);
		} finally {
			setCompiling(false);
		}
	};

	const decide = (d: DraftView, decision: "approve" | "reject") =>
		send(
			() => fetch(`${DRAFTS_API}/decide`, { method: "POST", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ id: d.id, decision }) }),
			() => (decision === "approve" ? m.KCVE_DRAFT_APPROVED_NOTICE : m.KCVE_DRAFT_REJECTED_NOTICE),
			m.KCVE_DRAFT_DECIDE_FAILED,
			decision === "approve"
		);

	const remove = (d: DraftView) =>
		send(
			() => fetch(`${DRAFTS_API}?id=${encodeURIComponent(d.id)}`, { method: "DELETE", headers: getRequestHeaders({}) }),
			(body) => ((body.data as { withdrawn?: boolean } | undefined)?.withdrawn ? m.KCVE_DRAFT_WITHDRAWN_NOTICE : m.KCVE_DRAFT_DELETED_NOTICE),
			m.KCVE_DRAFT_DECIDE_FAILED,
			d.status === "approved"
		);

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl" onClick={(ev) => ev.stopPropagation()}>
				<SheetHeader>
					<SheetTitle>{m.KCVE_DRAFT_TITLE(exposure.advisory)}</SheetTitle>
					<SheetDescription>{m.KCVE_DRAFT_INTRO}</SheetDescription>
				</SheetHeader>
				<div className="mt-4 space-y-4">
					{!canAct ? <p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_DISABLED}</p> : null}
					{offerDraft ? (
						<div className="space-y-2">
							<label className="block text-xs font-medium" htmlFor="kcve-draft-poc">
								{m.KCVE_DRAFT_POC_LABEL}
							</label>
							<textarea
								id="kcve-draft-poc"
								className="h-28 w-full rounded-md border border-stone-300 bg-white p-2 font-mono text-xs dark:border-stone-700 dark:bg-stone-950"
								value={poc}
								maxLength={MAX_POC}
								disabled={!canAct || busy}
								onChange={(ev) => setPoc(ev.target.value)}
							/>
							<p className={`text-xs ${MUTED}`}>{poc.length >= MAX_POC ? m.KCVE_DRAFT_POC_TOO_LONG(MAX_POC) : m.KCVE_DRAFT_POC_HINT}</p>
							<Button size="sm" disabled={!canAct || busy} onClick={() => void draft()}>
								{m.KCVE_DRAFT_RUN}
							</Button>
							{busy && !compiling ? <p className={`text-xs ${MUTED}`} role="status">{m.KCVE_DRAFT_RUNNING}</p> : null}
						</div>
					) : null}
					{offerDraft ? (
						<div className="space-y-2">
							<label className="block text-xs font-medium" htmlFor="kcve-compiled-pack">
								{m.KCVE_COMPILED_LABEL}
							</label>
							<textarea
								id="kcve-compiled-pack"
								className="h-28 w-full rounded-md border border-stone-300 bg-white p-2 font-mono text-xs dark:border-stone-700 dark:bg-stone-950"
								value={compiled}
								maxLength={MAX_COMPILED_BYTES}
								disabled={!canAct || busy}
								onChange={(ev) => setCompiled(ev.target.value)}
							/>
							<p className={`text-xs ${MUTED}`}>{compiled.length >= MAX_COMPILED_BYTES ? m.KCVE_COMPILED_TOO_LONG(MAX_COMPILED_BYTES) : m.KCVE_COMPILED_HINT}</p>
							<Button size="sm" variant="outline" disabled={!canAct || busy || !compiled.trim()} onClick={() => void addCompiled()}>
								{m.KCVE_COMPILED_RUN}
							</Button>
							{compiling ? <p className={`text-xs ${MUTED}`} role="status">{m.KCVE_COMPILED_RUNNING}</p> : null}
						</div>
					) : null}
					{notice ? (
						<p role={notice.tone === "error" ? "alert" : "status"} className={`text-xs ${notice.tone === "error" ? "text-red-700 dark:text-red-300" : ""}`}>
							{notice.text}
						</p>
					) : null}
					{load.state === "loading" ? <p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_LOADING}</p> : null}
					{load.state === "error" ? (
						<p className="text-xs text-red-700 dark:text-red-300" role="alert">
							{m.KCVE_DRAFT_LOAD_FAILED}{" "}
							<button type="button" className="underline" onClick={() => void fetchDrafts()}>
								{m.KCVE_RETRY}
							</button>
						</p>
					) : null}
					{load.state === "ready" && !load.drafts.length ? <p className={`text-xs ${MUTED}`}>{m.KCVE_DRAFT_EMPTY}</p> : null}
					{load.state === "ready"
						? load.drafts.map((d) => <DraftCard key={d.id} draft={d} canDecide={canAct} canApproveEdge={canManageEdge} busy={busy} onDecide={(x, decision) => void decide(x, decision)} onDelete={(x) => void remove(x)} />)
						: null}
				</div>
			</SheetContent>
		</Sheet>
	);
}

/** The row's button: "Draft a patch" for an upgrade-only CVE, "Review drafts" where a draft is this environment's patch. */
export default function PatchDraftButton({ exposure, canManage, canManageEdge, frozen, onChanged }: { exposure: Exposure; canManage: boolean; canManageEdge: boolean; frozen: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	// The list reloads once the drawer closes, so an approval does not close it under the reviewer.
	const changed = useRef(false);
	const review = hasEnvironmentPatch(exposure);
	// Generic coverage too: a patch of its own is narrower than a whole attack class.
	if (!review && !canDraft(exposure)) return null;
	return (
		<span onClick={(ev) => ev.stopPropagation()}>
			<Button size="sm" variant="outline" className="mt-1 h-7 px-2 text-xs" onClick={() => setOpen(true)} aria-label={review ? m.KCVE_DRAFT_REVIEW_BUTTON : m.KCVE_DRAFT_BUTTON_ARIA(exposure.advisory)}>
				{review ? m.KCVE_DRAFT_REVIEW_BUTTON : m.KCVE_DRAFT_BUTTON}
			</Button>
			{open ? (
				<PatchDraftDrawer
					exposure={exposure}
					open={open}
					onOpenChange={(next) => {
						setOpen(next);
						if (!next && changed.current) {
							changed.current = false;
							onChanged();
						}
					}}
					canManage={canManage}
					canManageEdge={canManageEdge}
					frozen={frozen}
					onChanged={() => {
						changed.current = true;
					}}
				/>
			) : null}
		</span>
	);
}

