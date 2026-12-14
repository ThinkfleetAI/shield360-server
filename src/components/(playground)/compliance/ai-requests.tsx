"use client";

/**
 * SHIELD: Compliance → AI requests.
 *
 * Requests to use an AI tool, model, MCP server, agent or vendor in the
 * current environment: the list with status chips and counts, one request
 * with its review, decision and timeline, and the submit form (pre-filled
 * from the AI inventory through ?new=1&key=&type=&name=&vendor=). ?request=
 * opens a request; ?status= and ?mine=1 filter the list. The server checks
 * every change; a role that may only read (an Auditor, say) gets no forms.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight, Lock, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import AiRequestDetail from "@/components/(playground)/compliance/ai-request-detail";
import { IntakeFormDialog, IntakeStatusBadge, type IntakePrefill } from "@/components/(playground)/compliance/ai-request-form";
import getMessage from "@/constants/messages";
import { INTAKE_LIMITS, INTAKE_PAGE, INTAKE_STATUSES, isIntakeAssetType, type IntakeSummary, type IntakeView } from "@/lib/platform/governance/intake/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type ListData = {
	requests: IntakeView[];
	summary: IntakeSummary;
	names: Record<string, string>;
	canReview: boolean;
	canSubmit: boolean;
	readsAll: boolean;
	userId: string;
};

const CHIPS = ["", "open", ...INTAKE_STATUSES] as const;
const day = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");

function query(params: Record<string, string>) {
	return new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
}

/**
 * The submit form's pre-fill from an inventory asset, when the link carries
 * one. SHIELD: or from the VS Code extension, which asks for an MCP server
 * the inventory has not seen: then there is no key, only a type and a name.
 */
function prefillOf(params: URLSearchParams): IntakePrefill | null {
	if (params.get("new") !== "1") return null;
	const type = params.get("type") || "";
	const key = params.get("key") || "";
	if (!isIntakeAssetType(type) || (!key && !params.get("name"))) return null;
	return {
		key: key.slice(0, 300),
		type,
		name: (params.get("name") || "").slice(0, INTAKE_LIMITS.name),
		vendor: (params.get("vendor") || "").slice(0, INTAKE_LIMITS.vendor),
	};
}

