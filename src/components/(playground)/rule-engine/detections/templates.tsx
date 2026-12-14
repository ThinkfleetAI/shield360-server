"use client";

/**
 * SHIELD: the detection template library. Each template is off until someone
 * enables it; enabling one makes a rule from it (or switches on the rule made
 * from it before), which can then be opened and changed like any other.
 */

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, Failed, Forbidden, Loading, SeverityBadge } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { TemplateView } from "@/lib/platform/detections/store";
import type { DetectionRuleView } from "@/lib/platform/detections/types";
import { KindBadge, detectionChange, useDetectionData } from "./parts";

// SHIELD: security cases — `only` narrows the library (the insider-risk page shows its own templates), and `intro` replaces the introduction.
export default function DetectionTemplates({ onChanged, only, intro }: { onChanged?: () => void; only?: (key: string) => boolean; intro?: string }) {
	const m = getMessage();
	const [load, reload] = useDetectionData<{ templates: TemplateView[]; canManage: boolean }>("/api/rule-engine/detections/templates");
	const [busy, setBusy] = useState<string | null>(null);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { canManage } = load.data;
	const templates = only ? load.data.templates.filter((t) => only(t.key)) : load.data.templates;
	if (!templates.length) return <Empty>{m.DETECTION_TEMPLATES_EMPTY}</Empty>;

	const enable = async (key: string) => {
		setBusy(key);
		try {
			// SHIELD: change control — with approval required this waits for it.
			const { submitted } = await detectionChange<DetectionRuleView>("/api/rule-engine/detections/templates", { method: "POST", body: JSON.stringify({ key }) });
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.DETECTION_TEMPLATE_ENABLED_TOAST, { id: "detections" });
			reload();
			onChanged?.();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.DETECTION_SAVE_FAILED, { id: "detections" });
		} finally {
			setBusy(null);
		}
	};

	return (
		<div className="space-y-3">
			<p className="text-sm text-stone-600 dark:text-stone-400">{intro ?? m.DETECTION_TEMPLATES_INTRO}</p>
			{!canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_READ_ONLY}</p> : null}
			<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
				{templates.map((t) => (
					<li key={t.key} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
						<div className="min-w-0 flex-1 space-y-1">
							<div className="flex flex-wrap items-center gap-2">
								<span className="font-medium text-stone-900 dark:text-stone-100">{t.name}</span>
								<KindBadge kind={t.kind as DetectionRuleView["kind"]} />
								<SeverityBadge severity={t.severity} />
							</div>
							<p className="text-sm text-stone-600 dark:text-stone-400">{t.description}</p>
						</div>
						<div className="flex items-center gap-2">
							{t.ruleId ? (
								<Link href={`/rule-engine/detections/${t.ruleId}`} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
									{m.DETECTION_TEMPLATE_OPEN}
								</Link>
							) : null}
							{!t.available ? (
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_TEMPLATE_UNAVAILABLE}</span>
							) : null}
							{t.enabled ? (
								<span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">{m.DETECTION_TEMPLATE_ON}</span>
							) : (
								<Button size="sm" variant="outline" disabled={!canManage || !t.available || busy === t.key} onClick={() => enable(t.key)}>
									{m.DETECTION_TEMPLATE_ENABLE}
								</Button>
							)}
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
