"use client";

/**
 * SHIELD: turning a rule on from where the attack is being read. Shown only to
 * people who may make the change; each route checks the permission again and
 * audits it. Both ask first, because each reaches past the one client in view,
 * and both can be undone from here.
 *
 *   AttackBlockButton  this attack type to block, through the decision queue
 *   RouteBlockButton   one route's WAF to block
 *
 * EdgeRuleActions picks what applies to an Edge event.
 */

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ShieldBan, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { EDGE_FIREWALL_HREF } from "@/components/(playground)/detections/edge-block-button";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import FeatureAccess from "@/components/rbac/feature-access";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { QueueSource } from "@/lib/security/rasp/queue";
import type { EdgeWafMode } from "@/lib/platform/edge/waf-settings";
import type { WafEventRow } from "@/lib/security/runtime-events/shared";

/** A block button that asks first, then offers undo. */
function ConfirmedBlock({ label, confirm, blocked, busy, onBlock, onUndo }: { label: string; confirm: string; blocked: boolean; busy: boolean; onBlock: () => void; onUndo: () => void }) {
	const m = getMessage();
	const [asking, setAsking] = useState(false);
	if (blocked) {
		return (
			<Button size="sm" variant="outline" disabled={busy} onClick={onUndo}>
				<Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden />
				{m.EDGE_RULE_UNDO}
			</Button>
		);
	}
	if (!asking) {
		return (
			<Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
				<ShieldBan className="mr-1 h-3.5 w-3.5" aria-hidden />
				{label}
			</Button>
		);
	}
	return (
		<div className="flex flex-col gap-2 rounded-md border border-rose-200 bg-rose-50/60 p-3 dark:border-rose-900 dark:bg-rose-950/30">
			<p className="text-xs text-stone-700 dark:text-stone-300">{confirm}</p>
			<div className="flex gap-2">
				<Button
					size="sm"
					variant="destructive"
					disabled={busy}
					onClick={() => {
						setAsking(false);
						onBlock();
					}}
				>
					{m.EDGE_RULE_CONFIRM}
				</Button>
				<Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
					{m.EDGE_RULE_CANCEL}
				</Button>
			</div>
		</div>
	);
}

type AttackKey = { app: string; attack: string; rule: string; route: string; source: QueueSource };

export function attackBlockConfirm({ app, attack, source }: Pick<AttackKey, "app" | "attack" | "source">): string {
	const m = getMessage();
	if (attack !== "deception") return m.RASP_QUEUE_BLOCK_CONFIRM(m.RASP_ATTACK_LABELS[attack] || attack, app);
	return source === "edge" ? m.RASP_QUEUE_BLOCK_CONFIRM_EDGE_DECEPTION : m.RASP_QUEUE_BLOCK_CONFIRM_APP_DECEPTION(app);
}

/** Turns on blocking for an attack type. `decisionId`: a block already in force, shown as undo. */
export function AttackBlockButton({ decisionId = null, ...key }: AttackKey & { decisionId?: string | null }) {
	const m = getMessage();
	const label = m.RASP_ATTACK_LABELS[key.attack] || key.attack;
	const [decision, setDecision] = useState(decisionId);
	const [busy, setBusy] = useState(false);
	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		try {
			await work();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const block = () =>
		run(async () => {
			const { decision: saved } = await alertsApi<{ decision: { id: string } }>("/api/app-security/rasp/queue/decisions", {
				method: "POST",
				body: JSON.stringify({ ...key, action: "block" }),
			});
			setDecision(saved.id);
			toast.success(m.EDGE_ATTACK_BLOCK_DONE(label, key.app));
		});
	const undo = () =>
		run(async () => {
			await alertsApi(`/api/app-security/rasp/queue/decisions/${encodeURIComponent(decision as string)}/undo`, { method: "POST" });
			setDecision(null);
			toast.success(m.EDGE_ATTACK_BLOCK_UNDONE(label, key.app));
		});
	return <ConfirmedBlock label={m.EDGE_ATTACK_BLOCK(label, key.app)} confirm={attackBlockConfirm(key)} blocked={!!decision} busy={busy} onBlock={block} onUndo={undo} />;
}

type RouteMode = { route: string; mode: EdgeWafMode | null; before: EdgeWafMode | null; changed: boolean };

/** Switches one route's WAF to block. Undo puts back the mode that was there. */
export function RouteBlockButton({ route, onChanged }: { route: string; onChanged?: () => void }) {
	const m = getMessage();
	const [undo, setUndo] = useState<{ mode: EdgeWafMode | null } | null>(null);
	const [busy, setBusy] = useState(false);
	const send = async (mode: EdgeWafMode | null) => {
		setBusy(true);
		try {
			return await alertsApi<RouteMode>("/api/edge/route-mode", { method: "POST", body: JSON.stringify({ route, mode }) });
		} finally {
			setBusy(false);
		}
	};
	const failed = (err: unknown) => toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
	return (
		<ConfirmedBlock
			label={m.EDGE_ROUTE_BLOCK(route)}
			confirm={m.EDGE_ROUTE_BLOCK_CONFIRM(route)}
			blocked={!!undo}
			busy={busy}
			onBlock={() =>
				send("block")
					.then((res) => {
						setUndo({ mode: res.before });
						onChanged?.();
						toast.success(res.changed ? m.EDGE_ROUTE_BLOCK_DONE(route) : m.EDGE_ROUTE_BLOCK_ALREADY(route));
					})
					.catch(failed)
			}
			onUndo={() =>
				send(undo?.mode ?? null)
					.then(() => {
						setUndo(null);
						onChanged?.();
						toast.success(m.EDGE_ROUTE_BLOCK_UNDONE(route));
					})
					.catch(failed)
			}
		/>
	);
}

/** The rule this Edge event calls for, if it got through; any event links to the rest of Edge's rules. */
export default function EdgeRuleActions({ row }: { row: WafEventRow }) {
	const m = getMessage();
	const monitored = row.decision === "monitored";
	let action: ReactNode = null;
	if (monitored && row.category === "decoy" && row.app && row.rule) {
		action = <AttackBlockButton app={row.app} attack="deception" rule={row.rule} route="" source="edge" />;
	} else if (monitored && row.category === "waf" && row.route) {
		action = <RouteBlockButton route={row.route} />;
	}
	return (
		<FeatureAccess access="collector.manage" hideWhenDenied>
			<div className="flex flex-wrap items-center gap-2">
				{action}
				<Link href={EDGE_FIREWALL_HREF} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.EDGE_RULE_MANAGE}
				</Link>
			</div>
		</FeatureAccess>
	);
}
