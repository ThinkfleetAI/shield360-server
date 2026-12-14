"use client";

// SHIELD: Edge firewall rules — the rule editor's fields for an Edge firewall
// rule (Shield360 Edge's stateful packet firewall): direction, protocol,
// ports or ICMP type, Edge priority, IP sets, countries, the instances it is
// sent to, and, for inbound allow rules, sign-in and a connection limit. The
// rule's source addresses and its action are the editor's own fields. The
// routes validate everything again; this only builds the threat.

import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { FIREWALL_DIRECTIONS, FIREWALL_PROTOCOLS, type FirewallDirection, type FirewallProtocol, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";

const SELECT = "h-9 w-full rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const HINT = "text-xs text-tertiary";
const LABEL = "text-sm font-medium text-text-secondary";

export type FwForm = {
	direction: FirewallDirection;
	protocol: FirewallProtocol;
	ports: string;
	icmpType: string;
	priority: string;
	ipSets: string[];
	countries: string;
	instances: string[];
	signedIn: boolean;
	signedInGroups: string;
	newPerMinute: string;
	edgeId: string | null;
};

const words = (text: string) => text.split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);

/** The next free Edge priority in a direction: ten above the highest. */
function nextPriority(draft: SecurityRuleSet, direction: FirewallDirection): number {
	const top = draft.rules.reduce((m, r) => (r.threat.kind === "edge_firewall" && r.threat.direction === direction ? Math.max(m, r.threat.priority) : m), 0);
	return Math.min(top + 10, 99_999);
}

export function fwFormOf(rule: SecurityRule | null, draft: SecurityRuleSet): FwForm {
	const t = rule?.threat.kind === "edge_firewall" ? rule.threat : null;
	return {
		direction: t?.direction ?? "inbound",
		protocol: t?.protocol ?? "tcp",
		ports: !t ? "443" : t.fromPort === null ? "" : t.fromPort === t.toPort ? String(t.fromPort) : `${t.fromPort}-${t.toPort}`,
		icmpType: t?.icmpType === null || t?.icmpType === undefined ? "" : String(t.icmpType),
		priority: String(t?.priority ?? nextPriority(draft, "inbound")),
		ipSets: t?.ipSets ?? [],
		countries: t?.countries.join(" ") ?? "",
		instances: t?.instances ?? [],
		signedIn: !!t && t.signedInGroups !== null,
		signedInGroups: t?.signedInGroups?.join(" ") ?? "",
		newPerMinute: t?.newPerMinute === null || t?.newPerMinute === undefined ? "" : String(t.newPerMinute),
		edgeId: t?.edgeId ?? null,
	};
}

/** The threat as the model parses it (parseRule checks every field). */
export function fwThreatOf(f: FwForm, action: string): Record<string, unknown> {
	const ported = f.protocol === "tcp" || f.protocol === "udp";
	const [from, to] = f.ports.trim() ? f.ports.split("-").map((x) => Number(x.trim())) : [null, null];
	const inboundAllow = f.direction === "inbound" && action === "allow";
	return {
		kind: "edge_firewall",
		direction: f.direction,
		protocol: f.protocol,
		fromPort: ported && from !== null ? from : null,
		toPort: ported && from !== null ? (to === undefined || to === null || Number.isNaN(to) ? from : to) : null,
		icmpType: (f.protocol === "icmp" || f.protocol === "icmpv6") && f.icmpType.trim() ? Number(f.icmpType) : null,
		priority: Number(f.priority),
		ipSets: f.ipSets,
		countries: words(f.countries).map((c) => c.toUpperCase()),
		signedInGroups: inboundAllow && f.signedIn ? words(f.signedInGroups) : null,
		newPerMinute: inboundAllow && f.newPerMinute.trim() ? Number(f.newPerMinute) : null,
		instances: f.instances,
		edgeId: f.edgeId,
	};
}

