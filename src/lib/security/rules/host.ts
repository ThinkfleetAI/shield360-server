import type { CompileNote, LayerResult } from "./compile";
import { isThresholdRule, type AttackCategory, type SecurityRule, type SecurityRuleSet } from "./model";

// SHIELD: host agent — the host layer of the rules engine, with honest
// coverage. The host agent does not run rules: it watches the machine and
// catches what an attack does once it got through (a shell, a file read, a
// connection), then freezes, kills or blocks by the organization's host
// settings. So, per rule:
//
//   report_only    a category whose outcome the host sees: command, code and
//                  template injection and deserialization (the shell or
//                  program they start), path traversal and file writes
//                  (credential and key files read), SSRF (the cloud metadata
//                  service asked), outbound (destinations new to a program),
//                  shell_spawn and deception (its own decoys). "After the
//                  fact": it can stop the process, not the request.
//   not_enforced   the same, with no host agent reporting in the environment
//   not_applicable everything else (SQL, XSS, XXE, prompt injection, rates,
//                  bots, ports, Edge's own entries): the host cannot see it
//
// Any attack ("any_attack") is report_only with the same caveat.

export type HostCompileContext = { hosts: number; ebpf: number; auto: boolean };

export type HostNoteCode = "host_after_the_fact" | "host_shell" | "host_files" | "host_metadata" | "host_outbound" | "host_decoys" | "host_uploads" | "host_none" | "host_no_ebpf" | "host_auto_actions" | "host_monitor_only";

const SEES: Partial<Record<AttackCategory, HostNoteCode>> = {
	command_injection: "host_shell",
	code_injection: "host_shell",
	template_injection: "host_shell",
	deserialization: "host_shell",
	shell_spawn: "host_shell",
	path_traversal: "host_files",
	file_write: "host_files",
	ssrf: "host_metadata",
	outbound: "host_outbound",
	deception: "host_decoys",
	// SHIELD: uploads — a script or program written into a web or upload folder, made executable or run (host.upload).
	upload_backdoor: "host_uploads",
};

const result = (): LayerResult => ({ layer: "host", status: "not_applicable", notes: [], outputs: [] });

export function compileHostRule(rule: SecurityRule, ctx: HostCompileContext | null): LayerResult {
	const r = result();
	// SHIELD: one rules engine — threshold rules are the threshold evaluator's.
	if (!rule.enabled || isThresholdRule(rule)) return r;
	const t = rule.threat;
	const sees: HostNoteCode | null = t.kind === "any_attack" ? "host_after_the_fact" : t.kind === "attack" ? SEES[t.category] ?? null : null;
	if (!sees) return r;
	const notes: HostNoteCode[] = sees === "host_after_the_fact" ? ["host_after_the_fact"] : ["host_after_the_fact", sees];
	if (!ctx || ctx.hosts === 0) {
		r.status = "not_enforced";
		notes.push("host_none");
	} else {
		r.status = "report_only";
		if (ctx.ebpf < ctx.hosts) notes.push("host_no_ebpf");
		notes.push(ctx.auto ? "host_auto_actions" : "host_monitor_only");
	}
	r.notes = notes.map((code) => ({ code }) as CompileNote);
	return r;
}

export function compileHost(set: SecurityRuleSet, ctx: HostCompileContext | null): Record<string, LayerResult> {
	return Object.fromEntries(set.rules.map((rule) => [rule.id, compileHostRule(rule, ctx)]));
}
