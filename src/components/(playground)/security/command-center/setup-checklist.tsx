"use client";

import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { SURFACE } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import type { SccSnapshot } from "@/lib/platform/security-command/shared";
import { EDGE_INSTANCES_PATH, RASP_RULES_PATH, WAF_RULES_PATH } from "@/lib/security/waf-rasp-links";
import { cx } from "@/utils/cx";

// SHIELD: Security command center — a new environment sees what to turn on,
// in order, instead of empty widgets: Edge in front of the apps, its WAF,
// RASP inside them, then response rules. Each step opens its Security page.

export function needsSetup(data: SccSnapshot): boolean {
	const s = data.setup;
	return !s.edge && !s.rasp && data.feed.length === 0;
}

export default function SetupChecklist({ setup }: { setup: SccSnapshot["setup"] }) {
	const m = getMessage();
	const steps = [
		{ key: "edge", done: setup.edge, title: m.SCC_SETUP_EDGE, body: m.SCC_SETUP_EDGE_BODY, href: EDGE_INSTANCES_PATH },
		{ key: "waf", done: setup.waf, title: m.SCC_SETUP_WAF, body: m.SCC_SETUP_WAF_BODY, href: WAF_RULES_PATH },
		{ key: "rasp", done: setup.rasp, title: m.SCC_SETUP_RASP, body: m.SCC_SETUP_RASP_BODY, href: RASP_RULES_PATH },
		{ key: "rules", done: setup.rules, title: m.SCC_SETUP_RULES, body: m.SCC_SETUP_RULES_BODY, href: RESPONSE_RULES_PATH },
	];
	return (
		<section aria-labelledby="scc-setup-heading" className={cx(SURFACE, "flex flex-col gap-3 p-4")}>
			<div>
				<h2 id="scc-setup-heading" className="text-sm font-semibold text-text-primary">
					{m.SCC_SETUP_TITLE}
				</h2>
				<p className="mt-0.5 text-xs text-tertiary">{m.SCC_SETUP_DESCRIPTION}</p>
			</div>
			<ol className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
				{steps.map((s, i) => (
					<li key={s.key} className="flex gap-2 rounded-lg bg-bg-secondary p-3">
						{s.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-fg-success-primary" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-fg-quaternary" aria-hidden />}
						<div className="flex min-w-0 flex-col gap-1">
							<span className="text-xs font-semibold text-text-primary">{m.SCC_SETUP_STEP(i + 1, s.title)}</span>
							<span className="text-xs text-tertiary">{s.body}</span>
							<span className="sr-only">{s.done ? m.SCC_SETUP_DONE : m.SCC_SETUP_TODO}</span>
							<Link href={s.href} className="text-xs font-medium text-brand-secondary hover:underline">
								{s.done ? m.SCC_SETUP_OPEN : m.SCC_SETUP_START}
							</Link>
						</div>
					</li>
				))}
			</ol>
		</section>
	);
}