export default function EdgeFirewallFields({
	value,
	onChange,
	action,
	ipSets,
	instances,
}: {
	value: FwForm;
	onChange: (f: FwForm) => void;
	action: string;
	/** null: the IP sets could not be read. */
	ipSets: string[] | null;
	instances: { id: string; name: string }[];
}) {
	const m = getMessage();
	const set = <K extends keyof FwForm>(k: K, v: FwForm[K]) => onChange({ ...value, [k]: v });
	const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
	const ported = value.protocol === "tcp" || value.protocol === "udp";
	const icmp = value.protocol === "icmp" || value.protocol === "icmpv6";
	const inboundAllow = value.direction === "inbound" && action === "allow";
	const sets = Array.from(new Set([...(ipSets ?? []), ...value.ipSets]));
	return (
		<div className="flex flex-col gap-3">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<label className="flex flex-col gap-1">
					<span className={HINT}>{m.SR_FW_DIRECTION}</span>
					<select aria-label={m.SR_FW_DIRECTION} className={SELECT} value={value.direction} onChange={(e) => set("direction", e.target.value as FirewallDirection)}>
						{FIREWALL_DIRECTIONS.map((d) => (
							<option key={d} value={d}>
								{m.SR_FW_DIRECTION_LABELS[d]}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1">
					<span className={HINT}>{m.SR_FW_PROTOCOL}</span>
					<select aria-label={m.SR_FW_PROTOCOL} className={SELECT} value={value.protocol} onChange={(e) => set("protocol", e.target.value as FirewallProtocol)}>
						{FIREWALL_PROTOCOLS.map((p) => (
							<option key={p} value={p}>
								{m.NFW_PROTOCOLS[p]}
							</option>
						))}
					</select>
				</label>
				<Input size="sm" type="number" label={m.SR_FW_PRIORITY} hint={m.SR_FW_PRIORITY_HINT} value={value.priority} onChange={(v) => set("priority", v.replace(/\D/g, ""))} />
			</div>
			{ported ? <Input size="sm" label={m.SR_FW_PORTS} hint={m.SR_FW_PORTS_HINT} value={value.ports} onChange={(v) => set("ports", v.replace(/[^\d-]/g, ""))} maxLength={11} /> : null}
			{icmp ? <Input size="sm" label={m.SR_FW_ICMP_TYPE} hint={m.SR_FW_ICMP_TYPE_HINT} value={value.icmpType} onChange={(v) => set("icmpType", v.replace(/\D/g, ""))} maxLength={3} /> : null}
			<div className="flex flex-col gap-1.5">
				<span className={LABEL}>{m.SR_FW_IP_SETS}</span>
				{sets.length ? (
					<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_FW_IP_SETS}>
						{sets.map((g) => (
							<Button key={g} size="xs" color={value.ipSets.includes(g) ? "primary" : "secondary"} onPress={() => set("ipSets", toggle(value.ipSets, g))}>
								{g}
							</Button>
						))}
					</div>
				) : (
					<p className={HINT}>{m.SR_FW_NO_IP_SETS}</p>
				)}
				<p className={HINT}>{m.SR_FW_IP_SETS_HINT}</p>
			</div>
			<Input size="sm" label={m.SR_FW_COUNTRIES} value={value.countries} onChange={(v) => set("countries", v)} />
			<div className="flex flex-col gap-1.5">
				<span className={LABEL}>{m.SR_FW_INSTANCES}</span>
				<div className="flex flex-wrap gap-2" role="group" aria-label={m.SR_FW_INSTANCES}>
					<Button size="xs" color={value.instances.length ? "secondary" : "primary"} onPress={() => set("instances", [])}>
						{m.SR_FW_ALL_INSTANCES}
					</Button>
					{instances.map((i) => (
						<Button key={i.id} size="xs" color={value.instances.includes(i.id) ? "primary" : "secondary"} onPress={() => set("instances", toggle(value.instances, i.id))}>
							{i.name}
						</Button>
					))}
				</div>
				<p className={HINT}>{m.SR_FW_INSTANCES_HINT}</p>
			</div>
			{inboundAllow ? (
				<div className="flex flex-col gap-2 rounded-lg p-3 ring-1 ring-border-secondary">
					<Toggle size="sm" label={m.SR_FW_SIGNED_IN} isSelected={value.signedIn} onChange={(v) => set("signedIn", v)} />
					{value.signedIn ? <Input size="sm" label={m.SR_FW_SIGNED_IN_GROUPS} value={value.signedInGroups} onChange={(v) => set("signedInGroups", v)} /> : null}
					<Input size="sm" type="number" label={m.SR_FW_RATE} value={value.newPerMinute} onChange={(v) => set("newPerMinute", v.replace(/\D/g, ""))} />
				</div>
			) : (
				<p className={HINT}>{m.SR_FW_INBOUND_ALLOW_ONLY}</p>
			)}
		</div>
	);
}
