"use client";

// SHIELD: uploads — Security → Application security → Uploads: blocked and
// flagged uploads with the reason in plain words and one-click actions, the
// per-route upload policy, the deep scan (engines, timing, fail mode, Test
// connection, scanner status in sentences) and the organization's own
// signatures (validated, YARA import, test against a sample in the browser).
// The routes authorize and validate; this only shows and edits. Loading,
// empty, read-only and error states are all shown; nothing fails silently.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { raspGroupEventsHref } from "@/lib/security/rasp/attacks-shared";
import { compileSignatures, matchSample } from "@/lib/security/rasp/upload-signatures";
import { REPUTATION_PROVIDERS, UPLOAD_MODES, type ScannerStatusRow, type UploadEventRow, type UploadRoutePolicy, type UploadSettings } from "@/lib/security/uploads/shared";
import { importYara } from "@/lib/security/uploads/yara-import";
import { cn } from "@/lib/utils";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const LABEL = "block text-xs font-medium text-stone-700 dark:text-stone-300";
const INPUT = "mt-1 w-full rounded-md border border-stone-200 bg-white px-2 py-1.5 text-sm dark:border-stone-800 dark:bg-stone-950";
const CARD = "rounded-lg border border-stone-200 p-4 dark:border-stone-800";
const TAB = "rounded-full border px-3 py-1 text-xs font-medium";
const TAB_ON = "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950";
const TAB_OFF = "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800";
const TONES = {
	ok: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200",
	warn: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200",
	danger: "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200",
} as const;

