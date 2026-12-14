"use client";

// SHIELD: RASP checks in the rules engine — the editor's attack category
// picker, grouped by the layers that can act on each category (Edge WAF and
// RASP, RASP only, Edge only), with the chosen one's "Works at" badges and
// what it catches in plain words. Presentation only: the compiler decides
// what each layer does and says so on the rule.

import { Badge } from "@/components/base/badges/badges";
import getMessage from "@/constants/messages";
import { CATEGORY_GROUPS, categoryGroup, categoryLayers, raspReportsOnly } from "@/lib/security/rules/compile";
import { ATTACK_CATEGORIES, type AttackCategory, type RuleLayer } from "@/lib/security/rules/model";

const LAYER_COLOR = { edge: "blue", rasp: "brand", sdk_guard: "gray", network: "purple", host: "gray", sdk_defend: "indigo", edge_firewall: "orange" } as const;

export function LayerBadges({ layers, label }: { layers: readonly RuleLayer[]; label?: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap items-center gap-1" aria-label={label ?? m.SR_WORKS_AT}>
			{label ? <span className="text-xs text-tertiary">{label}</span> : null}
			{layers.map((l) => (
				<Badge key={l} size="sm" color={LAYER_COLOR[l]}>
					{m.SR_LAYER_LABELS[l]}
				</Badge>
			))}
		</div>
	);
}

export default function CategoryPicker({ value, onChange, className }: { value: AttackCategory; onChange: (c: AttackCategory) => void; className: string }) {
	const m = getMessage();
	const hint = m.SR_CATEGORY_HINTS[value];
	return (
		<div className="flex flex-col gap-1.5">
			<select aria-label={m.SR_FIELD_CATEGORY} className={className} value={value} onChange={(e) => onChange(e.target.value as AttackCategory)}>
				{CATEGORY_GROUPS.map((g) => {
					const list = ATTACK_CATEGORIES.filter((c) => categoryGroup(c) === g);
					return list.length ? (
						<optgroup key={g} label={m.SR_CATEGORY_GROUP_LABELS[g]}>
							{list.map((c) => (
								<option key={c} value={c}>
									{m.SR_CATEGORY_LABELS[c]}
								</option>
							))}
						</optgroup>
					) : null;
				})}
			</select>
			<LayerBadges layers={categoryLayers(value)} label={m.SR_WORKS_AT} />
			{hint ? <p className="text-xs text-tertiary">{hint}</p> : null}
			{raspReportsOnly(value) ? <p className="text-xs text-warning-primary">{m.SR_REPORTS_ONLY_AT_RASP}</p> : null}
		</div>
	);
}
