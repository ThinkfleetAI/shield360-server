"use client";

// SHIELD: network layer — Layer settings → Network: the security group
// ingress rules the port rules compile to, and, once a cloud firewall
// connector is attached and its groups were read, a dry run of what would
// change in each group. Nothing is applied from here.

import getMessage from "@/constants/messages";
import type { IngressPermission } from "@/lib/platform/connectors/cloud-firewall/types";
import type { EdgeFirewallView, RulesView } from "@/lib/security/rules/view";

const TH = "px-3 py-2 text-left text-xs font-medium text-tertiary";
const TD = "px-3 py-2 align-top font-mono text-xs text-text-secondary";

function Permissions({ list, label }: { list: IngressPermission[]; label: string }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-lg ring-1 ring-border-secondary">
			<table className="w-full" aria-label={label}>
				<thead className="bg-bg-secondary">
					<tr>
						<th className={TH}>{m.SR_NETWORK_COL_PROTOCOL}</th>
						<th className={TH}>{m.SR_NETWORK_COL_PORTS}</th>
						<th className={TH}>{m.SR_NETWORK_COL_SOURCE}</th>
						<th className={TH}>{m.SR_NETWORK_COL_DESCRIPTION}</th>
					</tr>
				</thead>
				<tbody>
					{list.map((p) => (
						<tr key={`${p.protocol}-${p.fromPort}-${p.toPort}-${p.cidr}-${p.description}`} className="border-t border-border-secondary">
							<td className={TD}>{p.protocol.toUpperCase()}</td>
							<td className={TD}>{p.fromPort === p.toPort ? p.fromPort : `${p.fromPort}-${p.toPort}`}</td>
							<td className={TD}>{p.cidr}</td>
							<td className={TD}>{p.description}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** SHIELD: Edge firewall — Edge as a second enforcer of port rules: each instance's listeners, the port rules in force on them, and its issues. */
function EdgeEnforcer({ edge }: { edge: EdgeFirewallView[] | undefined }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2">
			<h4 className="text-sm font-medium text-text-primary">{m.EFW_NETWORK_TITLE}</h4>
			{!edge?.length ? <p className="text-sm text-tertiary">{m.EFW_NETWORK_NONE}</p> : null}
			{(edge ?? []).map((i) => (
				<div key={i.instance} className="flex flex-col gap-1">
					<p className="text-xs font-semibold text-text-secondary">{i.instance}</p>
					{i.issues.map((issue) => (
						<p key={issue} role="alert" className="text-xs text-warning-primary">
							{issue}
						</p>
					))}
					{i.listeners.map((l) => (
						<p key={l.name} className="text-xs text-text-secondary">
							{m.EFW_NETWORK_LISTENER(l.name, l.protocol, l.port, l.state, l.networkRules.length)}
						</p>
					))}
				</div>
			))}
		</div>
	);
}

export default function NetworkPanel({ view, className }: { view: RulesView; className: string }) {
	const m = getMessage();
	const n = view.network;
	return (
		<section className={className} aria-label={m.SR_SETTINGS_NETWORK}>
			<h3 className="text-sm font-semibold text-text-primary">{m.SR_SETTINGS_NETWORK}</h3>
			{view.unavailable.includes("network") ? <p className="text-sm text-warning-primary">{m.SR_NETWORK_UNREADABLE}</p> : null}
			{!n?.attached ? <p className="text-sm text-error-primary">{m.SR_NETWORK_NEEDS_CONNECTOR}</p> : <p className="text-sm text-tertiary">{m.SR_NETWORK_ATTACHED(n.binding?.accountId ?? "", n.binding?.region ?? "", (n.binding?.securityGroupIds ?? []).join(", "))}</p>}
			{!n?.desired.length ? (
				<p className="text-sm text-tertiary">{m.SR_NETWORK_EMPTY}</p>
			) : (
				<>
					<p className="text-sm text-tertiary">{n.attached ? m.SR_NETWORK_DESIRED : m.SR_NETWORK_WOULD_WRITE}</p>
					<Permissions list={n.desired} label={m.SR_NETWORK_DESIRED_LABEL} />
				</>
			)}
			{n?.plan ? (
				<div className="flex flex-col gap-2">
					<h4 className="text-sm font-medium text-text-primary">{m.SR_NETWORK_DRY_RUN}</h4>
					{!n.plan.length ? <p className="text-sm text-tertiary">{m.SR_NETWORK_NO_CHANGE}</p> : null}
					{n.plan.map((c) => (
						<div key={c.groupId} className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-text-secondary">{c.groupId}</p>
							{c.add.length ? <Permissions list={c.add} label={m.SR_NETWORK_ADD(c.groupId)} /> : null}
							{c.add.length ? <p className="text-xs text-success-primary">{m.SR_NETWORK_ADD(c.groupId)}</p> : null}
							{c.remove.length ? <Permissions list={c.remove} label={m.SR_NETWORK_REMOVE(c.groupId)} /> : null}
							{c.remove.length ? <p className="text-xs text-error-primary">{m.SR_NETWORK_REMOVE(c.groupId)}</p> : null}
						</div>
					))}
					<p className="text-xs text-tertiary">{m.SR_NETWORK_NOT_APPLIED}</p>
				</div>
			) : null}
			<EdgeEnforcer edge={n?.edge} />
		</section>
	);
}