type Tab = "events" | "policy" | "deep" | "rules";
type View = { app: string; settings: UploadSettings; environment: UploadSettings; effective: UploadSettings; reputation: { provider: string | null; keySet: boolean }; canManage: boolean };
type EventRow = UploadEventRow & { reason: string };
type Status = ScannerStatusRow & { tone: keyof typeof TONES; text: string; fix?: string };

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; err: string }> {
	try {
		const res = await fetch(url, { ...init, cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/json" }) });
		const body = (await res.json().catch(() => ({}))) as { data?: T; err?: string };
		return res.ok && body.data !== undefined ? { ok: true, data: body.data } : { ok: false, err: body.err || getMessage().UPLOADS_LOAD_FAILED };
	} catch {
		return { ok: false, err: getMessage().UPLOADS_LOAD_FAILED };
	}
}

function Notice({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
	return <p className={cn("rounded-md border px-3 py-2 text-xs", TONES[tone])}>{children}</p>;
}

const lines = (v: string) => v.split("\n").map((s) => s.trim()).filter(Boolean);
const csv = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

// ---- events ------------------------------------------------------------------------------

function Events({ canManage, onChanged }: { canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const ping = useRootStore(getPingStatus);
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const [state, setState] = useState<{ s: "loading" } | { s: "failed"; err: string } | { s: "ready"; rows: EventRow[]; unavailable: boolean }>({ s: "loading" });
	const [note, setNote] = useState<{ tone: keyof typeof TONES; text: string } | null>(null);
	const [tick, setTick] = useState(0);
	// SHIELD: drill-down — a file hash narrows the list to every upload of that file (#36).
	const [sha, setSha] = useState<string | null>(null);

	useEffect(() => {
		if (ping !== "success") return;
		let live = true;
		setState({ s: "loading" });
		const end = new Date();
		void api<{ rows: EventRow[]; unavailable: boolean }>("/api/app-security/uploads/events", {
			method: "POST",
			body: JSON.stringify({ timeLimit: { start: new Date(end.getTime() - 7 * 86_400_000).toISOString(), end: end.toISOString() } }),
		}).then((r) => {
			if (!live) return;
			setState(r.ok ? { s: "ready", rows: r.data.rows, unavailable: r.data.unavailable } : { s: "failed", err: r.err });
		});
		return () => {
			live = false;
		};
	}, [ping, project?.id, tick]);

	const act = async (body: Record<string, unknown>) => {
		setNote(null);
		const r = await api<{ message: string }>("/api/app-security/uploads/actions", { method: "POST", body: JSON.stringify(body) });
		setNote(r.ok ? { tone: "ok", text: r.data.message } : { tone: "danger", text: r.err || m.UPLOADS_ACTION_FAILED });
		if (r.ok) onChanged();
	};

	if (state.s === "loading") return <p className={MUTED}>…</p>;
	if (state.s === "failed") return <Notice tone="danger">{state.err}</Notice>;
	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
				<p className={MUTED}>{m.UPLOADS_LAYERS_TITLE}: Edge · SDK · RASP · Host</p>
				<Button variant="outline" size="sm" onClick={() => setTick((t) => t + 1)}>
					<RefreshCw className="mr-1 h-3.5 w-3.5" />
				</Button>
			</div>
			{note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
			{sha ? (
				<div className="flex flex-wrap items-center gap-2 text-xs">
					<span className="break-all font-mono">{m.UPLOADS_FILTER_SHA(sha)}</span>
					<Button variant="ghost" size="sm" onClick={() => setSha(null)}>
						{m.DRILL_CLEAR}
					</Button>
				</div>
			) : null}
			{state.unavailable ? <Notice tone="warn">{m.UPLOADS_EVENTS_UNAVAILABLE}</Notice> : null}
			{!state.rows.length ? (
				<p className={MUTED}>{m.UPLOADS_EVENTS_EMPTY}</p>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.UPLOADS_COL_WHAT}</TableHead>
							<TableHead>{m.UPLOADS_COL_APP}</TableHead>
							<TableHead>{m.UPLOADS_COL_SEEN}</TableHead>
							<TableHead>{m.UPLOADS_COL_ACTIONS}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{state.rows.filter((r) => !sha || r.sha256 === sha || (r.sha256s ?? []).includes(sha)).map((r) => (
							<TableRow key={`${r.app}|${r.route}|${r.rule}|${r.decision}|${r.type}|${r.ext}`}>
								<TableCell className="max-w-md text-sm">
									{r.reason}
									<span className={cn("block", MUTED)}>
										{r.rule}
										{r.count > 1 ? (
											<>
												{" · "}
												<Link className="text-sky-700 hover:underline dark:text-sky-400" title={m.UPLOADS_ALL_EVENTS_HINT} href={raspGroupEventsHref({ app: r.app, route: r.route, attack: r.attack })}>
													×{r.count.toLocaleString()}
												</Link>
											</>
										) : null}
										{(r.sha256s?.length ? r.sha256s : r.sha256 ? [r.sha256] : []).map((h) => (
											<span key={h}>
												{" · "}
												<button type="button" className="font-mono text-sky-700 hover:underline dark:text-sky-400" title={h} onClick={() => setSha(h)}>
													{h.slice(0, 12)}…
												</button>
											</span>
										))}
									</span>
								</TableCell>
								<TableCell className="text-xs">
									{r.app}
									<span className={cn("block", MUTED)}>{r.route || "—"}</span>
								</TableCell>
								<TableCell className="text-xs">{r.lastSeen ? formatDateTime(r.lastSeen) : "—"}</TableCell>
								<TableCell className="space-y-1 text-xs">
									{canManage && r.route && r.type && r.attack === "malicious_upload" ? (
										<button type="button" className="block text-sky-700 hover:underline dark:text-sky-400" onClick={() => act({ action: "allow_type", app: r.app, route: r.route, type: r.type })}>
											{m.UPLOADS_ACTION_ALLOW_TYPE}
										</button>
									) : null}
									{canManage && r.sha256 ? (
										<button type="button" className="block text-sky-700 hover:underline dark:text-sky-400" onClick={() => act({ action: "mark_safe", sha256: r.sha256 })}>
											{m.UPLOADS_ACTION_MARK_SAFE}
										</button>
									) : null}
									{isSecurityEventId(r.eventId) ? (
										<Link className="block text-sky-700 hover:underline dark:text-sky-400" title={m.UPLOADS_OPEN_EVENT_HINT} href={securityEventHref("rasp", r.eventId, { app: r.app, at: r.lastSeen })}>
											{/* SHIELD: security drill-down — it opens the event (where the client can be blocked), so it says so. */}
											{m.UPLOADS_OPEN_EVENT}
										</Link>
									) : null}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</div>
	);
}

// ---- settings editor -----------------------------------------------------------------------

function ModeSelect({ value, onChange, disabled, inherit }: { value: string | undefined; onChange: (v: string | undefined) => void; disabled: boolean; inherit?: boolean }) {
	const m = getMessage();
	return (
		<select className={INPUT} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || undefined)}>
			{inherit ? <option value="">{m.UPLOADS_INHERITS}</option> : null}
			{UPLOAD_MODES.map((mode) => (
				<option key={mode} value={mode}>
					{m.RASP_MODE_LABELS[mode] ?? mode}
				</option>
			))}
		</select>
	);
}

function RoutesEditor({ routes, onChange, disabled }: { routes: UploadRoutePolicy[]; onChange: (r: UploadRoutePolicy[]) => void; disabled: boolean }) {
	const m = getMessage();
	const set = (i: number, patch: Partial<UploadRoutePolicy>) => onChange(routes.map((r, j) => (j === i ? { ...r, ...patch } : r)));
	return (
		<div className="space-y-2">
			<p className={MUTED}>{m.UPLOADS_ROUTES_HINT}</p>
			{routes.map((r, i) => (
				<div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-stone-200 p-2 sm:grid-cols-7 dark:border-stone-800">
					<label className={cn(LABEL, "sm:col-span-2")}>
						{m.UPLOADS_ROUTE}
						<input className={INPUT} value={r.route} disabled={disabled} onChange={(e) => set(i, { route: e.target.value })} placeholder="/api/avatar" />
					</label>
					<label className={LABEL}>
						{m.UPLOADS_ALLOW}
						<input className={INPUT} value={(r.allow ?? []).join(", ")} disabled={disabled} onChange={(e) => set(i, { allow: e.target.value ? csv(e.target.value) : undefined })} placeholder="image" />
					</label>
					<label className={LABEL}>
						{m.UPLOADS_MAX_BYTES}
						<input className={INPUT} inputMode="numeric" value={r.maxBytes ?? ""} disabled={disabled} onChange={(e) => set(i, { maxBytes: e.target.value ? Number(e.target.value) : undefined })} />
					</label>
					<label className={LABEL}>
						{m.UPLOADS_ROUTE_MODE}
						<ModeSelect inherit value={r.mode} disabled={disabled} onChange={(v) => set(i, { mode: v as UploadRoutePolicy["mode"] })} />
					</label>
					<label className={LABEL}>
						{m.UPLOADS_ROUTE_DEEP}
						<ModeSelect inherit value={r.deepScan} disabled={disabled} onChange={(v) => set(i, { deepScan: v as UploadRoutePolicy["deepScan"] })} />
					</label>
					<div className="flex items-end gap-2">
						<select className={INPUT} value={r.scan ?? ""} disabled={disabled} onChange={(e) => set(i, { scan: (e.target.value || undefined) as UploadRoutePolicy["scan"] })} aria-label={m.UPLOADS_ROUTE_SCAN}>
							<option value="">{m.UPLOADS_INHERITS}</option>
							<option value="sync">{m.UPLOADS_SCAN_SYNC}</option>
							<option value="async">{m.UPLOADS_SCAN_ASYNC}</option>
						</select>
						<Button variant="outline" size="sm" disabled={disabled} onClick={() => onChange(routes.filter((_, j) => j !== i))}>
							{m.UPLOADS_ROUTE_REMOVE}
						</Button>
					</div>
				</div>
			))}
			<Button variant="outline" size="sm" disabled={disabled || routes.length >= 64} onClick={() => onChange([...routes, { route: "" }])}>
				{m.UPLOADS_ROUTE_ADD}
			</Button>
		</div>
	);
}

function Policy({ view, draft, setDraft }: { view: View; draft: UploadSettings; setDraft: (s: UploadSettings) => void }) {
	const m = getMessage();
	const disabled = !view.canManage;
	return (
		<div className="space-y-4">
			<div className={cn(CARD, "grid grid-cols-1 gap-3 md:grid-cols-2")}>
				<label className={LABEL}>
					{m.UPLOADS_MAX_BYTES}
					<input className={INPUT} inputMode="numeric" disabled={disabled} value={draft.maxBytes ?? ""} onChange={(e) => setDraft({ ...draft, maxBytes: e.target.value ? Number(e.target.value) : undefined })} />
					<span className={MUTED}>{m.UPLOADS_MAX_BYTES_HINT}</span>
				</label>
				<label className={LABEL}>
					{m.UPLOADS_ALLOW}
					<input className={INPUT} disabled={disabled} value={(draft.allow ?? []).join(", ")} onChange={(e) => setDraft({ ...draft, allow: e.target.value ? csv(e.target.value) : undefined })} />
					<span className={MUTED}>{m.UPLOADS_ALLOW_HINT}</span>
				</label>
				<label className={cn(LABEL, "md:col-span-2")}>
					{m.UPLOADS_SERVED_DIRS}
					<textarea className={cn(INPUT, "h-20 font-mono")} disabled={disabled} value={(draft.servedDirs ?? []).join("\n")} onChange={(e) => setDraft({ ...draft, servedDirs: e.target.value ? lines(e.target.value) : undefined })} />
					<span className={MUTED}>{m.UPLOADS_SERVED_DIRS_HINT}</span>
				</label>
				<label className={cn(LABEL, "md:col-span-2")}>
					{m.UPLOADS_TRUSTED}
					<textarea className={cn(INPUT, "h-16 font-mono")} disabled={disabled} value={(draft.trusted ?? []).join("\n")} onChange={(e) => setDraft({ ...draft, trusted: e.target.value ? lines(e.target.value) : undefined })} />
				</label>
			</div>
			<div className={CARD}>
				<h3 className="mb-2 text-sm font-semibold">{m.UPLOADS_ROUTES}</h3>
				<RoutesEditor routes={draft.routes ?? []} disabled={disabled} onChange={(routes) => setDraft({ ...draft, routes })} />
			</div>
		</div>
	);
}

function DeepScan({ view, draft, setDraft, reputation, setReputation }: { view: View; draft: UploadSettings; setDraft: (s: UploadSettings) => void; reputation: { provider?: string | null; key?: string | null }; setReputation: (r: { provider?: string | null; key?: string | null }) => void }) {
	const m = getMessage();
	const disabled = !view.canManage;
	const d = draft.deepScan ?? {};
	const setD = (patch: Partial<NonNullable<UploadSettings["deepScan"]>>) => setDraft({ ...draft, deepScan: { ...d, ...patch } });
	const [statuses, setStatuses] = useState<{ s: "loading" } | { s: "failed"; err: string } | { s: "ready"; rows: Status[] }>({ s: "loading" });
	const [test, setTest] = useState<{ tone: keyof typeof TONES; text: string }[]>([]);
	const [tick, setTick] = useState(0);
	useEffect(() => {
		let live = true;
		void api<{ statuses: Status[] }>("/api/app-security/uploads/status").then((r) => live && setStatuses(r.ok ? { s: "ready", rows: r.data.statuses } : { s: "failed", err: r.err }));
		return () => {
			live = false;
		};
	}, [tick]);
	const runTest = async () => {
		const r = await api<{ message: string; direct: { ok: boolean; message: string } | null; saas: boolean }>("/api/app-security/uploads/test", { method: "POST", body: JSON.stringify({ address: d.clamav || undefined }) });
		if (!r.ok) return setTest([{ tone: "danger", text: r.err }]);
		const out: { tone: keyof typeof TONES; text: string }[] = [{ tone: "ok", text: r.data.message }];
		if (r.data.direct) out.push({ tone: r.data.direct.ok ? "ok" : "warn", text: r.data.direct.message });
		if (r.data.saas) out.push({ tone: "ok", text: m.UPLOADS_SAAS_NOTE });
		setTest(out);
		setTimeout(() => setTick((t) => t + 1), 65_000);
	};
	const isApp = !!view.app;
	return (
		<div className="space-y-4">
			<Notice tone="ok">{m.UPLOADS_DEEP_INTRO}</Notice>
			<div className={cn(CARD, "grid grid-cols-1 gap-3 md:grid-cols-2")}>
				<label className={LABEL}>
					{m.UPLOADS_DEEP_MODE}
					<ModeSelect inherit={isApp} value={d.mode} disabled={disabled} onChange={(v) => setD({ mode: v as never })} />
					<span className={MUTED}>{m.UPLOADS_DEEP_MODE_HINT}</span>
				</label>
				<label className={LABEL}>
					{m.UPLOADS_SCAN_TIMING}
					<select className={INPUT} disabled={disabled} value={d.scan ?? ""} onChange={(e) => setD({ scan: (e.target.value || undefined) as never })}>
						{isApp ? <option value="">{m.UPLOADS_INHERITS}</option> : null}
						<option value="sync">{m.UPLOADS_SCAN_SYNC}</option>
						<option value="async">{m.UPLOADS_SCAN_ASYNC}</option>
					</select>
				</label>
				<label className={LABEL}>
					{m.UPLOADS_TIMEOUT}
					<input className={INPUT} inputMode="numeric" disabled={disabled} value={d.timeoutMs ?? ""} onChange={(e) => setD({ timeoutMs: e.target.value ? Number(e.target.value) : undefined })} placeholder="5000" />
				</label>
				<label className={LABEL}>
					{m.UPLOADS_FAIL_MODE}
					<select className={INPUT} disabled={disabled} value={d.failMode ?? ""} onChange={(e) => setD({ failMode: (e.target.value || undefined) as never })}>
						{isApp ? <option value="">{m.UPLOADS_INHERITS}</option> : null}
						<option value="open">{m.UPLOADS_FAIL_OPEN}</option>
						<option value="closed">{m.UPLOADS_FAIL_CLOSED}</option>
					</select>
				</label>
			</div>
			<div className={cn(CARD, "space-y-3")}>
				<p className="text-sm font-medium">{m.UPLOADS_ENGINE_BUILTIN}</p>
				<label className={LABEL}>
					{m.UPLOADS_ENGINE_CLAMAV}
					<input className={cn(INPUT, "font-mono")} disabled={disabled} value={d.clamav ?? ""} onChange={(e) => setD({ clamav: e.target.value || undefined })} placeholder="tcp:clamav.internal:3310" />
					<span className={MUTED}>{m.UPLOADS_CLAMAV_HINT}</span>
				</label>
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" disabled={disabled} checked={d.reputation === true} onChange={(e) => setD({ reputation: e.target.checked })} />
					{m.UPLOADS_ENGINE_REPUTATION}
				</label>
				{!isApp ? (
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<label className={LABEL}>
							{m.UPLOADS_REPUTATION_PROVIDER}
							<select className={INPUT} disabled={disabled} value={reputation.provider === undefined ? view.reputation.provider ?? "" : reputation.provider ?? ""} onChange={(e) => setReputation({ ...reputation, provider: e.target.value || null })}>
								<option value="">—</option>
								{REPUTATION_PROVIDERS.map((p) => (
									<option key={p} value={p}>
										{p === "virustotal" ? "VirusTotal" : "MalwareBazaar"}
									</option>
								))}
							</select>
						</label>
						<label className={LABEL}>
							{m.UPLOADS_REPUTATION_KEY}
							<input className={INPUT} type="password" autoComplete="off" disabled={disabled} value={reputation.key ?? ""} onChange={(e) => setReputation({ ...reputation, key: e.target.value || undefined })} />
							<span className={MUTED}>{view.reputation.keySet ? m.UPLOADS_REPUTATION_KEY_SET : m.UPLOADS_REPUTATION_HINT}</span>
							{view.reputation.keySet && view.canManage ? (
								<button type="button" className="mt-1 block text-xs text-rose-700 hover:underline" onClick={() => setReputation({ ...reputation, key: null })}>
									{m.UPLOADS_REPUTATION_KEY_CLEAR}
								</button>
							) : null}
						</label>
					</div>
				) : null}
				<Button variant="outline" size="sm" disabled={disabled} onClick={runTest}>
					{m.UPLOADS_TEST}
				</Button>
				{test.map((t, i) => (
					<Notice key={i} tone={t.tone}>
						{t.text}
					</Notice>
				))}
			</div>
			<div className={cn(CARD, "space-y-2")}>
				<div className="flex items-center justify-between">
					<h3 className="text-sm font-semibold">{m.UPLOADS_STATUS_TITLE}</h3>
					<Button variant="outline" size="sm" onClick={() => setTick((t) => t + 1)}>
						<RefreshCw className="h-3.5 w-3.5" />
					</Button>
				</div>
				{statuses.s === "loading" ? <p className={MUTED}>…</p> : null}
				{statuses.s === "failed" ? <Notice tone="danger">{statuses.err}</Notice> : null}
				{statuses.s === "ready" && !statuses.rows.length ? <p className={MUTED}>{m.UPLOADS_STATUS_EMPTY}</p> : null}
				{statuses.s === "ready"
					? statuses.rows.map((s) => (
							<div key={`${s.app}|${s.engine}`} className={cn("rounded-md border px-3 py-2 text-xs", TONES[s.tone])}>
								<p>{s.text}</p>
								{s.fix ? (
									<p className="mt-1 opacity-80">
										{m.UPLOADS_STATUS_FIX}: {s.fix}
									</p>
								) : null}
								{s.testId ? <p className="mt-1 opacity-70">{m.UPLOADS_STATUS_TEST_ANSWER(s.testId)}</p> : null}
							</div>
						))
					: null}
			</div>
		</div>
	);
}

function Signatures({ view, draft, setDraft }: { view: View; draft: UploadSettings; setDraft: (s: UploadSettings) => void }) {
	const m = getMessage();
	const disabled = !view.canManage || !!view.app;
	const [text, setText] = useState(() => JSON.stringify(draft.rules ?? [], null, 2));
	const [yara, setYara] = useState("");
	const [note, setNote] = useState<{ tone: keyof typeof TONES; text: string } | null>(null);
	const [sample, setSample] = useState<{ tone: keyof typeof TONES; text: string } | null>(null);
	const check = useCallback(
		(raw: string) => {
			setText(raw);
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw || "[]");
			} catch {
				return setNote({ tone: "danger", text: m.UPLOADS_ERROR("signature_shape") });
			}
			const c = compileSignatures(parsed);
			if (c.errors.length) {
				const e = c.errors[0];
				return setNote({ tone: "danger", text: m.UPLOADS_ERROR(`signature_${e.code}`, e.rule !== undefined ? String(e.rule + 1) : e.string) });
			}
			setNote({ tone: "ok", text: m.UPLOADS_RULES_VALID(c.signatures.length) });
			setDraft({ ...draft, rules: parsed as unknown[] });
		},
		[draft, setDraft, m]
	);
	const doImport = () => {
		const r = importYara(yara);
		if (!r.ok) return setNote({ tone: "danger", text: m.UPLOADS_ERROR(r.code, r.detail) });
		const existing = (draft.rules ?? []) as unknown[];
		const next = JSON.stringify([...existing, ...r.rules], null, 2);
		check(next);
		setNote({ tone: "ok", text: m.UPLOADS_RULES_IMPORTED(r.rules.length) });
	};
	const onSample = async (file: File | undefined) => {
		if (!file) return;
		const c = compileSignatures(draft.rules ?? []);
		// The sample is read here, in the browser, and never sent anywhere.
		const ids = matchSample(c.signatures, new Uint8Array(await file.slice(0, 16 * 1024 * 1024).arrayBuffer()));
		setSample(ids.length ? { tone: "warn", text: m.UPLOADS_RULES_TEST_MATCH(ids.join(", ")) } : { tone: "ok", text: m.UPLOADS_RULES_TEST_NONE });
	};
	return (
		<div className="space-y-3">
			<p className={MUTED}>{m.UPLOADS_RULES_INTRO}</p>
			{view.app ? <Notice tone="warn">{m.UPLOADS_ERROR("rules_environment_only")}</Notice> : null}
			<label className={LABEL}>
				{m.UPLOADS_RULES_JSON}
				<textarea className={cn(INPUT, "h-64 font-mono text-xs")} disabled={disabled} value={text} onChange={(e) => check(e.target.value)} spellCheck={false} />
			</label>
			{note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
			<div className={CARD}>
				<label className={LABEL}>
					{m.UPLOADS_RULES_IMPORT}
					<textarea className={cn(INPUT, "h-32 font-mono text-xs")} disabled={disabled} value={yara} onChange={(e) => setYara(e.target.value)} spellCheck={false} placeholder={'rule acme_shell { strings: $a = "eval(" nocase condition: $a }'} />
					<span className={MUTED}>{m.UPLOADS_RULES_IMPORT_HINT}</span>
				</label>
				<Button className="mt-2" variant="outline" size="sm" disabled={disabled || !yara.trim()} onClick={doImport}>
					{m.UPLOADS_RULES_IMPORT}
				</Button>
			</div>
			<div className={CARD}>
				<label className={LABEL}>
					{m.UPLOADS_RULES_TEST}
					<input className="mt-1 block text-xs" type="file" onChange={(e) => void onSample(e.target.files?.[0])} />
					<span className={MUTED}>{m.UPLOADS_RULES_TEST_HINT}</span>
				</label>
				{sample ? <div className="mt-2"><Notice tone={sample.tone}>{sample.text}</Notice></div> : null}
			</div>
		</div>
	);
}

// ---- page ---------------------------------------------------------------------------------

export default function UploadProtection() {
	const m = getMessage();
	const ping = useRootStore(getPingStatus);
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const [tab, setTab] = useState<Tab>("events");
	const [appInput, setAppInput] = useState("");
	const [app, setApp] = useState("");
	const [view, setView] = useState<{ s: "loading" } | { s: "failed"; err: string } | { s: "ready"; v: View }>({ s: "loading" });
	const [draft, setDraft] = useState<UploadSettings>({});
	const [reputation, setReputation] = useState<{ provider?: string | null; key?: string | null }>({});
	const [saved, setSaved] = useState<{ tone: keyof typeof TONES; text: string } | null>(null);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (ping !== "success") return;
		let live = true;
		setView({ s: "loading" });
		void api<View>(`/api/app-security/uploads/settings${app ? `?app=${encodeURIComponent(app)}` : ""}`).then((r) => {
			if (!live) return;
			if (!r.ok) return setView({ s: "failed", err: r.err });
			setView({ s: "ready", v: r.data });
			setDraft(r.data.settings);
			setReputation({});
		});
		return () => {
			live = false;
		};
	}, [ping, project?.id, app, tick]);

	const save = async () => {
		setSaved(null);
		const body: Record<string, unknown> = { ...(app ? { app } : {}), settings: draft };
		if (!app && (reputation.provider !== undefined || reputation.key !== undefined)) body.reputation = reputation;
		const r = await api<View>("/api/app-security/uploads/settings", { method: "PUT", body: JSON.stringify(body) });
		setSaved(r.ok ? { tone: "ok", text: m.UPLOADS_SAVED } : { tone: "danger", text: r.err || m.UPLOADS_SAVE_FAILED });
		if (r.ok) setTick((t) => t + 1);
	};

	const tabs = useMemo(() => [["events", m.UPLOADS_TAB_EVENTS], ["policy", m.UPLOADS_TAB_POLICY], ["deep", m.UPLOADS_TAB_DEEP], ["rules", m.UPLOADS_TAB_RULES]] as [Tab, string][], [m]);

	return (
		<div className="space-y-4">
			<ul className={cn(CARD, "grid gap-1 text-xs md:grid-cols-2")}>
				<li>{m.UPLOADS_LAYER_EDGE}</li>
				<li>{m.UPLOADS_LAYER_SDK}</li>
				<li>{m.UPLOADS_LAYER_RASP}</li>
				<li>{m.UPLOADS_LAYER_HOST}</li>
			</ul>
			<div className="flex flex-wrap gap-2" role="tablist">
				{tabs.map(([id, label]) => (
					<button key={id} type="button" role="tab" aria-selected={tab === id} className={cn(TAB, tab === id ? TAB_ON : TAB_OFF)} onClick={() => setTab(id)}>
						{label}
					</button>
				))}
			</div>
			{tab === "events" ? (
				<Events canManage={view.s === "ready" && view.v.canManage} onChanged={() => setTick((t) => t + 1)} />
			) : (
				<div className="space-y-3">
					<div className="flex flex-wrap items-end gap-2">
						<label className={cn(LABEL, "min-w-72 flex-1")}>
							{m.UPLOADS_SCOPE}
							<input className={INPUT} value={appInput} placeholder={m.UPLOADS_APP_PLACEHOLDER} onChange={(e) => setAppInput(e.target.value)} onBlur={() => setApp(appInput.trim())} onKeyDown={(e) => e.key === "Enter" && setApp(appInput.trim())} />
						</label>
						<p className={cn(MUTED, "pb-2")}>{app ? m.UPLOADS_SCOPE_APP(app) : m.UPLOADS_SCOPE_ENVIRONMENT}</p>
					</div>
					{view.s === "loading" ? <p className={MUTED}>…</p> : null}
					{view.s === "failed" ? <Notice tone="danger">{view.err}</Notice> : null}
					{view.s === "ready" ? (
						<>
							{!view.v.canManage ? <Notice tone="warn">{m.UPLOADS_READ_ONLY}</Notice> : null}
							{tab === "policy" ? <Policy view={view.v} draft={draft} setDraft={setDraft} /> : null}
							{tab === "deep" ? <DeepScan view={view.v} draft={draft} setDraft={setDraft} reputation={reputation} setReputation={setReputation} /> : null}
							{tab === "rules" ? <Signatures key={`${app}|${tick}`} view={view.v} draft={draft} setDraft={setDraft} /> : null}
							{view.v.canManage ? (
								<div className="flex items-center gap-3">
									<Button size="sm" onClick={save}>
										{m.UPLOADS_SAVE}
									</Button>
									{saved ? <Notice tone={saved.tone}>{saved.text}</Notice> : null}
								</div>
							) : null}
						</>
					) : null}
				</div>
			)}
		</div>
	);
}
