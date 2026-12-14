"use client";

/**
 * SHIELD: risk scoring — one entity's score and its strongest factors, for
 * an entity panel (the command center's client panel). Shows nothing while it
 * loads or when the entity has no score; the Risk page explains the method.
 */

import Link from "next/link";
import getMessage from "@/constants/messages";
import { clientNetworkOf, RISK_API, RISK_PATH, type EntityScore, type EntityType } from "@/lib/security/risk/score";
import { useJson } from "./api";
import { ScoreBar } from "./score-bar";

export default function EntityRisk({ type, value }: { type: EntityType; value: string | null | undefined }) {
	const m = getMessage();
	const key = type === "client_network" && value ? (clientNetworkOf(value.split("/")[0]) ?? value) : value;
	const view = useJson<{ entity: EntityScore | null }>(key ? `${RISK_API}?type=${type}&key=${encodeURIComponent(key)}` : null);
	const e = view.data?.entity;
	if (!e || !Array.isArray(e.factors)) return null;
	return (
		<div className="flex flex-col gap-1 rounded-lg bg-bg-secondary p-2">
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium text-tertiary">{m.RISK_SCORE_LABEL}</span>
				<ScoreBar score={e.score} />
			</div>
			<ul className="text-xs text-text-secondary">
				{e.factors.slice(0, 3).map((f) => (
					<li key={f.category}>{m.RISK_FACTOR_SHORT(m.ENTITY_RISK_CATEGORY_LABELS[f.category] ?? f.category, f.points)}</li>
				))}
			</ul>
			{/* SHIELD: risk drill-down — every factor and item behind this score. */}
			<Link href={`${RISK_PATH}?et=${type}&ek=${encodeURIComponent(e.entityKey)}`} className="text-xs font-medium text-brand-secondary hover:underline">
				{m.RISKD_SEE_WHY}
			</Link>
		</div>
	);
}
