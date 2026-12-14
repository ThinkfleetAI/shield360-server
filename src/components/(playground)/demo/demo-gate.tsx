"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Eye } from "lucide-react";
import getMessage from "@/constants/messages";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";

// SHIELD: demo — screens that have nothing to show in the public demo.
//
// Some pages read something the demo cannot have: Fleet Hub asks the OpAMP
// server for live collectors, Billing and Team ask Base316 as the signed-in
// user (the demo user has no Base316 session), and Rex calls a paid model,
// which the server refuses in the demo. Instead of an empty table, an error or
// a refusal after the visitor has typed a question, these pages say plainly
// that the feature is not part of the demo. Outside the demo the gate renders
// its children unchanged.

export type DemoFeature =
	| "fleetHub"
	| "billing"
	| "team"
	| "rex"
	| "provenance"
	| "detections"
	| "legalHolds"
	| "documents"
	| "scans"
	| "agentTests"
	| "siem"
	| "vault"
	| "dashboard";

function copyFor(feature: DemoFeature) {
	const m = getMessage();
	switch (feature) {
		case "fleetHub":
			return { title: m.DEMO_FLEET_HUB_TITLE, body: m.DEMO_FLEET_HUB_BODY };
		case "billing":
			return { title: m.DEMO_BILLING_TITLE, body: m.DEMO_BILLING_BODY };
		case "team":
			return { title: m.DEMO_TEAM_TITLE, body: m.DEMO_TEAM_BODY };
		case "rex":
			return { title: m.DEMO_REX_TITLE, body: m.DEMO_AI_DISABLED };
		case "provenance":
			return { title: m.DEMO_PROVENANCE_TITLE, body: m.DEMO_PROVENANCE_BODY };
		case "detections":
			return { title: m.DEMO_DETECTIONS_TITLE, body: m.DEMO_DETECTIONS_BODY };
		case "legalHolds":
			return { title: m.DEMO_LEGAL_HOLDS_TITLE, body: m.DEMO_LEGAL_HOLDS_BODY };
		case "documents":
			return { title: m.DEMO_DOCUMENTS_TITLE, body: m.DEMO_DOCUMENTS_BODY };
		case "scans":
			return { title: m.DEMO_SCANS_TITLE, body: m.DEMO_SCANS_BODY };
		case "agentTests":
			return { title: m.DEMO_AGENT_TESTS_TITLE, body: m.DEMO_AGENT_TESTS_BODY };
		case "siem":
			return { title: m.DEMO_SIEM_TITLE, body: m.DEMO_SIEM_BODY };
		case "vault":
			return { title: m.DEMO_VAULT_TITLE, body: m.DEMO_VAULT_BODY };
		case "dashboard":
			return { title: m.DEMO_DASHBOARD_TITLE, body: m.DEMO_DASHBOARD_BODY };
	}
}

/** The notice shown in place of a feature the demo does not include. */
export function DemoUnavailable({ feature, signUpUrl }: { feature: DemoFeature; signUpUrl: string }) {
	const m = getMessage();
	const { title, body } = copyFor(feature);
	return (
		<div className="flex w-full flex-1 items-start justify-center overflow-auto p-4 sm:p-8">
			<section
				role="status"
				data-testid={`demo-unavailable-${feature}`}
				className="w-full max-w-xl rounded-lg border border-sky-200 bg-sky-50 p-5 text-sky-950 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-100"
			>
				<div className="flex items-center gap-2">
					<Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
					<h1 className="text-base font-semibold">{title}</h1>
				</div>
				<p className="mt-2 text-sm leading-6">{body}</p>
				<div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm font-medium">
					<a href={signUpUrl} className="underline underline-offset-2">
						{m.DEMO_BANNER_CTA}
					</a>
					<Link href="/home" className="underline underline-offset-2">
						{m.DEMO_UNAVAILABLE_HOME}
					</Link>
				</div>
			</section>
		</div>
	);
}

/** Renders `children`, or the demo notice for `feature` while somebody is in the demo. */
export default function DemoGate({ feature, children }: { feature: DemoFeature; children: ReactNode }) {
	const snapshot = useDemoSnapshot();
	if (!snapshot) return <>{children}</>;
	return <DemoUnavailable feature={feature} signUpUrl={snapshot.signUpUrl} />;
}
