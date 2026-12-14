"use client";

// SHIELD: Edge firewall rules — Protection settings → Edge firewall: the IP
// sets (named address lists) Edge firewall rules can name as their peer, and
// what each Edge instance's packet firewall reports. The rules themselves are
// rows of the Rules table (the link opens them). The route authorizes,
// validates and refuses removing a set a rule still names; Edge enforces.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { NetworkFirewallReported } from "@/components/(playground)/collector/edge-network-firewall-settings";
import getMessage from "@/constants/messages";
import type { NfwGroup, ReportedNetworkFirewall } from "@/lib/platform/edge/network-firewall";
import { IP_SETS_API } from "@/lib/security/rules/moved";
import { EDGE_FIREWALL_RULES_HREF } from "@/lib/security/rules/view";
import { api } from "./rule-text";

const AREA = "w-full rounded-lg bg-bg-primary px-3 py-2 font-mono text-xs text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand";
const HINT = "text-xs text-tertiary";

type View = { ipSets: NfwGroup[]; movedAt: string | null; instances: { id: string; name: string; status: string; version: string; networkFirewall: ReportedNetworkFirewall | null }[] };
type Draft = { key: number; name: string; description: string; addresses: string };

let seq = 0;
const toDraft = (g: NfwGroup): Draft => ({ key: ++seq, name: g.name, description: g.description, addresses: g.addresses.join("\n") });
const words = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export default function EdgeIpSets({ canEdit }: { canEdit: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [failed, setFailed] = useState(false);
	const [drafts, setDrafts] = useState<Draft[]>([]);
	const [saving, setSaving] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const load = useCallback(async () => {
		const res = await api<View>("GET", IP_SETS_API);
		if (!res.ok) {
			setFailed(true);
			return;
		}
		setFailed(false);
		// A view missing a part is read as empty, never as a crash.
		const next: View = { ipSets: Array.isArray(res.data?.ipSets) ? res.data.ipSets : [], movedAt: typeof res.data?.movedAt === "string" ? res.data.movedAt : null, instances: Array.isArray(res.data?.instances) ? res.data.instances : [] };
		setView(next);
		setDrafts(next.ipSets.map(toDraft));
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	const save = async () => {
		setSaving(true);
		const res = await api<{ ipSets: NfwGroup[] }>("PUT", IP_SETS_API, { ipSets: drafts.map((d) => ({ name: d.name.trim(), description: d.description, addresses: words(d.addresses) })) });
		setSaving(false);
		if (!res.ok) {
			setProblem(res.err);
			return;
		}
		setProblem(null);
		toast.success(m.SR_IP_SETS_SAVED);
		await load();
	};

	if (failed && !view) {
		return (
			<div role="alert" className="flex flex-col items-start gap-3 rounded-xl p-4 ring-1 ring-border-secondary">
				<p className="text-sm text-error-primary">{m.SR_IP_SETS_LOAD_FAILED}</p>
				<Button size="sm" color="secondary" onPress={() => void load()}>
					{m.SR_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className="text-sm text-tertiary">{m.SR_LOADING}</p>;
	const disabled = !canEdit || saving;
	return (
		<div className="flex flex-col gap-4 rounded-xl p-4 ring-1 ring-border-secondary">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-semibold text-text-primary">{m.NFW_TITLE}</h3>
				<Link href={EDGE_FIREWALL_RULES_HREF} className="text-sm font-medium text-brand-secondary underline-offset-2 hover:underline">
					{m.SR_EDGE_FIREWALL_RULES_LINK}
				</Link>
			</div>
			{view.movedAt ? <p className={HINT}>{m.SR_EDGE_FIREWALL_MOVED(new Date(view.movedAt).toLocaleString())}</p> : null}
			<section className="flex flex-col gap-2" aria-label={m.NFW_REPORTED_TITLE}>
				<h4 className="text-xs font-medium text-tertiary">{m.NFW_REPORTED_TITLE}</h4>
				<NetworkFirewallReported instances={view.instances} />
			</section>
			<section className="flex flex-col gap-2" aria-label={m.SR_IP_SETS_TITLE}>
				<h4 className="text-xs font-medium text-tertiary">{m.SR_IP_SETS_TITLE}</h4>
				<p className={HINT}>{m.SR_IP_SETS_HINT}</p>
				{!drafts.length ? <p className={HINT}>{m.SR_IP_SETS_EMPTY}</p> : null}
				{drafts.map((d) => (
					<div key={d.key} className="grid grid-cols-1 gap-2 rounded-lg p-2 ring-1 ring-border-secondary md:grid-cols-[12rem_1fr_auto]">
						<Input size="sm" aria-label={m.SR_IP_SET_NAME} placeholder="web-servers" value={d.name} isDisabled={disabled} onChange={(v) => setDrafts(drafts.map((x) => (x.key === d.key ? { ...x, name: v } : x)))} />
						<textarea
							aria-label={m.SR_IP_SET_ADDRESSES}
							rows={2}
							className={AREA}
							value={d.addresses}
							placeholder="10.0.1.0/24"
							spellCheck={false}
							disabled={disabled}
							onChange={(e) => setDrafts(drafts.map((x) => (x.key === d.key ? { ...x, addresses: e.target.value } : x)))}
						/>
						<Button size="xs" color="tertiary" iconLeading={Trash2} aria-label={m.SR_IP_SET_REMOVE(d.name)} isDisabled={disabled} onPress={() => setDrafts(drafts.filter((x) => x.key !== d.key))} />
					</div>
				))}
				{problem ? (
					<p role="alert" className="text-sm text-error-primary">
						{problem}
					</p>
				) : null}
				{canEdit ? (
					<div className="flex justify-between gap-2">
						<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={disabled} onPress={() => setDrafts([...drafts, { key: ++seq, name: "", description: "", addresses: "" }])}>
							{m.SR_IP_SET_ADD}
						</Button>
						<Button size="sm" color="primary" isLoading={saving} isDisabled={disabled} onPress={() => void save()}>
							{m.SR_IP_SETS_SAVE}
						</Button>
					</div>
				) : (
					<p className={HINT}>{m.SR_READ_ONLY}</p>
				)}
			</section>
		</div>
	);
}
