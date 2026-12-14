import { COLLECTION_PATH } from "@/lib/platform/collector/collection-links";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";

// SHIELD: the setup page's checklist: what is done and what comes next, from
// the live facts readSetupFacts returns. Pure, so the rules are tested apart
// from the reads that feed them.
//
// A null fact was not read: the caller's role does not reach it, or the read
// failed. It never counts as "nothing there", so nobody is told to do a step
// that may already be done.

export const WAF_RASP_PATH = "/waf-rasp";

export type SetupFacts = {
	/** Apps seen sending in the last week. */
	apps: number | null;
	/** Apps whose runtime protection reported. */
	raspApps: number | null;
	/** Edge instances enrolled and not revoked. */
	edgeEnrolled: number | null;
	/** Edge instances checking in. */
	edgeActive: number | null;
	/** Computers enrolled and not revoked. */
	computersEnrolled: number | null;
	/** Computers checking in. */
	computersReporting: number | null;
	// SHIELD: install everything — the other layers' live state (lib/platform/connect/install-layers.ts).
	/** Controllers that ever reported (one per node or host). */
	controllerHosts: number | null;
	/** Controllers that reported in the last two minutes. */
	controllerReporting: number | null;
	/** False where this edition has no controller; the layer is then shown as not available. */
	controllerAvailable: boolean;
	/** Host agents enrolled. */
	hostAgents: number | null;
	/** Host agents that checked in in the last five minutes. */
	hostAgentsReporting: number | null;
	/** Live browser keys. */
	browserKeys: number | null;
	/** Browser keys that sent events in the last week. */
	browserKeysUsed: number | null;
	/** Coding-agent sessions seen in the last week. */
	codingAgentSessions: number | null;
	/** The newest protection feed stored on this platform: its version and when it was published. */
	patchFeed: { version: string; publishedAt: string } | null;
	/** Whether the feed was read: false when the role does not reach it or the read failed. */
	patchFeedRead: boolean;
	/** Automatic protection from the feed for this environment: off, monitor or block. */
	autoPatch: string | null;
};

/** Nothing read yet: every fact unknown. */
export const UNREAD_SETUP_FACTS: SetupFacts = {
	apps: null,
	raspApps: null,
	edgeEnrolled: null,
	edgeActive: null,
	computersEnrolled: null,
	computersReporting: null,
	controllerHosts: null,
	controllerReporting: null,
	controllerAvailable: true,
	hostAgents: null,
	hostAgentsReporting: null,
	browserKeys: null,
	browserKeysUsed: null,
	codingAgentSessions: null,
	patchFeed: null,
	patchFeedRead: false,
	autoPatch: null,
};

export type SetupStepId = "connect" | "protect" | "collector";
/** done: the check passed. waiting: set up, but not reporting. todo: not set up. unknown: could not be checked. */
export type SetupStepState = "done" | "waiting" | "todo" | "unknown";

export type SetupStep = {
	id: SetupStepId;
	state: SetupStepState;
	/** SHIELD: workspace isolation — null where the step's page is another workspace's (WAF & RASP is Security's): the tile shows its state alone. */
	href: string | null;
};

const connectState = (facts: SetupFacts): SetupStepState => {
	if (facts.apps === null) return "unknown";
	return facts.apps > 0 ? "done" : "todo";
};

const protectState = (facts: SetupFacts): SetupStepState => {
	if ((facts.raspApps ?? 0) > 0 || (facts.edgeActive ?? 0) > 0) return "done";
	if ((facts.edgeEnrolled ?? 0) > 0) return "waiting";
	return facts.raspApps === null || facts.edgeEnrolled === null ? "unknown" : "todo";
};

const collectorState = (facts: SetupFacts): SetupStepState => {
	if (facts.computersEnrolled === null) return "unknown";
	if ((facts.computersReporting ?? 0) > 0) return "done";
	return facts.computersEnrolled > 0 ? "waiting" : "todo";
};

/** The checklist, in the order a site owner works through it. */
export function setupSteps(facts: SetupFacts): SetupStep[] {
	const connect = connectState(facts);
	const collector = collectorState(facts);
	return [
		// SHIELD: workspace isolation — /setup is Engineering's: connected apps open its Services, and protection is Security's page.
		{ id: "connect", state: connect, href: connect === "done" ? "/telemetry/services" : setupTabLink(SETUP_TABS.connect) },
		{ id: "protect", state: protectState(facts), href: null },
		{ id: "collector", state: collector, href: collector === "todo" ? setupTabLink(SETUP_TABS.collector) : COLLECTION_PATH },
	];
}

/** The first step that needs something done. A step that could not be checked is not assumed to. */
export function nextSetupStep(steps: SetupStep[]): SetupStepId | null {
	return steps.find((step) => step.state === "todo" || step.state === "waiting")?.id ?? null;
}
