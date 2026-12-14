import { connect } from "net";
import { isClamAddress } from "./shared";

// SHIELD: uploads — "Test connection" from the platform itself, for
// self-hosted Shield360 only (the platform runs on the customer's network).
// The hosted edition never connects to a customer's scanner: apps test it from
// where they run and report back (sdk/rasp/README.md `deepScan.testId`).
// clamd `zPING`, expecting `PONG`, within a short timeout.

export type PingResult = { ok: true } | { ok: false; reason: "address" | "unreachable" | "timeout" | "reply" };

export function pingClamd(address: string, timeoutMs = 3000): Promise<PingResult> {
	if (!isClamAddress(address)) return Promise.resolve({ ok: false, reason: "address" });
	return new Promise((resolve) => {
		const tcp = /^tcp:(.+):(\d+)$/.exec(address);
		const socket = address.startsWith("unix:") ? connect({ path: address.slice(5) }) : connect({ host: (tcp as RegExpExecArray)[1].replace(/^\[|\]$/g, ""), port: Number((tcp as RegExpExecArray)[2]) });
		let reply = "";
		let done = false;
		const finish = (r: PingResult) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			socket.destroy();
			resolve(r);
		};
		const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs);
		socket.once("connect", () => socket.write("zPING\u0000"));
		socket.on("data", (d: Buffer) => {
			reply += d.toString("latin1");
			const end = reply.indexOf("\u0000");
			if (end >= 0 || reply.length > 64) finish(reply.slice(0, end >= 0 ? end : undefined).trim() === "PONG" ? { ok: true } : { ok: false, reason: "reply" });
		});
		socket.once("end", () => finish(reply.trim().replace(/\u0000.*/, "") === "PONG" ? { ok: true } : { ok: false, reason: "reply" }));
		socket.once("error", () => finish({ ok: false, reason: "unreachable" }));
	});
}
