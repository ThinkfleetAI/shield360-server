/**
 * @jest-environment node
 *
 * What the AI analyst lets a model see: people and machines aliased, stable
 * within a run; content and credentials dropped; names put back only when a
 * finding is rendered for someone allowed to see people.
 */
import { MAX_ROSTER_SPELLINGS, Pseudonymiser, parseSubjects, redactSecrets, revealText, scrub } from "@/lib/platform/analyst/privacy";

describe("Pseudonymizer", () => {
	it("gives each person and machine a stable alias for the run", () => {
		const p = new Pseudonymiser();
		expect(p.alias("person", "ana@acme.test")).toBe("person-1");
		expect(p.alias("person", "bo")).toBe("person-2");
		expect(p.alias("person", "ANA@acme.test")).toBe("person-1");
		expect(p.alias("machine", "ana-macbook")).toBe("machine-1");
		expect(p.subjects()).toEqual([
			{ alias: "person-1", type: "person", key: "ana@acme.test" },
			{ alias: "person-2", type: "person", key: "bo" },
			{ alias: "machine-1", type: "machine", key: "ana-macbook" },
		]);
	});

	it("never aliases an alias, so a value scrubbed twice keeps its alias", () => {
		const p = new Pseudonymiser();
		const alias = p.alias("person", "ana.lima");
		expect(p.alias("person", alias)).toBe(alias);
		expect(p.subjects()).toHaveLength(1);
	});

	it("replaces known people and any email address inside free text, whole words only", () => {
		const p = new Pseudonymiser();
		p.alias("person", "Ana Lima");
		p.alias("person", "ana");
		const out = p.text("Ana Lima and ana pasted a banana recipe; cc bo@acme.test");
		expect(out).toBe("person-1 and person-2 pasted a banana recipe; cc person-3");
		expect(out).not.toMatch(/ana lima|bo@acme/i);
	});

	it("also hides the display name a handle or email stands for", () => {
		const p = new Pseudonymiser();
		p.alias("person", "ana.lima@acme.test");
		expect(p.text("Ana Lima (ana.lima) and LIMA again; Al is fine")).toBe("person-1 (person-1) and person-1 again; Al is fine");
	});

	it("aliases a roster name found only in free text, with the same alias as its other spellings, and alters nothing else", () => {
		const p = new Pseudonymiser();
		p.learn("person", "bo.chen@acme.test", ["Bo Chen"]);
		p.learn("machine", "finance-ws-7");
		p.learn("person", "mark.ito");
		const text = "Bo Chen shared Q3.xlsx from finance-ws-7; bo.chen@acme.test was cc'd. Mark the file, Will.";
		expect(p.text(text)).toBe("person-1 shared Q3.xlsx from machine-1; person-1 was cc'd. Mark the file, Will.");
		// Nobody is given an alias until they appear.
		expect(p.subjects().map((s) => s.key)).toEqual(["bo.chen@acme.test", "finance-ws-7"]);
		expect(p.text("Nothing to see in this sentence about Markus.")).toBe("Nothing to see in this sentence about Markus.");
	});

	it("aliases an email in a body even when the roster does not know it, joined to the person's handle", () => {
		const p = new Pseudonymiser();
		p.learn("person", "carla.diaz");
		expect(p.text("carla.diaz pasted it")).toBe("person-1 pasted it");
		expect(p.text("reply to carla.diaz@acme.test or dan@acme.test")).toBe("reply to person-1 or person-2");
	});

	it("learns nothing when pseudonymization is off, and stops at its cap", () => {
		const off = new Pseudonymiser(false);
		off.learn("person", "bo.chen");
		expect(off.text("bo.chen")).toBe("bo.chen");
		const p = new Pseudonymiser();
		for (let i = 0; i < MAX_ROSTER_SPELLINGS + 100; i++) p.learn("machine", `host-${i}`);
		expect(p.text(`host-${MAX_ROSTER_SPELLINGS + 50}`)).toBe(`host-${MAX_ROSTER_SPELLINGS + 50}`);
		expect(p.text("host-3")).toBe("machine-1");
	});

	it("passes names through when pseudonymization is off, still recording who was mentioned", () => {
		const p = new Pseudonymiser(false);
		expect(p.alias("person", "ana")).toBe("ana");
		expect(p.text("ask ana@acme.test")).toBe("ask ana@acme.test");
		expect(p.subjects().map((s) => s.alias)).toEqual(["ana", "ana@acme.test"]);
	});
});

describe("scrub", () => {
	it("drops content and credentials, aliases people and machines, keeps counts and names of things", () => {
		const p = new Pseudonymiser();
		const out = scrub(
			{
				user: "ana@acme.test",
				host_name: "ana-laptop",
				tool: "chatgpt",
				model: "gpt-4o",
				blocked: 4,
				prompt: "here is the contract for Acme",
				response: "Sure",
				value: "4111 1111 1111 1111",
				matched_text: "4111 1111 1111 1111",
				apiKey: "sk-live-abcdefghijklmnop",
				nested: { authorization: "Bearer abc", owners: ["bo", "cy"], value: 12 },
			},
			p
		) as Record<string, any>;
		expect(out).toEqual({
			user: "person-1",
			host_name: "machine-1",
			tool: "chatgpt",
			model: "gpt-4o",
			blocked: 4,
			nested: { owners: ["person-2", "person-3"], value: 12 },
		});
		expect(p.dropped).toBe(6);
		expect(JSON.stringify(out)).not.toMatch(/contract|4111|sk-live|Bearer/);
	});

	it("aliases a breakdown's labels when the caller says what they are", () => {
		const p = new Pseudonymiser();
		const out = scrub({ groups: [{ label: "ana", apiEquivalent: 3 }, { label: "bo", apiEquivalent: 1 }] }, p, { labelType: "person" }) as any;
		expect(out.groups.map((g: any) => g.label)).toEqual(["person-1", "person-2"]);
	});

	it("bounds what it passes on", () => {
		const p = new Pseudonymiser();
		const out = scrub({ list: Array.from({ length: 200 }, (_, i) => i), title: "x ".repeat(500) }, p) as any;
		expect(out.list).toHaveLength(50);
		expect(out.title.length).toBeLessThanOrEqual(240);
	});
});

describe("redactSecrets", () => {
	it("removes credential shapes", () => {
		const out = redactSecrets("key sk-ant-api03-abcdefghijk, xoxb-1234567890-abc, AKIAABCDEFGHIJKLMNOP and eyJhbGc.eyJzdWIi.sig");
		expect(out).not.toMatch(/sk-ant|xoxb|AKIA|eyJ/);
	});
});

describe("revealText", () => {
	it("puts names back for aliases, not for look-alikes", () => {
		const subjects = parseSubjects([
			{ alias: "person-1", type: "person", key: "ana" },
			{ alias: "person-10", type: "person", key: "bo" },
			{ alias: "x", type: "robot", key: "nope" },
		]);
		expect(subjects).toHaveLength(2);
		expect(revealText("person-1 and person-10", subjects)).toBe("ana and bo");
	});
});
