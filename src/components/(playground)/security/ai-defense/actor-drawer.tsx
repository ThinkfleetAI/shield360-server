"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Note } from "@/components/(playground)/command-center/frame/parts";
import { ago } from "@/components/(playground)/security/command-center/format";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { AID_API, type ActorKind, type AidActorTimeline } from "@/lib/platform/ai-defense/shared";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: AI Defense command center — one actor's last day in a side panel:
// an agent identity's kill switch records, gateway calls, refused decisions
// and approvals, or an inbound operator's calls. Each event links to the
// Security page that shows it; nothing here leaves the Security workspace.

export type ActorRef = { kind: ActorKind; id: string } | null;

export default function ActorDrawer({ actor, now, onClose }: { actor: ActorRef; now: number; onClose: () => void }) {
	const m = getMessage();
	const [data, setData] = useState<AidActorTimeline | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	useEffect(() => {
		setData(null);
		setError(null);
		if (!actor) return;
		let live = true;
		setLoading(true);
		fetch(`${AID_API}/actor?${new URLSearchParams({ kind: actor.kind, id: actor.id }).toString()}`, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (response) => {
				const body = (await response.json().catch(() => ({}))) as { data?: AidActorTimeline; err?: string };
				if (!live) return;
				if (!response.ok || !body.data) setError(body.err ?? m.AID_DRILL_FAILED);
				else setData(body.data);
			})
			.catch(() => live && setError(m.AID_DRILL_FAILED))
			.finally(() => live && setLoading(false));
		return () => {
			live = false;
		};
	}, [actor, m.AID_DRILL_FAILED]);

	return (
		<Sheet open={!!actor} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-md">
				<div className="flex flex-col gap-3">
					<SheetHeader>
						<SheetTitle className="text-base">{data ? m.AID_DRILL_TITLE(data.name) : actor?.id}</SheetTitle>
						<SheetDescription>{data ? <Link href={data.href} className="font-medium text-brand-secondary hover:underline">{m.AID_DRILL_OPEN}</Link> : null}</SheetDescription>
					</SheetHeader>
					{loading ? <div className="h-32 animate-pulse rounded-lg bg-bg-tertiary" aria-busy /> : null}
					{error ? <Note tone="danger">{error}</Note> : null}
					{data && !data.events.length ? <Note>{m.AID_DRILL_EMPTY}</Note> : null}
					{data && data.events.length ? (
						<ol className="flex flex-col gap-2 border-l border-border-secondary pl-3">
							{data.events.map((e, i) => (
								<li key={`${e.at}:${i}`} className="flex flex-col gap-0.5 text-xs">
									<span className="text-[11px] text-quaternary">
										{m.AID_DRILL_KIND[e.kind]} · {ago(e.at, now)}
									</span>
									<span className="text-secondary">
										{e.href ? (
											<Link href={e.href} className="hover:underline">
												{e.label}
											</Link>
										) : (
											e.label
										)}{" "}
										<span className="text-quaternary">({e.outcome})</span>
									</span>
									{/* SHIELD: security drill-down — the raw record behind the line. */}
									{e.record ? (
										<details className="text-[11px]">
											<summary className="cursor-pointer text-brand-secondary">{m.AID_DRILL_RECORD}</summary>
											<dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 rounded-md bg-bg-secondary p-2 font-mono">
												{Object.entries(e.record).map(([k, v]) => (
													<div key={k} className="contents">
														<dt className="text-quaternary">{k}</dt>
														<dd className="break-all text-secondary">{v === null ? "—" : String(v)}</dd>
													</div>
												))}
											</dl>
										</details>
									) : null}
								</li>
							))}
						</ol>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}
