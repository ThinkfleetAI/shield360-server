"use client";

/**
 * SHIELD: AI account identity — badges on a person's or computer's page for
 * every AI tool there signed in to a personal or another organisation's
 * account. Nothing shows when there are none, or when they cannot be read.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import { planLabel } from "@/lib/platform/ai-accounts/plan-label";
import type { AccountRow } from "@/lib/platform/ai-accounts/read";
import { KIND_STYLE } from "./ai-accounts";

export default function AiAccountBadges({ kind, name }: { kind: "person" | "computer"; name: string }) {
	const m = getMessage();
	const [rows, setRows] = useState<AccountRow[]>([]);

	useEffect(() => {
		if (!name) return;
		let live = true;
		fetch("/api/visibility/ai-accounts", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(kind === "person" ? { userName: name, riskOnly: true } : { hostName: name, riskOnly: true }),
		})
			.then((res) => (res.ok ? res.json() : null))
			.then((body) => {
				if (live) setRows(Array.isArray(body?.data?.rows) ? body.data.rows : []);
			})
			.catch(() => live && setRows([]));
		return () => {
			live = false;
		};
	}, [kind, name]);

	// One badge per tool, kind and plan.
	const seen = new Map<string, AccountRow>();
	for (const r of rows) seen.set(`${r.tool}:${r.kind}:${r.planTier}`, r);
	if (!seen.size) return null;

	return (
		<div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
			<UserX className="h-3.5 w-3.5" />
			{m.AI_ACCOUNTS_BADGES_LABEL}:
			{Array.from(seen.values()).map((r) => (
				<Link key={`${r.tool}:${r.kind}:${r.planTier}`} href={`/visibility/ai-accounts?tool=${encodeURIComponent(r.tool)}`}>
					<Badge variant="outline" className={`font-normal ${KIND_STYLE[r.kind] || ""}`}>
						{m.AI_ACCOUNTS_BADGE(m.AI_ACCOUNTS_TOOL_LABELS[r.tool] || r.tool, m.AI_ACCOUNTS_KIND_LABELS[r.kind] || r.kind, planLabel(r.tool, r.planTier))}
					</Badge>
				</Link>
			))}
		</div>
	);
}
