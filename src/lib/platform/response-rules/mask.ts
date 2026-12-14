import type { ResponseGroup } from "@/lib/platform/response-rules/shared";

// SHIELD: response rules — the masked form of a target for viewers who may not
// see client addresses: a network, never the address. Pure and client-safe
// (judge.ts re-exports it), so the live map replay can mask in shared code.

export function maskTarget(kind: ResponseGroup, target: string): string {
	if (kind !== "client_ip") return kind === "agent_key" ? "agent key" : target;
	const [ip] = target.split("/");
	if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}::/48`;
	const parts = ip.split(".");
	return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "client";
}
