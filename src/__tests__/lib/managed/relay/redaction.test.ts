/**
 * @jest-environment node
 *
 * SHIELD: managed relay — nothing outside the allow-list leaves: unknown
 * sections and fields are dropped, opt-in fields only leave when opted in,
 * values must be of their type, text is cleaned and capped, lists are capped,
 * and the console reads what arrives through the same allow-list.
 */
import { readRelaySummary, redactSummary, RELAY_SCHEMA, relayFieldList } from "@/lib/managed/relay/redaction";

const SECRET = "alice@example.com";

const raw = {
	secrets: { apiKey: "sk-123" },
	alerts: [
		{
			id: "al_1",
			kind: "edge.attack",
			severity: "critical",
			status: "firing",
			environmentId: "db_1",
			firedAt: new Date("2026-12-01T10:00:00Z"),
			occurrences: 3,
			acknowledged: false,
			title: `Login burst from ${SECRET}`,
			body: `payload with ${SECRET}`,
			acknowledgedByEmail: SECRET,
			attributes: { ip: "203.0.113.7" },
		},
	],
	incidents: [{ id: "c1", severity: "high", status: "new", createdAt: "2026-12-01T09:00:00Z", subjectSealed: "enc:v1:xyz", subjectHash: "h", description: SECRET, title: "Case about Bob" }],
	findings: [{ id: "f1", severity: "high", status: "acknowledged", category: "data", statusNote: `call ${SECRET}`, summary: SECRET, createdAt: "2026-12-01T00:00:00Z" }],
	environments: [{ id: "db_1", kind: "production", name: "Shop / production", connectionUrl: "postgres://secret" }],
	playbooks: [{ id: "pb1", template: "route_waf_block", active: true, name: "Lock login", routes: ["login"], apps: ["shop"], approvedByUserId: "u1" }],
	funnel: { windowDays: 30, alertsRaised: 4, prevented: { edgeBlocked: 2, attackerIps: ["203.0.113.7"] } },
};

const text = (value: unknown) => JSON.stringify(value);

describe("redactSummary", () => {
	it("sends nothing outside the allow-list, by default no opt-in field", () => {
		const out = redactSummary(raw);
		expect(out.secrets).toBeUndefined();
		expect(text(out)).not.toContain(SECRET);
		expect(text(out)).not.toContain("203.0.113.7");
		expect(text(out)).not.toContain("sk-123");
		expect(text(out)).not.toContain("enc:v1");
		expect(text(out)).not.toContain("postgres://");
		expect(text(out)).not.toContain("Bob");
		expect(text(out)).not.toContain("Lock login");
		expect(text(out)).not.toContain("approvedByUserId");
		expect(out.alerts).toEqual([{ id: "al_1", kind: "edge.attack", severity: "critical", status: "firing", environmentId: "db_1", firedAt: "2026-12-01T10:00:00.000Z", occurrences: 3, acknowledged: false }]);
		expect(out.funnel).toEqual({ windowDays: 30, alertsRaised: 4, prevented: { edgeBlocked: 2 } });
	});

	it("every field that leaves is in the schema", () => {
		const out = redactSummary(raw, ["titles", "assetNames", "notes"]) as Record<string, unknown>;
		for (const [section, value] of Object.entries(out)) {
			const spec = RELAY_SCHEMA[section];
			expect(spec).toBeDefined();
			const rows = Array.isArray(value) ? value : [value];
			for (const row of rows as Record<string, unknown>[]) for (const key of Object.keys(row)) expect(Object.keys(spec.fields)).toContain(key);
		}
	});

	it("sends opt-in fields only when opted in, one by one", () => {
		const titles = redactSummary(raw, ["titles"]);
		expect((titles.alerts as Record<string, unknown>[])[0].title).toBe(`Login burst from ${SECRET}`);
		expect((titles.environments as Record<string, unknown>[])[0].name).toBeUndefined();
		expect((titles.findings as Record<string, unknown>[])[0].statusNote).toBeUndefined();
		const names = redactSummary(raw, ["assetNames"]);
		expect((names.environments as Record<string, unknown>[])[0].name).toBe("Shop / production");
		expect((names.playbooks as Record<string, unknown>[])[0].routes).toEqual(["login"]);
		expect((names.alerts as Record<string, unknown>[])[0].title).toBeUndefined();
		const notes = redactSummary(raw, ["notes"]);
		expect((notes.findings as Record<string, unknown>[])[0].statusNote).toContain("call");
		expect(redactSummary(raw, ["everything"]).alerts).toEqual(redactSummary(raw).alerts);
	});

	it("drops values of the wrong type, cleans text and caps lists", () => {
		const out = redactSummary(
			{
				alerts: [
					{ id: "a b", severity: "apocalyptic", status: "firing", occurrences: "3", acknowledged: "yes", firedAt: "not a date" },
					...Array.from({ length: 600 }, (_, i) => ({ id: `a${i}`, status: "firing" })),
				],
				incidents: [{ id: "c1", title: "line\u0000one\nline two" }],
			},
			["titles"]
		);
		expect((out.alerts as unknown[]).length).toBe(RELAY_SCHEMA.alerts.list ? RELAY_SCHEMA.alerts.max : 0);
		expect((out.alerts as Record<string, unknown>[])[0]).toEqual({ status: "firing" });
		expect((out.incidents as Record<string, unknown>[])[0].title).toBe("line one line two");
	});

	it("leaves an absent section absent and ignores what is not an object", () => {
		expect(redactSummary({ funnel: { windowDays: 30 } })).toEqual({ funnel: { windowDays: 30 } });
		expect(redactSummary(null)).toEqual({});
		expect(redactSummary([1, 2])).toEqual({});
	});

	it("the console reads through the same allow-list", () => {
		const sent: Record<string, unknown> = { ...redactSummary(raw, ["titles"]), extra: { leak: SECRET } };
		(sent.alerts as Record<string, unknown>[])[0].body = SECRET;
		const read = readRelaySummary(sent);
		expect(read.extra).toBeUndefined();
		expect((read.alerts as Record<string, unknown>[])[0].body).toBeUndefined();
	});

	it("lists every field with its opt-in for Settings", () => {
		const fields = relayFieldList();
		expect(fields.find((s) => s.section === "alerts")?.fields).toContainEqual({ name: "title", optIn: "titles" });
		expect(fields.find((s) => s.section === "alerts")?.fields).toContainEqual({ name: "severity", optIn: null });
	});
});
