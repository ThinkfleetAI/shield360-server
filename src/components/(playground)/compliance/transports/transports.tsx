"use client";

/**
 * SHIELD: Govern → Transports.
 *
 * The current project's transports: the list with status chips and counts,
 * one transport with its diff, impact, timeline and steps, and the form that
 * puts a new one together from the changes not yet transported between two
 * environments. ?transport= opens one; ?status= filters the list. The server
 * checks every step; a role that may only read (an Auditor) gets no forms.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ChevronRight, Lock, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import TransportDetail from "@/components/(playground)/compliance/transports/transport-detail";
import TransportCreate from "@/components/(playground)/compliance/transports/transport-create";
import { TransportStatusBadge, type EnvironmentOption } from "@/components/(playground)/compliance/transports/parts";
import getMessage from "@/constants/messages";
import { TRANSPORT_STATUSES, type TransportView } from "@/lib/platform/governance/transports/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export const TRANSPORTS_PAGE = "/compliance/transports";

type ListData = {
	transports: TransportView[];
	counts: Record<string, number>;
	environments: EnvironmentOption[];
	names: Record<string, string>;
	canManage: boolean;
	canRequest: boolean;
	userId: string;
	currentDatabaseConfigId: string;
};

const CHIPS = ["", "open", ...TRANSPORT_STATUSES] as const;
const day = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");

export default function Transports() {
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
	const [selected, setSelected] = useState(() => searchParams.get("transport") || "");
	const [creating, setCreating] = useState(false);
	const [version, setVersion] = useState(0);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/transports${status ? `?status=${encodeURIComponent(status)}` : ""}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status]);

	// Another project or environment never shows the previous one's transports.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("transport") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const replaceUrl = (next: { transport?: string; status?: string }) => {
		const params = new URLSearchParams();
		const s = next.status ?? status;
		const t = next.transport ?? selected;
		if (s) params.set("status", s);
		if (t) params.set("transport", t);
		const qs = params.toString();
		router.replace(qs ? `${TRANSPORTS_PAGE}?${qs}` : TRANSPORTS_PAGE, { scroll: false });
	};
	const select = (id: string) => {
		setSelected(id);
		setCreating(false);
		replaceUrl({ transport: id });
	};
	const chooseStatus = (value: string) => {
		setStatus(value);
		replaceUrl({ status: value });
	};

	const list = data as ListData | null;
	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300" data-testid="transports-error">
				<p>{typeof error === "string" ? error : m.TRANSPORT_UI_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!list) return <IntermediateState type="loading" />;

	const counts = list.counts || {};
	const total = Object.values(counts).reduce((s, n) => s + n, 0);
	const readOnly = !list.canRequest && !list.canManage;
	const oneEnvironment = list.environments.length < 2;
	const newButton = list.canRequest ? (
		<DemoReadOnly>
			<Button size="sm" onClick={() => setCreating(true)} disabled={oneEnvironment} title={oneEnvironment ? m.TRANSPORT_UI_ONE_ENVIRONMENT_SHORT : undefined}>
				<Plus className="mr-1.5 h-3.5 w-3.5" />
				{m.TRANSPORT_UI_NEW}
			</Button>
		</DemoReadOnly>
	) : (
		<Button size="sm" disabled title={m.TRANSPORT_UI_READ_ONLY}>
			<Lock className="mr-1.5 h-3.5 w-3.5" />
			{m.TRANSPORT_UI_NEW}
		</Button>
	);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				{/* SHIELD: page standard — the tile shows the transports it counts. */}
<Tile onClick={() => setStatus("submitted")} pressed={status === "submitted"} label={m.TRANSPORT_UI_TILE_AWAITING} value={counts.submitted ?? 0} tone={(counts.submitted ?? 0) > 0 ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={() => setStatus("approved")} pressed={status === "approved"} label={m.TRANSPORT_UI_TILE_APPROVED} value={counts.approved ?? 0} />
				<Tile onClick={() => setStatus("released")} pressed={status === "released"} label={m.TRANSPORT_UI_TILE_RELEASED} value={counts.released ?? 0} tone="text-emerald-700 dark:text-emerald-400" />
				<Tile onClick={() => setStatus("rolled_back")} pressed={status === "rolled_back"} label={m.TRANSPORT_UI_TILE_ROLLED_BACK} value={counts.rolled_back ?? 0} />
				<Tile onClick={() => setStatus("")} pressed={status === ""} label={m.TRANSPORT_UI_TILE_TOTAL} value={total} />
			</div>

			{oneEnvironment ? (
				<p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300" data-testid="transports-one-environment">
					{m.TRANSPORT_UI_ONE_ENVIRONMENT(list.environments[0]?.environment || "production")}
				</p>
			) : null}
			{readOnly ? (
				<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400" data-testid="transports-read-only">
					<Lock className="h-3.5 w-3.5" aria-hidden />
					{m.TRANSPORT_UI_READ_ONLY}
				</p>
			) : null}

			{creating && !oneEnvironment ? (
				<TransportCreate
					environments={list.environments}
					currentDatabaseConfigId={list.currentDatabaseConfigId}
					onCancel={() => setCreating(false)}
					onCreated={(id) => {
						setCreating(false);
						setVersion((v) => v + 1);
						select(id);
					}}
				/>
			) : null}

			<Panel title={m.TRANSPORT_UI_LIST_TITLE} actions={newButton}>
				<div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label={m.TRANSPORT_UI_FILTER}>
					{CHIPS.map((chip) => (
						<button
							key={chip || "all"}
							type="button"
							onClick={() => chooseStatus(chip)}
							aria-pressed={status === chip}
							className={`rounded-full border px-2.5 py-0.5 text-xs ${
								status === chip
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{chip === "" ? m.TRANSPORT_UI_ALL : chip === "open" ? m.TRANSPORT_UI_OPEN : m.TRANSPORT_STATUS_LABELS[chip]}
						</button>
					))}
				</div>
				{!list.transports.length ? (
					<p className="py-6 text-center text-sm text-stone-500 dark:text-stone-400" data-testid="transports-empty">
						{total ? m.TRANSPORT_UI_NO_MATCHES : m.TRANSPORT_UI_EMPTY}
					</p>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800" data-testid="transports-list">
						{list.transports.map((t) => (
							<li key={t.id}>
								<button
									type="button"
									onClick={() => select(t.id)}
									className={`flex w-full items-center gap-3 px-2 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/60 ${selected === t.id ? "bg-stone-50 dark:bg-stone-800/60" : ""}`}
								>
									<span className="w-16 shrink-0 font-mono text-xs text-stone-500 dark:text-stone-400">{t.reference}</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{t.title}</span>
										<span className="flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400">
											{t.sourceEnvironment}
											<ArrowRight className="h-3 w-3" aria-hidden />
											{t.targetEnvironment}
											{" · "}
											{m.TRANSPORT_UI_ITEMS(t.items.length)}
											{" · "}
											{list.names[t.requesterUserId] || t.requesterUserId}
											{" · "}
											{day(t.releasedAt || t.decidedAt || t.submittedAt || t.createdAt)}
										</span>
									</span>
									<TransportStatusBadge status={t.status} />
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400" aria-hidden />
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? (
				<TransportDetail
					id={selected}
					onChanged={() => setVersion((v) => v + 1)}
					onClose={() => {
						setSelected("");
						replaceUrl({ transport: "" });
					}}
				/>
			) : null}
		</div>
	);
}
