/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — Watch / Guard / Guard+ and the response targets they
 * give: the defaults, per-grant overrides, business hours in the
 * organisation's time zone, "due in / overdue", the grant's tier input, and
 * what the provider request guard now lets a provider write (a proposal, a
 * playbook trigger, a first response; never an approval or an undo).
 */
import {
	addBusinessMinutes,
	dueAtFor,
	dueState,
	effectiveTargets,
	parseResponseTargets,
	targetFor,
	tierMayPropose,
	tierMayRunPlaybooks,
	tierOf,
	TIER_DEFAULT_TARGETS,
} from "@/lib/managed/tiers";
import { parseGrantChange, parseGrantInput, providerMayRequest, providerReadKey } from "@/lib/managed/policy";
import { managedProvider } from "@/lib/managed/providers";
import { PROVIDER_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { allows } from "@/lib/rbac/permissions";

const at = (iso: string) => new Date(iso);

describe("tiers", () => {
	it("decide what the provider may do", () => {
		expect([tierMayPropose("watch"), tierMayPropose("guard"), tierMayPropose("guard_plus")]).toEqual([false, true, true]);
		expect([tierMayRunPlaybooks("watch"), tierMayRunPlaybooks("guard"), tierMayRunPlaybooks("guard_plus")]).toEqual([false, false, true]);
		expect(tierOf("nonsense")).toBe("watch");
	});

	it("give Guard critical 4 h and high 1 business day, Guard+ 30 min and 4 h, Watch nothing", () => {
		expect(TIER_DEFAULT_TARGETS.guard.critical).toEqual({ minutes: 240, businessHours: false });
		expect(TIER_DEFAULT_TARGETS.guard.high).toEqual({ minutes: 480, businessHours: true });
		expect(TIER_DEFAULT_TARGETS.guard_plus.critical).toEqual({ minutes: 30, businessHours: false });
		expect(TIER_DEFAULT_TARGETS.guard_plus.high).toEqual({ minutes: 240, businessHours: false });
		expect(targetFor("watch", null, "critical")).toBeNull();
		expect(targetFor("guard", null, "medium")).toBeNull();
		expect(targetFor("guard", null, "info")).toBeNull();
	});

	it("take a grant's own targets on top of the tier's, never on Watch", () => {
		const overrides = { critical: { minutes: 60 }, medium: { minutes: 1440, businessHours: true }, high: null };
		expect(effectiveTargets("guard", overrides)).toEqual({
			critical: { minutes: 60, businessHours: false },
			high: null,
			medium: { minutes: 1440, businessHours: true },
			low: null,
		});
		expect(effectiveTargets("watch", overrides).critical).toBeNull();
	});

	it("refuse malformed targets", () => {
		expect(parseResponseTargets({ critical: { minutes: 2 } })).toBeUndefined();
		expect(parseResponseTargets({ urgent: { minutes: 30 } })).toBeUndefined();
		expect(parseResponseTargets({ critical: { minutes: 30.5 } })).toBeUndefined();
		expect(parseResponseTargets({ critical: { minutes: 30, businessHours: "yes" } })).toBeUndefined();
		expect(parseResponseTargets([])).toBeUndefined();
		expect(parseResponseTargets(null)).toBeNull();
	});
});

describe("business hours", () => {
	it("count only 09:00 to 17:00 on weekdays", () => {
		// Monday 2026-11-23 10:00 UTC + 8 business hours = Tuesday 10:00.
		expect(addBusinessMinutes(at("2026-11-23T10:00:00Z"), 480, "UTC").toISOString()).toBe("2026-11-24T10:00:00.000Z");
		// Monday 16:00 + 2 h = Tuesday 10:00.
		expect(addBusinessMinutes(at("2026-11-23T16:00:00Z"), 120, "UTC").toISOString()).toBe("2026-11-24T10:00:00.000Z");
	});

	it("start counting on Monday morning for a Friday-evening finding", () => {
		// Friday 2026-11-27 18:30 UTC + 60 business minutes = Monday 2026-11-30 10:00.
		expect(addBusinessMinutes(at("2026-11-27T18:30:00Z"), 60, "UTC").toISOString()).toBe("2026-11-30T10:00:00.000Z");
		// Saturday + 1 business day = Monday 17:00.
		expect(addBusinessMinutes(at("2026-11-28T12:00:00Z"), 480, "UTC").toISOString()).toBe("2026-11-30T17:00:00.000Z");
	});

	it("follow the organisation's time zone", () => {
		// 08:00 in New York (13:00 UTC, EST): counting starts at 09:00 New York, so +60 min is 10:00 New York = 15:00 UTC.
		expect(addBusinessMinutes(at("2026-11-23T13:00:00Z"), 60, "America/New_York").toISOString()).toBe("2026-11-23T15:00:00.000Z");
		// An unknown zone is UTC.
		expect(addBusinessMinutes(at("2026-11-23T10:00:00Z"), 60, "Mars/Olympus").toISOString()).toBe("2026-11-23T11:00:00.000Z");
	});

	it("is used for a business-hours target only", () => {
		const friday = at("2026-11-27T16:00:00Z");
		expect(dueAtFor(friday, { minutes: 240, businessHours: false })!.toISOString()).toBe("2026-11-27T20:00:00.000Z");
		expect(dueAtFor(friday, { minutes: 240, businessHours: true }, "UTC")!.toISOString()).toBe("2026-11-30T12:00:00.000Z");
		expect(dueAtFor(friday, null)).toBeNull();
	});
});

describe("due in / overdue", () => {
	const createdAt = at("2026-11-23T10:00:00Z");
	const dueAt = at("2026-11-23T14:00:00Z");

	it("counts down, then up, until the provider responds", () => {
		expect(dueState({ createdAt, dueAt, firstResponseAt: null }, at("2026-11-23T12:00:00Z"))).toEqual({ kind: "due", minutes: 120 });
		expect(dueState({ createdAt, dueAt, firstResponseAt: null }, at("2026-11-23T14:30:00Z"))).toEqual({ kind: "overdue", minutes: 30 });
		expect(dueState({ createdAt, dueAt, firstResponseAt: at("2026-11-23T11:00:00Z") })).toEqual({ kind: "responded", minutes: 60, met: true });
		expect(dueState({ createdAt, dueAt, firstResponseAt: at("2026-11-23T15:00:00Z") })).toEqual({ kind: "responded", minutes: 300, met: false });
	});

	it("has nothing to say without a target or once closed", () => {
		expect(dueState({ createdAt, dueAt: null, firstResponseAt: null })).toEqual({ kind: "none" });
		expect(dueState({ createdAt, dueAt, firstResponseAt: null, closed: true }, at("2026-11-24T00:00:00Z"))).toEqual({ kind: "none" });
	});
});

describe("the grant's tier", () => {
	const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
	const base = { providerKey: "shield360", expiresOn: day(30), staff: ["ana@shield360.ai"] };

	it("is set when the grant is created, Watch by default", () => {
		expect(parseGrantInput(base)[1]).toMatchObject({ tier: "watch", responseTargets: null });
		expect(parseGrantInput({ ...base, tier: "guard_plus", responseTargets: { critical: { minutes: 15 } } })[1]).toMatchObject({
			tier: "guard_plus",
			responseTargets: { critical: { minutes: 15, businessHours: false } },
		});
		expect(parseGrantInput({ ...base, tier: "platinum" })[0]).not.toBeNull();
		expect(parseGrantInput({ ...base, responseTargets: { critical: { minutes: 1 } } })[0]).not.toBeNull();
	});

	it("and its targets can be changed later, or put back to the tier's", () => {
		const provider = managedProvider("shield360")!;
		expect(parseGrantChange({ tier: "guard" }, provider)[1]).toMatchObject({ tier: "guard" });
		expect(parseGrantChange({ responseTargets: null }, provider)[1]).toMatchObject({ responseTargets: null });
		expect(parseGrantChange({ tier: "gold" }, provider)[0]).not.toBeNull();
		expect(parseGrantChange({}, provider)[0]).not.toBeNull();
	});
});

describe("what a provider may write", () => {
	const may = (pathname: string, method = "POST", declaredKey: string | null = null) => providerMayRequest({ pathname, method, declaredKey, ended: false });

	it("proposes, triggers a playbook and responds; never approves, declines or undoes", () => {
		expect(may("/api/managed/actions")).toBe(true);
		expect(may("/api/managed/playbooks/pb_1/trigger")).toBe(true);
		expect(may("/api/managed/findings/f_1/respond")).toBe(true);
		for (const verb of ["approve", "decline", "undo"]) expect(may(`/api/managed/actions/a_1/${verb}`, "POST", "managed_actions.approve")).toBe(false);
		expect(may("/api/managed/playbooks")).toBe(false);
		expect(may("/api/managed/playbooks/pb_1", "DELETE")).toBe(false);
		expect(providerMayRequest({ pathname: "/api/managed/actions", method: "POST", ended: true })).toBe(false);
	});

	it("never counts proposing as a read", () => {
		expect(providerReadKey("managed_actions.propose")).toBe(false);
		expect(providerReadKey("managed_actions.read")).toBe(true);
	});

	it("holds read and propose, never approve; only owners and providers hold propose", () => {
		expect(allows(PROVIDER_PERMISSIONS, "managed_actions.propose")).toBe(true);
		expect(allows(PROVIDER_PERMISSIONS, "managed_actions.approve")).toBe(false);
		const proposers = SYSTEM_ROLES.filter((r) => allows(r.permissions, "managed_actions.propose")).map((r) => r.key);
		expect(proposers.sort()).toEqual(["owner", "provider"]);
		const approvers = SYSTEM_ROLES.filter((r) => allows(r.permissions, "managed_actions.approve")).map((r) => r.key);
		expect(approvers.sort()).toEqual(["admin", "owner", "security"]);
	});
});
