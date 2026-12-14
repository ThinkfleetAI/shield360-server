"use client";

// SHIELD: SLO burn-rate rules — the rule form's fields: which SLO, and
// whether to alert on the page tiers, the ticket tier or both.

import getMessage from "@/constants/messages";
import { Field, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { ALERT_TIERS, type AlertTier, type SloListView } from "@/lib/slo/shared";

type Params = Record<string, unknown>;

export default function SloBurnRuleFields({ params, onChange }: { params: Params; onChange: (p: Params) => void }) {
	const m = getMessage();
	const [load] = useAlertsData<SloListView>("/api/telemetry/slos");
	const alertOn = Array.isArray(params.alertOn) ? (params.alertOn as AlertTier[]) : [...ALERT_TIERS];
	const toggle = (tier: AlertTier) => {
		const next = alertOn.includes(tier) ? alertOn.filter((t) => t !== tier) : [...alertOn, tier];
		onChange({ ...params, alertOn: next });
	};
	return (
		<div className="space-y-2">
			<Field label={m.ALERTS_FIELD_SLO} help={load.state === "ready" && !load.data.items.length ? m.ALERTS_FIELD_SLO_NONE : undefined}>
				<select className={SELECT_CLASSES} value={String(params.sloId || "")} onChange={(e) => onChange({ ...params, sloId: e.target.value })}>
					<option value="">{load.state === "loading" ? m.ALERTS_LOADING : m.ALERTS_FIELD_SLO_PICK}</option>
					{load.state === "ready"
						? load.data.items.map((s) => (
								<option key={s.id} value={s.id}>
									{`${s.name} (${s.service})`}
								</option>
							))
						: null}
				</select>
			</Field>
			<fieldset className="space-y-1 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_SLO_TIERS}</legend>
				{ALERT_TIERS.map((tier) => (
					<label key={tier} className="flex items-start gap-2">
						<input type="checkbox" className="mt-1" checked={alertOn.includes(tier)} onChange={() => toggle(tier)} />
						<span>
							{m.SLO_TIER_LABELS[tier]}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.SLO_TIER_HELP[tier]}</span>
						</span>
					</label>
				))}
			</fieldset>
		</div>
	);
}
