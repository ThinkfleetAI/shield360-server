// SHIELD: the demo's colleague accounts — a few Northwind people who are
// members of the demo organisation, so AI requests and their reviews name a
// person rather than an id.
//
// Synthetic and inert, like the visitor's own account:
//   - ids carry the prefix the app refuses at every sign-in provider
//     (lib/demo/config.ts DEMO_COLLEAGUE_ID_PREFIX, app/auth.ts), and the
//     memberships guard refuses giving them access anywhere else;
//   - no password and no linked sign-in method (the seeder removes any);
//   - addresses on the reserved .example domain (RFC 2606, world.js), which
//     no mailbox or identity provider can hold;
//   - no administrator or owner role, so no plan or billing notice is
//     addressed to them, and they hold no seat (limits and licensing skip the
//     prefix; the demo organisation is exempt from plan limits anyway).
// Upserted by the seeder; the nightly reset never deletes users.

/** Must equal DEMO_COLLEAGUE_ID_PREFIX in src/lib/demo/config.ts (a test holds them together). */
const COLLEAGUE_ID_PREFIX = "demo_colleague_";

const colleagueId = (person) => `${COLLEAGUE_ID_PREFIX}${String(person.index).padStart(3, "0")}`;

/**
 * Who they are: the Legal lead reviews AI requests and keeps the findings
 * register (Compliance officer); the second Legal colleague writes impact
 * assessments and judges corrective actions (Compliance officer, so the lead
 * never approves or verifies their own work); the others ask for AI tools
 * (Member). Picked by department and position, so the same seed gives the
 * same people.
 */
function demoColleagues(world) {
	const inDept = (dept) => world.people.filter((p) => p.department === dept);
	const nth = (dept, n) => inDept(dept)[Math.min(n, inDept(dept).length - 1)];
	const picks = [
		[nth("Legal", 0), "compliance"],
		[nth("Legal", 1), "compliance"],
		[nth("Data Science", 1), "member"],
		[nth("Marketing", 1), "member"],
		[nth("Marketing", 2), "member"],
		[nth("Customer Support", 1), "member"],
		[nth("Product", 1), "member"],
		[nth("Sales", 1), "member"],
		[nth("Engineering", 2), "member"],
	];
	const seen = new Set();
	const out = [];
	for (const [person, role] of picks) {
		if (!person || seen.has(person.index)) continue;
		seen.add(person.index);
		out.push({ id: colleagueId(person), email: person.email, name: person.displayName, role, person });
	}
	return out;
}

/** The two Compliance officers: the lead (reviews, approves, records steps) and the author (writes, verifies). */
function complianceOfficers(world) {
	const legal = world.people.filter((p) => p.department === "Legal");
	return { lead: legal[0], author: legal[Math.min(1, legal.length - 1)] };
}

module.exports = { COLLEAGUE_ID_PREFIX, colleagueId, complianceOfficers, demoColleagues };
