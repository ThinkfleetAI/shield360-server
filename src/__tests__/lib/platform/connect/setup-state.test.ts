/**
 * SHIELD: the setup checklist's rules. A fact that was not read never reads as
 * "not done", and the next step is the first that needs something done.
 */
import { UNREAD_SETUP_FACTS, nextSetupStep, setupSteps, type SetupFacts, type SetupStepId } from "@/lib/platform/connect/setup-state";

const empty: SetupFacts = { ...UNREAD_SETUP_FACTS, apps: 0, raspApps: 0, edgeEnrolled: 0, edgeActive: 0, computersEnrolled: 0, computersReporting: 0 };
const unread: SetupFacts = UNREAD_SETUP_FACTS;

const step = (facts: SetupFacts, id: SetupStepId) => setupSteps(facts).find((s) => s.id === id)!;

it("starts with connecting an app, and points each step at its tab or page", () => {
	const steps = setupSteps(empty);
	expect(steps.map((s) => [s.id, s.state, s.href])).toEqual([
		["connect", "todo", "/setup?tab=connect"],
		["protect", "todo", null],
		["collector", "todo", "/setup?tab=collector"],
	]);
	expect(nextSetupStep(steps)).toBe("connect");
});

it("marks an app connected and opens Services from it", () => {
	expect(step({ ...empty, apps: 2 }, "connect")).toEqual({ id: "connect", state: "done", href: "/telemetry/services" });
	expect(nextSetupStep(setupSteps({ ...empty, apps: 2 }))).toBe("protect");
});

it("counts runtime protection or an active Edge as protected", () => {
	expect(step({ ...empty, raspApps: 1 }, "protect").state).toBe("done");
	expect(step({ ...empty, edgeEnrolled: 1, edgeActive: 1 }, "protect").state).toBe("done");
	// One proof is enough, even when the other area was not read.
	expect(step({ ...unread, raspApps: 1 }, "protect").state).toBe("done");
	expect(step({ ...unread, edgeEnrolled: 1, edgeActive: 1 }, "protect").state).toBe("done");
});

it("waits on an Edge that is enrolled but silent", () => {
	expect(step({ ...empty, edgeEnrolled: 1 }, "protect").state).toBe("waiting");
});

it("waits on a computer that is enrolled but silent, and sends it to Deployment settings", () => {
	expect(step({ ...empty, computersEnrolled: 3 }, "collector")).toEqual({ id: "collector", state: "waiting", href: "/settings/collection" });
	expect(step({ ...empty, computersEnrolled: 3, computersReporting: 1 }, "collector")).toEqual({ id: "collector", state: "done", href: "/settings/collection" });
});

it("calls a fact that was not read unknown, never not done", () => {
	expect(setupSteps(unread).map((s) => s.state)).toEqual(["unknown", "unknown", "unknown"]);
	expect(nextSetupStep(setupSteps(unread))).toBeNull();
	// Half of Protect read as nothing is still not a no.
	expect(step({ ...empty, raspApps: null }, "protect").state).toBe("unknown");
	expect(step({ ...empty, edgeEnrolled: null, edgeActive: null }, "protect").state).toBe("unknown");
});

it("skips an unknown step when choosing what is next", () => {
	expect(nextSetupStep(setupSteps({ ...empty, apps: null }))).toBe("protect");
});

it("has no next step when everything is done", () => {
	const facts: SetupFacts = { ...UNREAD_SETUP_FACTS, apps: 1, raspApps: 1, edgeEnrolled: 0, edgeActive: 0, computersEnrolled: 1, computersReporting: 1 };
	expect(setupSteps(facts).every((s) => s.state === "done")).toBe(true);
	expect(nextSetupStep(setupSteps(facts))).toBeNull();
});
