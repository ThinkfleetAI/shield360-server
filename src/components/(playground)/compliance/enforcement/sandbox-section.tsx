"use client";

/**
 * SHIELD: sandbox policy — Compliance → Policies → Coding agents → Agent
 * sandboxes. What OpenShell sandboxes may reach (`sandboxEgress`) and read or
 * write (`sandboxPaths`) beyond the AI tools allowed on the AI tools section.
 * Both are enforcement settings: saved with the page's Save, under change
 * control, and overridable per environment (an override replaces the list).
 *
 * Entries are checked here with the rules the server applies on save
 * (lib/platform/openshell/model.ts); the server checks again and refuses with
 * 400 whatever is sent.
 */

import { useState } from "react";
import Link from "next/link";
import { Boxes, Trash2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import {
	EGRESS_ACCESS,
	EGRESS_MODES,
	EGRESS_PROTOCOLS,
	MAX_EGRESS_RULES,
	SANDBOX_EGRESS_KEY,
	SANDBOX_PATHS_KEY,
	type SandboxEgressRule,
	parseEgressRule,
	parseSandboxPaths,
	storedSandboxEgress,
	storedSandboxPaths,
} from "@/lib/platform/openshell/model";
import { APPLIES, CELL_SELECT, HINT, OverrideMark, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";

export const OPENSHELL_PAGE = "/compliance/openshell";

const FIELD =
	"w-full rounded-sm border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";
const BUTTON =
	"rounded-md border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-stone-700 dark:text-stone-100 dark:hover:bg-stone-800";

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** "GET /repos/**" per line into request rules; a line without a method is left for the server to refuse. */
const requests = (text: string) =>
	lines(text).map((line) => {
		const [method, ...rest] = line.split(/\s+/);
		return { method, path: rest.join(" ") };
	});

type Draft = { name: string; hosts: string; ports: string; protocol: string; access: string; allow: string; deny: string; binaries: string; mode: string };
const EMPTY: Draft = { name: "", hosts: "", ports: "443", protocol: "rest", access: "full", allow: "", deny: "", binaries: "", mode: "block" };

function requestSummary(rule: SandboxEgressRule): string {
	const m = getMessage();
	if (rule.protocol === "tcp") return m.SANDBOX_EGRESS_CONNECTION_ONLY;
	if (rule.allow?.length) return m.SANDBOX_EGRESS_ALLOWED_COUNT(rule.allow.length, rule.deny?.length ?? 0);
	const access = m.SANDBOX_EGRESS_ACCESS[rule.access ?? "full"] ?? rule.access ?? "";
	return rule.deny?.length ? `${access} · ${m.SANDBOX_EGRESS_REFUSED_COUNT(rule.deny.length)}` : access;
}

function EgressRules() {
	const m = getMessage();
	const { value, set, canEdit, saving } = useEnforcementPolicy();
	const rules = storedSandboxEgress(value(SANDBOX_EGRESS_KEY));
	const [draft, setDraft] = useState<Draft>(EMPTY);
	const [error, setError] = useState<string | null>(null);
	const disabled = !canEdit || saving;
	const full = rules.length >= MAX_EGRESS_RULES;
	const field = (key: keyof Draft) => ({
		value: draft[key],
		disabled: disabled || full,
		onChange: (e: { target: { value: string } }) => {
			setDraft({ ...draft, [key]: e.target.value });
			setError(null);
		},
	});

	const add = () => {
		const custom = draft.protocol === "rest" && draft.access === "custom";
		const parsed = parseEgressRule({
			name: draft.name.trim(),
			hosts: lines(draft.hosts),
			ports: draft.ports.split(/[\s,]+/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
			protocol: draft.protocol,
			...(draft.protocol === "rest" && !custom ? { access: draft.access } : {}),
			...(custom ? { allow: requests(draft.allow) } : {}),
			...(draft.protocol === "rest" && draft.deny.trim() ? { deny: requests(draft.deny) } : {}),
			binaries: lines(draft.binaries),
			mode: draft.mode,
		});
		if (!parsed.ok) {
			setError(m.CENTRAL_POLICY_INVALID_SANDBOX_EGRESS(draft.name.trim(), m.SANDBOX_EGRESS_REASONS[parsed.reason]));
			return;
		}
		if (rules.some((r) => r.name === parsed.rule.name)) {
			setError(m.CENTRAL_POLICY_INVALID_SANDBOX_EGRESS(parsed.rule.name, m.SANDBOX_EGRESS_REASONS.duplicate_name));
			return;
		}
		set(SANDBOX_EGRESS_KEY, [...rules, parsed.rule]);
		setDraft(EMPTY);
		setError(null);
	};

	return (
		<div>
			<div className="flex flex-wrap items-center gap-2">
				<Label id="sandbox-egress-title">{m.SANDBOX_EGRESS_TITLE}</Label>
				<OverrideMark settingKey={SANDBOX_EGRESS_KEY} label={m.SANDBOX_EGRESS_TITLE} />
			</div>
			<p className={HINT}>{m.SANDBOX_EGRESS_HINT}</p>
			{rules.length === 0 ? (
				<p className={`mt-2 ${HINT}`}>{m.SANDBOX_EGRESS_EMPTY}</p>
			) : (
				<div className="mt-2 overflow-x-auto">
					<table className="w-full min-w-[640px] text-left text-xs" aria-labelledby="sandbox-egress-title">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_NAME}</th>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_HOSTS}</th>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_PORTS}</th>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_REQUESTS}</th>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_BINARIES}</th>
								<th className="py-1 pr-3 font-medium">{m.SANDBOX_EGRESS_COL_MODE}</th>
								<th className="py-1 font-medium">
									<span className="sr-only">{m.SANDBOX_EGRESS_REMOVE_COLUMN}</span>
								</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{rules.map((rule) => (
								<tr key={rule.name} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="py-1.5 pr-3 font-mono">{rule.name}</td>
									<td className="py-1.5 pr-3 font-mono">{rule.hosts.join(", ")}</td>
									<td className="py-1.5 pr-3 font-mono">{rule.ports.join(", ")}</td>
									<td className="py-1.5 pr-3">{requestSummary(rule)}</td>
									<td className="py-1.5 pr-3 font-mono">{rule.binaries.length ? rule.binaries.join(", ") : m.SANDBOX_EGRESS_ANY_BINARY}</td>
									<td className="py-1.5 pr-3">{m.SANDBOX_EGRESS_MODE_SHORT[rule.mode]}</td>
									<td className="py-1.5 text-right">
										<button
											type="button"
											disabled={disabled}
											onClick={() => set(SANDBOX_EGRESS_KEY, rules.filter((r) => r.name !== rule.name))}
											aria-label={m.SANDBOX_EGRESS_REMOVE(rule.name)}
											className="rounded-sm p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
										>
											<Trash2 className="size-3.5" aria-hidden />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<form
				className="mt-3 grid gap-2 border-t border-stone-200 pt-3 dark:border-stone-700 sm:grid-cols-2"
				aria-label={m.SANDBOX_EGRESS_FORM_TITLE}
				onSubmit={(e) => {
					e.preventDefault();
					add();
				}}
			>
				<p className="text-xs font-medium text-stone-700 dark:text-stone-200 sm:col-span-2">{m.SANDBOX_EGRESS_FORM_TITLE}</p>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.SANDBOX_EGRESS_NAME}
					<input type="text" autoComplete="off" spellCheck={false} placeholder={m.SANDBOX_EGRESS_NAME_PLACEHOLDER} className={FIELD} {...field("name")} />
				</label>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.SANDBOX_EGRESS_PORTS}
					<input type="text" inputMode="numeric" autoComplete="off" className={FIELD} {...field("ports")} />
				</label>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300 sm:col-span-2">
					{m.SANDBOX_EGRESS_HOSTS}
					<textarea rows={2} spellCheck={false} className={FIELD} {...field("hosts")} />
				</label>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.SANDBOX_EGRESS_PROTOCOL}
					<select className={CELL_SELECT} {...field("protocol")}>
						{EGRESS_PROTOCOLS.map((p) => (
							<option key={p} value={p}>
								{m.SANDBOX_EGRESS_PROTOCOLS[p]}
							</option>
						))}
					</select>
				</label>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.SANDBOX_EGRESS_ACCESS_LABEL}
					<select className={CELL_SELECT} {...field("access")} disabled={disabled || full || draft.protocol !== "rest"}>
						{[...EGRESS_ACCESS, "custom"].map((a) => (
							<option key={a} value={a}>
								{m.SANDBOX_EGRESS_ACCESS[a]}
							</option>
						))}
					</select>
				</label>
				{draft.protocol === "rest" && draft.access === "custom" ? (
					<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300 sm:col-span-2">
						{m.SANDBOX_EGRESS_ALLOW}
						<textarea rows={3} spellCheck={false} className={FIELD} {...field("allow")} />
					</label>
				) : null}
				{draft.protocol === "rest" ? (
					<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300 sm:col-span-2">
						{m.SANDBOX_EGRESS_DENY}
						<textarea rows={2} spellCheck={false} className={FIELD} {...field("deny")} />
					</label>
				) : null}
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300 sm:col-span-2">
					{m.SANDBOX_EGRESS_BINARIES}
					<textarea rows={2} spellCheck={false} className={FIELD} {...field("binaries")} />
				</label>
				<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300 sm:col-span-2">
					{m.SANDBOX_EGRESS_MODE}
					<select className={CELL_SELECT} {...field("mode")}>
						{EGRESS_MODES.map((mode) => (
							<option key={mode} value={mode}>
								{m.SANDBOX_EGRESS_MODES[mode]}
							</option>
						))}
					</select>
				</label>
				<div className="flex flex-wrap items-center gap-2 sm:col-span-2">
					<button type="submit" className={BUTTON} disabled={disabled || full || !draft.name.trim() || !draft.hosts.trim()}>
						{m.SANDBOX_EGRESS_ADD}
					</button>
					<span className={HINT}>{m.SANDBOX_EGRESS_REQUEST_LINE}</span>
				</div>
				{error ? (
					<p role="alert" className="text-xs text-red-600 dark:text-red-400 sm:col-span-2">
						{error}
					</p>
				) : null}
			</form>
		</div>
	);
}

