"use client";

/**
 * SHIELD: dynamic honeypots on WAF & RASP → Edge instances (#honeypots). One
 * switch, the mode (with "block on trap hit" as the one-click recommended
 * setting), what each Edge instance reports, the last day's hit timeline,
 * and each actor's trail, with actors seen from more than one address
 * called out. The route authorizes and validates; Edge enforces.
 *
 * SHIELD: Edge firewall rules — set in Security → Rules → Protection settings
 * → Honeypots now (PUT /api/security/rules/honeypots). On the Edge screen
 * this card is read only (`readOnly`), with a banner leading there.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Radar } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Sparkline } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import MovedBanner from "@/components/(playground)/security/rules/moved-banner";
import { HONEYPOTS_API } from "@/lib/security/rules/moved";
import { settingsHref } from "@/lib/security/rules/view";
import { HONEYPOT_MODES, type HoneypotMode, type HoneypotSettings, type HoneypotView, type ReportedHoneypots } from "@/lib/platform/edge/honeypots";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";

type View = { settings: HoneypotSettings; instances: { id: string; name: string; status: string; honeypots: ReportedHoneypots | null }[]; view: HoneypotView | null; viewFailed: boolean };

/** 24 hourly values, oldest first, from the view's hour buckets. */
function hourly(view: HoneypotView): number[] {
	const by = new Map(view.timeline.map((t) => [t.hour, t.hits]));
	const out: number[] = [];
	const now = Date.now();
	for (let i = 23; i >= 0; i--) {
		const key = new Date(now - i * 3600_000).toISOString().replace("T", " ").slice(0, 13);
		out.push(by.get(key) ?? 0);
	}
	return out;
}

