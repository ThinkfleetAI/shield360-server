"use client";

/**
 * SHIELD: one Live view — Security → Live with a direction switch:
 * Inbound (the live connection map of this environment), Outbound (what the
 * agents and computers call out to, for this environment or the whole
 * organization) and Both (the two joined into paths).
 *
 * Each tab shows only when the person may see that direction's data
 * (/api/security/live/directions answers with the same checks the data
 * routes make; those routes still check on every read). `?view=` picks the
 * tab and `?scope=` the outbound scope; a link without `view` opens the first
 * tab the person has, so replay links (`?replay=&t=`) keep opening Inbound.
 */

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Note } from "@/components/(playground)/command-center/frame/parts";
import LiveTraffic from "@/components/(playground)/traffic/live-traffic";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import {
	LIVE_DIRECTIONS,
	LIVE_SCOPE_PARAM,
	LIVE_VIEW_PARAM,
	OUTBOUND_SCOPES,
	DEFAULT_OUTBOUND_SCOPE,
	directionsFor,
	parseOutboundScope,
	resolveDirection,
	withDirection,
	type LiveDirection,
	type LiveDirectionAccess,
	type OutboundScope,
} from "@/lib/security/live/directions";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import AttackMapView from "./attack-map";
import LiveBoth from "./live-both";
import LiveConnectionMap from "./live-connection-map";

export const LIVE_DIRECTIONS_API = "/api/security/live/directions";

type AccessState = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; access: LiveDirectionAccess };

/** What the person may open, asked once per visit. */
export function useLiveDirections(): AccessState & { retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<AccessState>({ status: "loading" });
	const [nonce, setNonce] = useState(0);
	useEffect(() => {
		let gone = false;
		setState({ status: "loading" });
		(async () => {
			try {
				const response = await fetch(LIVE_DIRECTIONS_API, { method: "GET", headers: getRequestHeaders() });
				const body = (await response.json().catch(() => ({}))) as { data?: Partial<LiveDirectionAccess>; err?: string };
				if (gone) return;
				if (response.status === 401 || response.status === 403) {
					setState({ status: "ready", access: { inbound: false, outbound: false } });
					return;
				}
				if (!response.ok || !body.data) throw new Error(body.err || m.LIVE_VIEW_ACCESS_FAILED);
				setState({ status: "ready", access: { inbound: body.data.inbound === true, outbound: body.data.outbound === true } });
			} catch (err) {
				if (!gone) setState({ status: "error", error: err instanceof Error && err.message ? err.message : m.LIVE_VIEW_ACCESS_FAILED });
			}
		})();
		return () => {
			gone = true;
		};
	}, [nonce, m]);
	const retry = useCallback(() => setNonce((n) => n + 1), []);
	return { ...state, retry };
}

/** "This environment" or "Whole organization", for the outbound direction. */
export function ScopePicker({ scope, onScope }: { scope: OutboundScope; onScope: (s: OutboundScope) => void }) {
	const m = getMessage();
	return (
		<div className="flex items-center gap-1" role="group" aria-label={m.LIVE_VIEW_SCOPE_LABEL} title={m.LIVE_VIEW_SCOPE_HINTS[scope]}>
			{OUTBOUND_SCOPES.map((s) => (
				<Button key={s} size="xs" color={s === scope ? "primary" : "secondary"} aria-pressed={s === scope} onPress={() => onScope(s)}>
					{m.LIVE_VIEW_SCOPES[s]}
				</Button>
			))}
		</div>
	);
}

export default function LiveView() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const directions = useLiveDirections();
	// Read from the address on arrival (and kept in step when the person switches).
	const [query, setQuery] = useState<{ view: string | null; scope: string | null } | null>(null);
	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		setQuery({ view: params.get(LIVE_VIEW_PARAM), scope: params.get(LIVE_SCOPE_PARAM) });
	}, []);

	const allowed = directions.status === "ready" ? directionsFor(directions.access) : [];
	const view = query ? resolveDirection(query.view, allowed) : null;
	const scope = parseOutboundScope(query?.scope) ?? DEFAULT_OUTBOUND_SCOPE;

	const go = (next: LiveDirection, nextScope: OutboundScope = scope) => {
		setQuery({ view: next, scope: next === "outbound" ? nextScope : null });
		const search = withDirection(window.location.search, next, next === "outbound" ? nextScope : null);
		router.replace(`${pathname ?? ""}?${search}`, { scroll: false });
	};

	if (directions.status === "loading" || !query) {
		return (
			<div role="status">
				<Note>{m.LIVE_VIEW_LOADING}</Note>
			</div>
		);
	}
	if (directions.status === "error") {
		return (
			<div role="alert" className="flex items-center gap-2">
				<Note tone="danger">{directions.error}</Note>
				<Button size="xs" color="secondary" onPress={directions.retry}>
					{m.SLV_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <Note>{m.LIVE_VIEW_DENIED}</Note>;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-3">
				<div role="tablist" aria-label={m.LIVE_VIEW_DIRECTION_LABEL} className="inline-flex rounded-lg bg-bg-primary p-0.5 ring-1 ring-border-secondary">
					{LIVE_DIRECTIONS.filter((d) => allowed.includes(d)).map((d) => (
						<button
							key={d}
							type="button"
							role="tab"
							id={`live-tab-${d}`}
							aria-selected={d === view}
							aria-controls="live-direction-panel"
							title={m.LIVE_VIEW_DIRECTION_HINTS[d]}
							onClick={() => go(d)}
							className={cx(
								"rounded-md px-3 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-brand",
								d === view ? "bg-bg-brand-solid text-white" : "text-secondary hover:bg-bg-secondary"
							)}
						>
							{m.LIVE_VIEW_DIRECTIONS[d]}
						</button>
					))}
				</div>
				<p className="text-xs text-tertiary">{view === "outbound" ? m.LIVE_VIEW_SCOPE_HINTS[scope] : m.LIVE_VIEW_DIRECTION_HINTS[view]}</p>
			</div>
			{!(directions.access.inbound && directions.access.outbound) ? <p className="text-xs text-tertiary">{m.LIVE_VIEW_ONE_DIRECTION}</p> : null}
			<div id="live-direction-panel" role="tabpanel" aria-labelledby={`live-tab-${view}`}>
				{view === "inbound" ? (
					<FeatureAccess access="compliance.dataprotection.view" requireProject>
						<LiveConnectionMap />
					</FeatureAccess>
				) : view === "map" ? (
					<FeatureAccess access="compliance.dataprotection.view" requireProject>
						<AttackMapView />
					</FeatureAccess>
				) : view === "outbound" ? (
					<LiveTraffic key={scope} scope={scope} scopeControl={<ScopePicker scope={scope} onScope={(s) => go("outbound", s)} />} />
				) : (
					<LiveBoth />
				)}
			</div>
		</div>
	);
}
