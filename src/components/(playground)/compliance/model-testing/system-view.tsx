"use client";

// SHIELD: model testing — one AI system: when it was last validated and is
// next due (and why), its own revalidation cadence, and a tab per register:
// validations, drift monitoring, material changes, compliance reviews,
// regulatory actions and consumer complaints.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import IntermediateState from "@/components/(playground)/intermediate-state";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import type { SystemTestingRecord } from "@/lib/platform/governance/model-testing";
import { LIMITS, type Register } from "@/lib/platform/governance/model-testing/types";
import { API, call } from "./api";
import { Badge, type FindingOption } from "./fields";
import RegisterPanel from "./register-panel";
import { STATE_TONE } from "./state";
import ValidationPanel from "./validation-panel";

type Payload = {
	system: SystemTestingRecord;
	canManage: boolean;
	options: { assets: { key: string; name: string; type: string }[]; findings: FindingOption[] } | null;
};

const TABS: Register[] = ["validations", "monitoring", "material-changes", "compliance-reviews", "regulatory-actions", "complaints"];

function CadenceControl({ system, onSaved }: { system: SystemTestingRecord; onSaved: () => void }) {
	const m = getMessage();
	const cadence = system.schedule.cadence;
	const [months, setMonths] = useState(String(cadence.months));
	const [busy, setBusy] = useState(false);
	const save = async (clear: boolean) => {
		setBusy(true);
		const result = await call("PUT", `${API}/cadence`, clear ? { assetKey: system.assetKey, clear: true } : { assetKey: system.assetKey, months: Number(months) });
		setBusy(false);
		if (!result.ok) return void toast.error(result.err, { id: "model-testing-cadence" });
		toast.success(m.MODEL_TESTING_SAVED, { id: "model-testing-cadence" });
		onSaved();
	};
	return (
		<DemoReadOnly>
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<label htmlFor="mt-cadence" className="text-xs text-stone-600 dark:text-stone-300">
					{m.MODEL_TESTING_CADENCE_LABEL}
				</label>
				<Input id="mt-cadence" type="number" min={1} max={LIMITS.cadenceMonths} className="h-8 w-20" value={months} onChange={(e) => setMonths(e.target.value)} />
				<Button size="sm" variant="outline" onClick={() => save(false)} disabled={busy}>
					{m.MODEL_TESTING_SAVE}
				</Button>
				{cadence.custom ? (
					<Button size="sm" variant="ghost" onClick={() => save(true)} disabled={busy}>
						{m.MODEL_TESTING_CADENCE_RESET}
					</Button>
				) : null}
			</div>
		</DemoReadOnly>
	);
}

export default function SystemView({ assetKey, reloadKey }: { assetKey: string; reloadKey: string }) {
	const m = getMessage();
	const [payload, setPayload] = useState<Payload | null>(null);
	const [error, setError] = useState("");
	const [version, setVersion] = useState(0);
	const [tab, setTab] = useState<Register>("validations");

	const load = useCallback(async () => {
		const result = await call<Payload>("GET", `${API}?asset=${encodeURIComponent(assetKey)}&options=1`);
		if (!result.ok) return setError(result.err);
		setError("");
		setPayload(result.data);
	}, [assetKey]);
	useEffect(() => {
		load();
	}, [load, version, reloadKey]);
	const changed = useCallback(() => setVersion((v) => v + 1), []);

	if (error && !payload) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (!payload) return <IntermediateState type="loading" />;
	const { system, canManage } = payload;
	const findings = payload.options?.findings ?? [];
	const assetName = payload.options?.assets.find((a) => a.key === assetKey)?.name || system.assetName;
	const s = system.schedule;
	const shared = { assetKey, assetName, canManage, findings, onChanged: changed };

	return (
		<div className="flex flex-col gap-4" data-testid="mt-system">
			<section className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100" title={assetKey}>
							{assetName}
						</h2>
						<Link href={assetHref(assetKey)} className="inline-flex items-center gap-1 text-xs text-stone-600 hover:underline dark:text-stone-300">
							{m.MODEL_TESTING_OPEN_INVENTORY}
							<ArrowUpRight className="h-3 w-3" />
						</Link>
					</div>
					<Badge tone={STATE_TONE[s.state]}>{m.MODEL_TESTING_STATE_LABELS[s.state]}</Badge>
				</div>
				<dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_LAST_VALIDATED}</dt>
						<dd className="text-stone-900 dark:text-stone-100">{s.lastValidated ?? m.MODEL_TESTING_NEVER}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_NEXT_DUE}</dt>
						<dd className="text-stone-900 dark:text-stone-100">
							{s.nextDue ?? m.MODEL_TESTING_DUE_NOW}
							{s.dueReason ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({m.MODEL_TESTING_DUE_REASON[s.dueReason]})</span> : null}
						</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_OPEN_CHANGES}</dt>
						<dd className="text-stone-900 dark:text-stone-100">{s.openChanges}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_CADENCE}</dt>
						<dd className="text-stone-900 dark:text-stone-100">{m.MODEL_TESTING_CADENCE_VALUE(s.cadence.months, s.cadence.custom)}</dd>
					</div>
				</dl>
				{canManage ? (
					<div className="mt-3">
						<CadenceControl key={`${s.cadence.months}:${s.cadence.custom}`} system={system} onSaved={changed} />
					</div>
				) : null}
			</section>

			<Tabs value={tab} onValueChange={(v) => setTab(v as Register)}>
				<TabsList className="h-auto flex-wrap">
					{TABS.map((t) => (
						<TabsTrigger key={t} value={t}>
							{m.MODEL_TESTING_REGISTER_LABELS[t]}
						</TabsTrigger>
					))}
				</TabsList>
				<TabsContent value="validations">
					<ValidationPanel {...shared} records={system.validations} />
				</TabsContent>
				<TabsContent value="monitoring">
					<RegisterPanel {...shared} register="monitoring" records={system.monitoring} />
				</TabsContent>
				<TabsContent value="material-changes">
					<RegisterPanel {...shared} register="material-changes" records={system.materialChanges} />
				</TabsContent>
				<TabsContent value="compliance-reviews">
					<RegisterPanel {...shared} register="compliance-reviews" records={system.complianceReviews} />
				</TabsContent>
				<TabsContent value="regulatory-actions">
					<RegisterPanel {...shared} register="regulatory-actions" records={system.regulatoryActions} />
				</TabsContent>
				<TabsContent value="complaints">
					<RegisterPanel {...shared} register="complaints" records={system.complaints} />
				</TabsContent>
			</Tabs>
		</div>
	);
}
