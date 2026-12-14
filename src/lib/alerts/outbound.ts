// SHIELD: what of an alert's attributes may leave the platform.
//
// Attributes are stored with the alert as its producer gave them: the in-app
// view and the AI analyst (which pseudonymises them) read them there. Some
// name who or what an alert is about — a detection's subject, a person, a
// machine. Those never go out to a channel (Slack, Teams, email, PagerDuty,
// webhooks): every outbound message is built through outboundAttributes, so a
// future producer that adds such a key is covered without knowing this list.
// What goes out instead is the hashed groupKey and the counts.

/** Keys, compared without case, dashes or underscores, that name someone or something. */
const IDENTIFYING = new Set([
	"subject",
	"subjecttype",
	"subjectvalue",
	"user",
	"username",
	"useremail",
	"email",
	"actor",
	"actoremail",
	"actorid",
	"person",
	"people",
	"host",
	"hostname",
	"machine",
	"computer",
	"device",
	"session",
	"sessionid",
	"ip",
	"ipaddress",
	// SHIELD: detections from logs — a client's network address.
	"address",
	"clientaddress",
]);

const normalise = (key: string) => key.toLowerCase().replace(/[-_.]/g, "");

export const isIdentifyingAttribute = (key: string) => IDENTIFYING.has(normalise(key));

/** The attributes an outbound channel may carry. */
export function outboundAttributes(attributes: unknown): Record<string, string | number | boolean> {
	const out: Record<string, string | number | boolean> = {};
	if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return out;
	for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
		if (isIdentifyingAttribute(key)) continue;
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[key] = value;
	}
	return out;
}
