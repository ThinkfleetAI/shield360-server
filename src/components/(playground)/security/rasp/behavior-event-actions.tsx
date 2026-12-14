"use client";

/**
 * SHIELD: behavior profiles — on a novel_behavior event's detail page: one
 * click to approve the shape as normal (into the app's profile, on the
 * event's route) or deny it (app-wide, always blocked). Both are decisions of
 * the RASP decision queue: the route checks policies.manage and audits them,
 * and they can be undone from the app's Behavior tab. Presentation only.
 */

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { BEHAVIOR_OUTSIDE_REQUESTS, behaviorCategoryOfRule, behaviorProfileHref } from "@/lib/security/rasp/behavior";
import { decideBehavior } from "./behavior-api";
import { ShapeText } from "./behavior-profile";

type Props = { app: string; rule: string; route: string; shape: string };

export default function BehaviorEventActions({ app, rule, route, shape }: Props) {
	const m = getMessage();
	const category = behaviorCategoryOfRule(rule);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
	if (!category || !shape || !app) return null;
	const decide = async (op: "approve" | "deny") => {
		setBusy(true);
		setNotice(null);
		const result = await decideBehavior({ app, op, category, route: route || BEHAVIOR_OUTSIDE_REQUESTS, shape });
		setBusy(false);
		setNotice(result.ok ? { ok: true, text: op === "approve" ? m.RASP_BEHAVIOR_EVENT_APPROVED : m.RASP_BEHAVIOR_EVENT_DENIED } : { ok: false, text: result.err || m.RASP_BEHAVIOR_DECIDE_FAILED });
	};
	return (
		<div className="flex w-full flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="behavior-event-actions">
			<div className="flex flex-wrap items-center gap-2">
				<ShapeText shape={shape} />
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.RASP_BEHAVIOR_EVENT_ACTIONS_HINT}</p>
			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" disabled={busy || notice?.ok} onClick={() => void decide("approve")}>
					{m.RASP_BEHAVIOR_APPROVE}
				</Button>
				{category !== "sql" ? (
					<Button size="sm" variant="outline" disabled={busy || notice?.ok} onClick={() => void decide("deny")}>
						{m.RASP_BEHAVIOR_DENY}
					</Button>
				) : null}
				<Link className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400" href={behaviorProfileHref(app)}>
					{m.RASP_BEHAVIOR_OPEN_PROFILE}
				</Link>
			</div>
			{notice ? (
				<p role={notice.ok ? "status" : "alert"} className={notice.ok ? "text-xs text-emerald-700 dark:text-emerald-300" : "text-xs text-red-600 dark:text-red-400"}>
					{notice.text}
				</p>
			) : null}
		</div>
	);
}
