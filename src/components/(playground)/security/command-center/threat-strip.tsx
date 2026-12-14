"use client";

import { StatTile, type Tone } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import type { SccSnapshot, ThreatLevel } from "@/lib/platform/security-command/shared";

// SHIELD: Security command center — the top strip: the threat level and why,
// then the numbers an analyst checks first. Each tile jumps to the section
// that answers it.

const THREAT_TONE: Record<ThreatLevel, Tone> = { quiet: "good", elevated: "warning", high: "danger", critical: "danger" };

const jump = (id: string) => () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export default function ThreatStrip({ data, loading }: { data: SccSnapshot | null; loading: boolean }) {
	const m = getMessage();
	const s = data?.strip;
	const blocked = s?.series.map((p) => p.blocked) ?? [];
	const monitored = s?.series.map((p) => p.monitored) ?? [];
	const all = s?.series.map((p) => p.blocked + p.monitored) ?? [];
	const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
	const hidden = (v: number | null | undefined) => (v === null ? m.SCC_DENIED_SHORT : null);
	return (
		<div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6" role="group" aria-label={m.SCC_STRIP_LABEL}>
			<StatTile
				label={m.SCC_TILE_THREAT}
				loading={loading}
				value={s ? m.SCC_THREAT_LABELS[s.threat] : ""}
				tone={s ? THREAT_TONE[s.threat] : "neutral"}
				hint={s ? (s.reasons.length ? s.reasons.map((r) => m.SCC_THREAT_REASONS[r]).join(" · ") : m.SCC_THREAT_NONE) : undefined}
				onClick={jump("scc-malicious")}
			/>
			<StatTile
				label={m.SCC_TILE_ACTIVE}
				loading={loading}
				value={s ? `${s.activeNow.toLocaleString()}${s.activeNowCapped ? "+" : ""}` : ""}
				tone={s && s.activeNow > 0 ? "warning" : "neutral"}
				hint={m.SCC_TILE_ACTIVE_HINT}
				spark={{ values: all, label: s ? m.SCC_SPARK_LABEL(sum(all)) : undefined }}
				onClick={jump("scc-who")}
			/>
			<StatTile
				label={m.SCC_TILE_BLOCKED}
				loading={loading}
				value={sum(blocked).toLocaleString()}
				tone="good"
				hint={m.SCC_TILE_BLOCKED_HINT(sum(monitored))}
				spark={{ values: blocked, label: m.SCC_SPARK_LABEL(sum(blocked)) }}
				onClick={jump("scc-blocked")}
			/>
			<StatTile
				label={m.SCC_TILE_IN_FORCE}
				loading={loading}
				unavailable={hidden(s?.blocksInForce)}
				value={(s?.blocksInForce ?? 0).toLocaleString()}
				hint={s?.denyListed !== null && s?.denyListed !== undefined ? m.SCC_TILE_DENY_HINT(s.denyListed) : undefined}
				onClick={jump("scc-respond")}
			/>
			<StatTile
				label={m.SCC_TILE_SEVERE}
				loading={loading}
				unavailable={hidden(s?.openSevere)}
				value={(s?.openSevere ?? 0).toLocaleString()}
				tone={(s?.openSevere ?? 0) > 0 ? "danger" : "neutral"}
				hint={m.SCC_TILE_SEVERE_HINT}
				onClick={jump("scc-malicious")}
			/>
			<StatTile
				label={m.SCC_TILE_WAITING}
				loading={loading}
				unavailable={s && s.pendingDecisions === null && s.awaitingTriage === null ? m.SCC_DENIED_SHORT : null}
				value={((s?.pendingDecisions ?? 0) + (s?.awaitingTriage ?? 0)).toLocaleString()}
				tone={(s?.pendingDecisions ?? 0) + (s?.awaitingTriage ?? 0) > 0 ? "warning" : "neutral"}
				hint={m.SCC_TILE_WAITING_HINT(s?.pendingDecisions ?? null, s?.awaitingTriage ?? null)}
				onClick={jump("scc-respond")}
			/>
		</div>
	);
}