export default function EdgeHoneypots({ reloadKey, readOnly = false }: { reloadKey: string; readOnly?: boolean }) {
	const m = getMessage();
	const [draft, setDraft] = useState<HoneypotSettings>({ enabled: false, mode: "monitor" });
	const { data, error, isLoading, fireRequest } = useFetchWrapper<View>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ settings: HoneypotSettings }>();
	// SHIELD: Edge firewall rules — the old route reads only; changes go to the Rules page's route.
	const load = useCallback(() => fireRequest({ requestType: "GET", url: readOnly ? "/api/edge/honeypots" : HONEYPOTS_API }), [fireRequest, readOnly]);

	useEffect(() => {
		load();
	}, [load, reloadKey]);
	useEffect(() => {
		if (data) setDraft(data.settings);
	}, [data]);

	const put = (next: HoneypotSettings) => {
		if (readOnly) return;
		setDraft(next);
		save({
			requestType: "PUT",
			url: HONEYPOTS_API,
			body: JSON.stringify(next),
			successCb: () => {
				toast.success(m.HP_SAVED);
				load();
			},
			failureCb: (err?: string) => {
				toast.error(err || m.OPERATION_FAILED);
				if (data) setDraft(data.settings);
			},
		});
	};

	const view = data?.view ?? null;
	return (
		<Card className="w-full max-w-4xl" id="honeypots">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Radar className="size-4" />
					{m.HP_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.HP_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-4">
				{readOnly ? <MovedBanner text={m.SR_MOVED_BANNER_HONEYPOTS} href={settingsHref("honeypots")} linkText={m.SR_MOVED_OPEN_SETTINGS} /> : null}
				{isLoading && !data ? (
					<div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />
				) : error && !data ? (
					<div className="flex items-center justify-between gap-4">
						<p className="text-sm text-red-600 dark:text-red-400">{m.HP_LOAD_FAILED}</p>
						<Button size="sm" variant="outline" onClick={load}>
							{m.EDGE_RETRY}
						</Button>
					</div>
				) : data ? (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<label className="flex items-center gap-2 text-sm font-medium">
								<Switch checked={draft.enabled} onCheckedChange={(v) => put({ ...draft, enabled: v })} disabled={saving || readOnly} aria-label={m.HP_ENABLED} />
								{m.HP_ENABLED}
								{saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
							</label>
							<label className="flex items-center gap-2 text-sm">
								{m.HP_MODE}
								<select className="h-8 rounded-md border border-stone-200 bg-transparent px-2 text-sm dark:border-stone-800" value={draft.mode} onChange={(e) => put({ ...draft, mode: e.target.value as HoneypotMode })} disabled={saving || readOnly || !draft.enabled}>
									{HONEYPOT_MODES.map((md) => (
										<option key={md} value={md}>
											{m.HP_MODES[md]}
										</option>
									))}
								</select>
							</label>
						</div>
						<p className={MUTED}>{m.HP_ENABLED_HINT}</p>
						{/* SHIELD: crawler handling — the owner's rule: every hit blocks, whoever the client is. */}
						<p className={MUTED}>{m.CRAWL_DECOY_RULE_NOTE}</p>
						{draft.enabled && draft.mode !== "block" && !readOnly ? (
							<div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
								<Button size="sm" onClick={() => put({ ...draft, mode: "block" })} disabled={saving}>
									{m.HP_RECOMMEND}
								</Button>
								<span className={MUTED}>{m.HP_RECOMMEND_HINT}</span>
							</div>
						) : null}
						<section className="space-y-2" aria-label={m.HP_INSTANCES}>
							<h4 className="text-sm font-medium">{m.HP_INSTANCES}</h4>
							{data.instances.some((i) => i.honeypots) ? (
								<ul className="space-y-1">
									{data.instances
										.filter((i) => i.honeypots)
										.map((i) => {
											const h = i.honeypots as ReportedHoneypots;
											return (
												<li key={i.id} className="text-sm">
													<span className="font-medium">{i.name}</span> <span className={MUTED}>{m.HP_INSTANCE_SUMMARY({ mode: h.mode, crumbs: h.crumbs, ports: h.ports.length, hits: h.hits, blocked: h.blocked })}</span>
													{h.issues.map((x) => (
														<p key={x} role="alert" className="text-sm text-amber-700 dark:text-amber-400">
															{x}
														</p>
													))}
												</li>
											);
										})}
								</ul>
							) : (
								<p className={MUTED}>{m.HP_NO_INSTANCES}</p>
							)}
						</section>
						<section className="space-y-2" aria-label={m.HP_ACTORS}>
							{data.viewFailed ? <p className="text-sm text-amber-700 dark:text-amber-400">{m.HP_HITS_FAILED}</p> : null}
							{view ? (
								<>
									<div className="flex flex-wrap items-center gap-3">
										<Sparkline values={hourly(view)} tone={view.total ? "danger" : "neutral"} label={m.HP_TIMELINE(view.total)} />
										<span className="text-sm">{m.HP_TIMELINE(view.total)}</span>
										{([1, 2, 3, 4] as const).map((l) =>
											view.byLevel[l] ? (
												<Badge key={l} variant="outline">
													{m.HP_LEVELS[l]}: {view.byLevel[l]}
												</Badge>
											) : null
										)}
									</div>
									{/* SHIELD: crawler handling — crumbs served to one client and used by another: both blocked. */}
									{view.leaks?.length ? (
										<div className="space-y-1" aria-label={m.CRAWL_LEAKS_TITLE}>
											<h4 className="text-sm font-medium">{m.CRAWL_LEAKS_TITLE}</h4>
											<ul className="space-y-1">
												{view.leaks.map((l) => (
													<li key={`${l.owner}|${l.usedBy}`} className="text-sm text-red-700 dark:text-red-400">
														<span className="font-mono text-xs">{l.time.slice(11, 19)}</span> {m.CRAWL_LEAK_LINE(l.from || m.CRAWL_LEAK_UNKNOWN, l.usedBy || m.CRAWL_LEAK_UNKNOWN, l.blocked)}
													</li>
												))}
											</ul>
										</div>
									) : null}
									<h4 className="text-sm font-medium">{m.HP_ACTORS}</h4>
									{!view.actors.length ? <p className={MUTED}>{m.HP_NO_HITS}</p> : null}
									<ul className="space-y-2">
										{view.actors.map((a) => (
											<li key={a.id} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
												<p className="flex flex-wrap items-center gap-2 text-sm">
													<span className="font-mono text-xs">{a.clients.slice(0, 3).join(", ")}</span>
													{/* SHIELD: honeypot controls — a simulated run: the reserved test identity, nothing blocked. */}
													{a.test ? <Badge variant="outline">{m.HPC_TEST_BADGE}</Badge> : null}
													{a.linked ? (
														<Badge variant="outline" className="text-red-600 dark:text-red-400">
															{m.HP_LINKED(a.clients.length)}
														</Badge>
													) : null}
													{a.plantedOn ? <Badge variant="outline">{m.HP_PLANTED_ON(a.plantedOn)}</Badge> : null}
													{a.crossLayer ? (
														<Badge variant="outline" className="text-red-600 dark:text-red-400">
															{m.HP_CROSS_LAYER}
														</Badge>
													) : null}
												</p>
												<p className={MUTED}>{m.HP_ACTOR_SUMMARY({ hits: a.hits, clients: a.clients.length, level: a.maxLevel, blocked: a.blocked })}</p>
												<details className="mt-1">
													<summary className={`${MUTED} cursor-pointer`}>{m.HP_TRAIL}</summary>
													<ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs">
														{a.trail.map((s, i) => (
															<li key={i}>
																<span className="font-mono">{s.time.slice(11, 19)}</span> {m.HP_TRAIL_STEP(s)}
															</li>
														))}
													</ol>
												</details>
											</li>
										))}
									</ul>
								</>
							) : null}
						</section>
					</>
				) : null}
			</CardContent>
		</Card>
	);
}
