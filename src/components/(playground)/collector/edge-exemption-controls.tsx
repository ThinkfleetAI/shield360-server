"use client";

// SHIELD: per-route exemptions (cli/internal/edge/route_exemptions.go) — a
// route's decoy hits, automatic IP bans, honeypots and reputation set to
// report only or off, in the Edge WAF settings.

import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import {
	EDGE_EXEMPTION_KINDS,
	EDGE_EXEMPTION_MODES,
	type EdgeExemptionKind,
	type EdgeExemptionMode,
	type EdgeRouteExemptions,
	type EdgeWafRouteSettings,
} from "@/lib/platform/edge/waf-settings";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";
const NONE: EdgeRouteExemptions = { decoys: null, ipBan: null, honeypots: null, reputation: null };

export default function EdgeExemptionControls({
	id,
	value,
	onChange,
	disabled,
}: {
	id: string;
	value: EdgeWafRouteSettings;
	onChange: (v: EdgeWafRouteSettings) => void;
	disabled: boolean;
}) {
	const m = getMessage();
	const current = value.exemptions ?? NONE;
	const set = (kind: EdgeExemptionKind, mode: EdgeExemptionMode | null) => {
		const next = { ...current, [kind]: mode };
		onChange({ ...value, exemptions: Object.values(next).every((x) => x === null) ? null : next });
	};
	return (
		<fieldset className="space-y-1.5 sm:col-span-3" aria-describedby={`${id}-exemptions-hint`}>
			<legend className="text-sm font-medium">{m.EDGE_EXEMPTIONS}</legend>
			<div className="grid gap-3 sm:grid-cols-4">
				{EDGE_EXEMPTION_KINDS.map((kind) => (
					<div key={kind} className="space-y-1.5">
						<Label htmlFor={`${id}-exempt-${kind}`}>{m.EDGE_EXEMPTION_LABELS[kind]}</Label>
						<select
							id={`${id}-exempt-${kind}`}
							className={SELECT}
							disabled={disabled}
							value={current[kind] ?? ""}
							onChange={(e) => set(kind, e.target.value === "" ? null : (e.target.value as EdgeExemptionMode))}
						>
							<option value="">{m.EDGE_EXEMPTION_GLOBAL}</option>
							{EDGE_EXEMPTION_MODES.map((mode) => (
								<option key={mode} value={mode}>
									{m.EDGE_EXEMPTION_MODES_LABELS[mode]}
								</option>
							))}
						</select>
					</div>
				))}
			</div>
			<p id={`${id}-exemptions-hint`} className={MUTED}>
				{m.EDGE_EXEMPTIONS_HINT}
			</p>
		</fieldset>
	);
}
