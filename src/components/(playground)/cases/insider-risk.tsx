"use client";

/**
 * SHIELD: Security → Cases → Insider risk.
 *
 * The insider-risk detection templates: departing-employee style bulk use of
 * personal AI accounts, repeated sensitive-data pastes, unapproved AI after a
 * warning, unusual volume against a person's own baseline, and credentials
 * pasted into AI. Enabling one makes a detection rule from it (through change
 * control where the organisation requires approval); each match opens a case
 * — or adds to the one still open for the same person — to be worked on the
 * Cases page.
 */

import Link from "next/link";
import DetectionTemplates from "@/components/(playground)/rule-engine/detections/templates";
import getMessage from "@/constants/messages";
import { isInsiderTemplate } from "@/lib/platform/cases/types";

export default function InsiderRisk() {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-4">
			<DetectionTemplates only={isInsiderTemplate} intro={m.INSIDER_RISK_INTRO} />
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.INSIDER_RISK_FOOTNOTE}{" "}
				<Link href="/cases" className="text-sky-700 hover:underline dark:text-sky-400">
					{m.SIDEBAR_CASES}
				</Link>
			</p>
		</div>
	);
}
