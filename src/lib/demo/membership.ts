import { demoEnabled, isDemoColleagueId, isDemoOrganisationId, isDemoUserId } from "@/lib/demo/config";
import { logDemoRefusal } from "@/lib/demo/log";

// SHIELD: the shared demo user belongs to the demo organisation and nothing else.
//
// Its email is public (anyone can read it from the demo session), so without
// these checks any organisation admin could invite it, or share a database
// config with it, and the next demo visitor would land in — or be able to
// switch to — the attacker's organisation. A second membership also makes the
// demo sign-in and the seeder refuse, taking the demo down.
//
// Every path that gives an existing user a membership or a config link asks
// refusesDemoUserTarget first; switching organisation or project asks
// refusesDemoSwitch. Both are false whenever the demo is off.

/** True (and logged) when `userId` is the shared demo user: it must not be added anywhere. */
export function refusesDemoUserTarget(userId: unknown, action: string): boolean {
	// SHIELD: a demo colleague account (synthetic, seeded) is never given access elsewhere either.
	if (isDemoColleagueId(userId)) {
		logDemoRefusal(action, "a demo colleague account cannot be given another membership or access");
		return true;
	}
	if (!demoEnabled() || !isDemoUserId(userId)) return false;
	logDemoRefusal(action, "the shared demo user cannot be given another membership or access");
	return true;
}

/** True (and logged) when the demo user tries to make any organisation but the demo one current. */
export function refusesDemoSwitch(userId: unknown, organisationId: unknown, action: string): boolean {
	if (!demoEnabled() || !isDemoUserId(userId) || isDemoOrganisationId(organisationId)) return false;
	logDemoRefusal(action, "the shared demo user can only use the demo organization");
	return true;
}