function SandboxPaths() {
	const m = getMessage();
	const { value, set, canEdit, saving } = useEnforcementPolicy();
	const stored = storedSandboxPaths(value(SANDBOX_PATHS_KEY));
	const storedText = { readOnly: stored.readOnly.join("\n"), readWrite: stored.readWrite.join("\n") };
	const [draft, setDraft] = useState<{ readOnly: string; readWrite: string } | null>(null);
	const [error, setError] = useState<string | null>(null);
	const current = draft ?? storedText;
	const disabled = !canEdit || saving;
	const apply = () => {
		const parsed = parseSandboxPaths({ readOnly: lines(current.readOnly), readWrite: lines(current.readWrite) });
		if (!parsed.ok) {
			setError(m.CENTRAL_POLICY_INVALID_SANDBOX_PATHS(parsed.path ?? "", m.SANDBOX_PATHS_REASONS[parsed.reason]));
			return;
		}
		set(SANDBOX_PATHS_KEY, parsed.paths);
		setDraft(null);
		setError(null);
	};
	return (
		<div className="mt-4 border-t border-stone-200 pt-3 dark:border-stone-700">
			<div className="flex flex-wrap items-center gap-2">
				<Label>{m.SANDBOX_PATHS_TITLE}</Label>
				<OverrideMark settingKey={SANDBOX_PATHS_KEY} label={m.SANDBOX_PATHS_TITLE} />
			</div>
			<p className={HINT}>{m.SANDBOX_PATHS_HINT}</p>
			<div className="mt-2 grid gap-2 sm:grid-cols-2">
				{(["readOnly", "readWrite"] as const).map((key) => (
					<label key={key} className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
						{key === "readOnly" ? m.SANDBOX_PATHS_READ_ONLY : m.SANDBOX_PATHS_READ_WRITE}
						<textarea
							rows={3}
							spellCheck={false}
							disabled={disabled}
							className={FIELD}
							value={current[key]}
							aria-invalid={error ? true : undefined}
							onChange={(e) => {
								setDraft({ ...current, [key]: e.target.value });
								setError(null);
							}}
						/>
					</label>
				))}
			</div>
			<div className="mt-2 flex items-center gap-2">
				<button type="button" className={BUTTON} disabled={disabled || draft === null} onClick={apply}>
					{m.SANDBOX_PATHS_APPLY}
				</button>
			</div>
			{error ? (
				<p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
		</div>
	);
}

export default function SandboxSection() {
	const m = getMessage();
	return (
		<section className={SECTION} aria-labelledby="sandbox-policy-title">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-0.5">
					<Label id="sandbox-policy-title" className="flex items-center gap-2">
						<Boxes className="size-3.5" aria-hidden />
						{m.SANDBOX_POLICY_TITLE}
					</Label>
					<p className={HINT}>{m.SANDBOX_POLICY_HINT}</p>
					<p className={APPLIES}>{m.SANDBOX_POLICY_APPLIES}</p>
				</div>
				<Link href={OPENSHELL_PAGE} className="text-xs text-sky-700 underline dark:text-sky-400">
					{m.SANDBOX_POLICY_DELIVERY_LINK}
				</Link>
			</div>
			<div className="mt-3 border-t border-stone-200 pt-3 dark:border-stone-700">
				<EgressRules />
			</div>
			<SandboxPaths />
		</section>
	);
}