export default function AiRequests() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<ListData>();
	const [status, setStatus] = useState(() => {
		const s = searchParams.get("status") || "";
		return (CHIPS as readonly string[]).includes(s) ? s : "";
	});
	const [mine, setMine] = useState(() => searchParams.get("mine") === "1");
	// SHIELD: page standard — a tile shows exactly the requests it counts: its status, the other filters cleared.
	const showStatus = (next: string) => () => {
		setStatus(next);
		setMine(false);
		setSearch("");
	};
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [selected, setSelected] = useState(() => searchParams.get("request") || "");
	const [prefill] = useState(() => prefillOf(searchParams));
	const [submitting, setSubmitting] = useState(() => searchParams.get("new") === "1");
	const [version, setVersion] = useState(0);

	// The name search waits for typing to pause.
	useEffect(() => {
		const timer = setTimeout(() => setQ(search.trim()), 300);
		return () => clearTimeout(timer);
	}, [search]);

	const load = useCallback(() => {
		fireRequest({
			requestType: "GET",
			url: `/api/governance/intake?${query({ status, mine: mine ? "1" : "", q })}`,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status, mine, q]);

	// Another project or environment never shows the previous one's requests.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("request") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const replaceUrl = (next: { request?: string; status?: string; mine?: boolean }) => {
		const qs = query({
			status: next.status ?? status,
			mine: (next.mine ?? mine) ? "1" : "",
			request: next.request ?? selected,
		});
		router.replace(qs ? `${INTAKE_PAGE}?${qs}` : INTAKE_PAGE, { scroll: false });
	};
	const select = (id: string) => {
		setSelected(id);
		replaceUrl({ request: id });
	};
	const chooseStatus = (value: string) => {
		setStatus(value);
		replaceUrl({ status: value });
	};
	const toggleMine = (value: boolean) => {
		setMine(value);
		replaceUrl({ mine: value });
	};

	const list = data as ListData | null;
	const name = useMemo(() => (userId: string | null) => (userId ? list?.names[userId] || m.INTAKE_UI_PERSON_UNRESOLVED : ""), [list?.names]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300" data-testid="intake-error">
				<p>{typeof error === "string" ? error : m.INTAKE_UI_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!list) return <IntermediateState type="loading" />;
	const s = list.summary;
	const filtered = !!(status || mine || q);
	const readOnly = !list.canSubmit && !list.canReview;

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.INTAKE_UI_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-6">
				<Tile label={m.INTAKE_UI_TILE_AWAITING} value={s.awaitingReview} />
				<Tile onClick={showStatus("more_info")} pressed={status === "more_info" && !mine && !q} label={m.INTAKE_UI_TILE_MORE_INFO} value={s.moreInfo} />
				<Tile onClick={showStatus("approved")} pressed={status === "approved" && !mine && !q} label={m.INTAKE_UI_TILE_APPROVED} value={s.approved} />
				<Tile onClick={showStatus("rejected")} pressed={status === "rejected" && !mine && !q} label={m.INTAKE_UI_TILE_REJECTED} value={s.rejected} />
				<Tile label={m.INTAKE_UI_TILE_EXPIRING} value={s.expiringSoon} tone={s.expiringSoon ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.INTAKE_UI_TILE_OVERDUE} value={s.reviewOverdue} tone={s.reviewOverdue ? "text-red-600 dark:text-red-400" : undefined} />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<div role="radiogroup" aria-label={m.INTAKE_UI_FILTER_STATUS} className="flex flex-wrap gap-1">
					{CHIPS.map((c) => (
						<button
							key={c || "all"}
							type="button"
							role="radio"
							aria-checked={status === c}
							onClick={() => chooseStatus(c)}
							className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
								status === c
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.INTAKE_UI_FILTER_LABELS[c || "all"]}
						</button>
					))}
				</div>
				<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
					<input type="checkbox" checked={mine} onChange={(e) => toggleMine(e.target.checked)} />
					{m.INTAKE_UI_FILTER_MINE}
				</label>
				<Input className="h-8 w-[200px] text-xs" placeholder={m.INTAKE_UI_SEARCH} aria-label={m.INTAKE_UI_SEARCH} value={search} maxLength={200} onChange={(e) => setSearch(e.target.value)} />
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.INTAKE_UI_REFRESHING}</span> : null}
				<div className="ml-auto">
					{list.canSubmit ? (
						<Button size="sm" onClick={() => setSubmitting(true)}>
							<Plus className="mr-1.5 h-3.5 w-3.5" />
							{m.INTAKE_UI_NEW}
						</Button>
					) : (
						<Button size="sm" disabled title={m.INTAKE_UI_READ_ONLY}>
							<Lock className="mr-1.5 h-3.5 w-3.5" />
							{m.INTAKE_UI_NEW}
						</Button>
					)}
				</div>
			</div>
			{readOnly ? (
				<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400" data-testid="intake-read-only">
					<Lock className="h-3.5 w-3.5" />
					{m.INTAKE_UI_READ_ONLY}
				</p>
			) : null}

			<Panel title={m.INTAKE_UI_LIST_TITLE(list.requests.length)}>
				{!list.requests.length ? (
					filtered && s.total ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.INTAKE_UI_NO_MATCHES}</p>
					) : (
						<div className="flex flex-col gap-2 text-sm text-stone-500 dark:text-stone-400" data-testid="intake-empty">
							<p>{filtered ? m.INTAKE_UI_NO_MATCHES : m.INTAKE_UI_EMPTY}</p>
							{list.canSubmit && !filtered ? (
								<Button size="sm" variant="outline" className="w-fit" onClick={() => setSubmitting(true)}>
									{m.INTAKE_UI_EMPTY_CTA}
								</Button>
							) : null}
						</div>
					)
				) : (
					<ul data-testid="intake-list">
						{list.requests.map((r) => (
							<li key={r.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<button
									type="button"
									onClick={() => select(r.id === selected ? "" : r.id)}
									aria-expanded={r.id === selected}
									className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${r.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
								>
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
									<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{r.name}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_TYPE_LABELS[r.assetType] || r.assetType}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.INTAKE_UI_REQUESTED_BY(name(r.requesterUserId))}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.INTAKE_UI_SUBMITTED_ON(day(r.createdAt))}</span>
									{r.status === "approved" && r.riskRating ? (
										<span className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_RISK_LABELS[r.riskRating] || r.riskRating}</span>
									) : null}
									{r.status === "approved" && r.decisionExpiresAt ? (
										r.expired ? (
											<span className="text-xs font-medium text-red-700 dark:text-red-400">{m.INTAKE_UI_LAPSED}</span>
										) : (
											<span className="text-xs text-stone-500 dark:text-stone-400">{m.INTAKE_UI_LAPSES_ON(day(r.decisionExpiresAt))}</span>
										)
									) : null}
									{r.reviewOverdue ? (
										<span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400">
											<AlertTriangle className="h-3.5 w-3.5" />
											{m.INTAKE_UI_PAST_TARGET}
										</span>
									) : null}
									<IntakeStatusBadge status={r.status} />
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? <AiRequestDetail id={selected} reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={() => setVersion((v) => v + 1)} /> : null}

			<IntakeFormDialog
				open={submitting && list.canSubmit}
				prefill={prefill}
				onClose={() => {
					setSubmitting(false);
					if (searchParams.get("new")) replaceUrl({});
				}}
				onSaved={(request) => {
					setSubmitting(false);
					setVersion((v) => v + 1);
					select(request.id);
				}}
			/>
		</div>
	);
}
