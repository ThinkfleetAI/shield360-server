import getMessage from "@/constants/messages";
import type { HpCollision } from "@/lib/platform/edge/honeypot-controls";

// SHIELD: honeypot controls — the plain sentences the Honeypots panel shows for collisions and instance issues.

/** A plain sentence for a collision. Pure. */
export function collisionText(c: HpCollision): string {
	const m = getMessage();
	if (c.kind === "port") return m.HPC_COLLISION_PORT(c.subject, c.detail);
	if (c.kind === "decoy_path") return m.HPC_COLLISION_DECOY(c.subject, c.detail);
	return m.HPC_COLLISION_INTERNAL;
}

/** An instance's issue, named: "Decoy port :2222 (ssh) collides with a real listener on edge-prod, ...". Pure. */
export function namedIssue(name: string, issue: string): string {
	return issue.includes("on this machine") ? issue.replace("on this machine", `on ${name}`) : `${name}: ${issue}`;
}

