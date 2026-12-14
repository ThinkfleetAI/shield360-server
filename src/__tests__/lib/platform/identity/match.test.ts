import { accountKey, hostKey, matchUsers } from "@/lib/platform/identity/match";

const person = (id: string, upn: string, accountName = "", email = "") => ({ connectorId: "identity:e", externalId: id, upn, email, accountName });

const ALICE = person("1", "alice.smith@contoso.com", "asmith");
const RYAN = person("2", "ryan.rader@contoso.com");
const ROB = person("3", "rob.rader@contoso.com");
const DANA = person("4", "dana@contoso.com", "", "dana.lee@contoso.com");

describe("host and account keys", () => {
	it("agree across sources", () => {
		expect(hostKey("Ryans-MacBook-Pro.local")).toBe("ryans-macbook-pro");
		expect(hostKey("RYANS-MACBOOK-PRO")).toBe("ryans-macbook-pro");
		expect(hostKey("ws-042.corp.contoso.com")).toBe("ws-042");
		expect(accountKey("CONTOSO\\ASmith")).toBe("asmith");
	});
});

describe("matching collector users to the directory", () => {
	const none = new Map<string, string[]>();

	it("matches the on-premises account name", () => {
		const m = matchUsers(["asmith"], none, [ALICE, RYAN], []);
		expect(m.get("asmith")).toMatchObject({ person: ALICE, method: "account" });
	});

	it("matches the sign-in's local part, and the email's", () => {
		const m = matchUsers(["dana.lee", "dana"], none, [DANA], []);
		expect(m.get("dana.lee")?.method).toBe("account");
		expect(m.get("dana")?.method).toBe("account");
	});

	it("matches the same name punctuated differently", () => {
		expect(matchUsers(["ryanrader"], none, [RYAN, ALICE], []).get("ryanrader")).toMatchObject({ person: RYAN, method: "name" });
	});

	it("matches through a single-user computer's owner when the name does not say", () => {
		const m = matchUsers(["rr"], new Map([["rr", ["Ryans-MacBook-Pro.local"]]]), [RYAN, ROB], [
			{ hostKey: "ryans-macbook-pro", primaryUser: "ryan.rader@contoso.com", lastUser: "" },
		]);
		expect(m.get("rr")).toMatchObject({ person: RYAN, method: "device" });
	});

	it("matches through EDR's last sign-in in DOMAIN\\name form", () => {
		const m = matchUsers(["localadmin"], new Map([["localadmin", ["WS-042"]]]), [ALICE], [
			{ hostKey: "ws-042", primaryUser: "", lastUser: "CONTOSO\\asmith" },
		]);
		expect(m.get("localadmin")).toMatchObject({ person: ALICE, method: "device" });
	});

	it("does not give a shared computer's owner to everyone who uses it", () => {
		const m = matchUsers(
			["labuser", "student"],
			new Map([
				["labuser", ["LAB-01"]],
				["student", ["LAB-01"]],
			]),
			[ALICE],
			[{ hostKey: "lab-01", primaryUser: "alice.smith@contoso.com", lastUser: "" }]
		);
		expect(m.size).toBe(0);
	});

	it("leaves an ambiguous name unmatched rather than guess", () => {
		// "rader" could be Ryan or Rob.
		expect(matchUsers(["rader"], none, [RYAN, ROB], []).size).toBe(0);
	});

	it("counts one person seen by two sources as one", () => {
		const fromOther = { ...RYAN, connectorId: "identity:other", externalId: "x" };
		expect(matchUsers(["ryanrader"], none, [RYAN, fromOther], []).get("ryanrader")?.method).toBe("name");
	});

	it("leaves someone the directory does not know unmatched", () => {
		expect(matchUsers(["contractor7"], none, [ALICE, RYAN], []).size).toBe(0);
	});
});
