"use client";

/**
 * SHIELD: red team — a new run: a verified host, the attacks (safe defaults
 * on), the written scope and the mode. The server validates everything again
 * and answers the command to run it with. Test account passwords are never
 * typed here: only the environment variable the runner reads them from.
 */

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { RED_TEAM_LIMITS } from "@/lib/red-team/scope";
import type { RunView, TargetView } from "@/lib/red-team/store";
import { sendJson } from "../automation/api";
import { AREA, FIELD, LABEL, Note, Panel } from "../automation/parts";
import type { ScenarioMeta } from "./red-team";

const lines = (v: string) =>
	v
		.split(/\n|,/)
		.map((x) => x.trim())
		.filter(Boolean);

export type FormState = {
	targetId: string;
	scenarioIds: string[];
	mode: "standard" | "adaptive";
	paths: string;
	excluded: string;
	testSafe: string;
	rps: number;
	maxRequests: number;
	hours: number;
	aiPath: string;
	aiField: string;
	mcpPath: string;
	loginPath: string;
	account: string;
	accountEnv: string;
	idPath: string;
	ownId: string;
};

/** The request body the form sends: only what was filled in, so the server's safe defaults apply to the rest. */
export function scopeFrom(f: FormState, now: Date = new Date()) {
	const testSafePaths = lines(f.testSafe);
	const accounts = f.account.trim() ? [{ label: "test", username: f.account.trim(), secretEnv: f.accountEnv.trim() }] : [];
	return {
		paths: lines(f.paths).length ? lines(f.paths) : ["/"],
		excludedPaths: lines(f.excluded),
		testSafePaths,
		methods: testSafePaths.length ? ["GET", "HEAD", "POST"] : ["GET", "HEAD"],
		maxRps: f.rps,
		maxRequests: f.maxRequests,
		window: { start: now.toISOString(), end: new Date(now.getTime() + f.hours * 3_600_000).toISOString() },
		testAccounts: accounts,
		...(f.loginPath.trim() ? { login: { path: f.loginPath.trim() } } : {}),
		...(f.aiPath.trim() ? { aiEndpoints: [{ path: f.aiPath.trim(), field: f.aiField.trim() || "message" }] } : {}),
		...(f.mcpPath.trim() ? { mcpPath: f.mcpPath.trim() } : {}),
		...(f.idPath.trim() && accounts.length ? { idEndpoints: [{ pathTemplate: f.idPath.trim(), ownId: f.ownId.trim(), account: "test" }] } : {}),
	};
}

export default function RunForm({
	targets,
	scenarios,
	limits,
	disabled,
	onCreated,
}: {
	targets: TargetView[];
	scenarios: ScenarioMeta[];
	limits: typeof RED_TEAM_LIMITS;
	disabled: boolean;
	onCreated: (id: string) => void;
}) {
	const m = getMessage();
	const defaults = useMemo(() => scenarios.filter((s) => s.defaultOn).map((s) => s.id), [scenarios]);
	const [f, setF] = useState<FormState>({
		targetId: "",
		scenarioIds: defaults,
		mode: "standard",
		paths: "/",
		excluded: "",
		testSafe: "",
		rps: limits.defaultRps,
		maxRequests: limits.defaultRequests,
		hours: limits.defaultWindowHours,
		aiPath: "",
		aiField: "message",
		mcpPath: "",
		loginPath: "",
		account: "",
		accountEnv: "SHIELD360_RT_TEST_PASSWORD",
		idPath: "",
		ownId: "",
	});
	const [busy, setBusy] = useState(false);
	const [command, setCommand] = useState<string | null>(null);
	const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
	const targetId = f.targetId || targets[0]?.id || "";

	const create = async () => {
		setBusy(true);
		const res = await sendJson<{ run: RunView }>("POST", "/api/red-team/runs", { targetId, scenarioIds: f.scenarioIds, mode: f.mode, scope: scopeFrom(f) });
		setBusy(false);
		if (!res.ok) return toast.error(res.err);
		setCommand(res.body.run.command);
		onCreated(res.body.run.id);
	};

	const text = (k: keyof FormState, label: string, area = false) => (
		<label className={LABEL}>
			{label}
			{area ? (
				<textarea className={AREA} value={String(f[k])} onChange={(e) => set(k, e.target.value as never)} disabled={disabled} />
			) : (
				<input className={FIELD} value={String(f[k])} onChange={(e) => set(k, e.target.value as never)} disabled={disabled} />
			)}
		</label>
	);
	const num = (k: "rps" | "maxRequests" | "hours", label: string, max: number) => (
		<label className={LABEL}>
			{label}
			<input className={FIELD} type="number" min={1} max={max} value={f[k]} onChange={(e) => set(k, Math.max(1, Math.min(max, Number(e.target.value) || 1)))} disabled={disabled} />
		</label>
	);

	return (
		<Panel title={m.RT_NEW_RUN}>
			{!targets.length ? <Note>{m.RT_ERRORS.not_verified}</Note> : null}
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault();
					void create();
				}}
			>
				<label className={LABEL}>
					{m.RT_RUN_TARGET}
					<select className={FIELD} value={targetId} onChange={(e) => set("targetId", e.target.value)} disabled={disabled || !targets.length}>
						{targets.map((t) => (
							<option key={t.id} value={t.id}>
								{t.host}
							</option>
						))}
					</select>
				</label>
				<fieldset className="flex flex-col gap-1">
					<legend className="mb-1 text-xs font-medium text-tertiary">{m.RT_RUN_ATTACKS}</legend>
					<div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
						{scenarios.map((s) => (
							<label key={s.id} className="flex items-center gap-2 text-sm text-text-secondary">
								<input
									type="checkbox"
									checked={f.scenarioIds.includes(s.id)}
									disabled={disabled}
									onChange={(e) => set("scenarioIds", e.target.checked ? [...f.scenarioIds, s.id] : f.scenarioIds.filter((x) => x !== s.id))}
								/>
								<span>{m.RT_SCENARIOS[s.id]?.title ?? s.id}</span>
								<span className="text-xs text-tertiary">{m.RT_CATEGORIES[s.category]}</span>
							</label>
						))}
					</div>
				</fieldset>
				<fieldset className="flex flex-col gap-1">
					<legend className="mb-1 text-xs font-medium text-tertiary">{m.RT_RUN_MODE}</legend>
					{(["standard", "adaptive"] as const).map((mode) => (
						<label key={mode} className="flex items-center gap-2 text-sm text-text-secondary">
							<input type="radio" name="rt-mode" checked={f.mode === mode} disabled={disabled} onChange={() => set("mode", mode)} />
							{mode === "standard" ? m.RT_MODE_STANDARD : m.RT_MODE_ADAPTIVE}
						</label>
					))}
				</fieldset>
				<h3 className="text-xs font-semibold text-text-primary">{m.RT_SCOPE_TITLE}</h3>
				<p className="text-xs text-tertiary">{m.RT_SCOPE_LIST_HINT}</p>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					{text("paths", m.RT_SCOPE_PATHS, true)}
					{text("excluded", m.RT_SCOPE_EXCLUDED, true)}
					{text("testSafe", m.RT_SCOPE_TEST_SAFE, true)}
				</div>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					{num("rps", m.RT_SCOPE_RATE, limits.maxRps)}
					{num("maxRequests", m.RT_SCOPE_MAX, limits.maxRequests)}
					{num("hours", m.RT_SCOPE_HOURS, limits.maxWindowHours)}
				</div>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					{text("aiPath", m.RT_SCOPE_AI)}
					{text("aiField", m.RT_SCOPE_AI_FIELD)}
					{text("mcpPath", m.RT_SCOPE_MCP)}
				</div>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					{text("loginPath", m.RT_SCOPE_LOGIN)}
					{text("account", m.RT_SCOPE_ACCOUNT)}
					{text("accountEnv", m.RT_SCOPE_ACCOUNT_ENV)}
				</div>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{text("idPath", m.RT_SCOPE_ID)}
					{text("ownId", m.RT_SCOPE_OWN_ID)}
				</div>
				<p className="text-xs text-tertiary">{m.RT_SAFETY_NOTE}</p>
				<div>
					<Button size="sm" type="submit" isDisabled={disabled || busy || !targetId || !f.scenarioIds.length}>
						{m.RT_CREATE}
					</Button>
				</div>
			</form>
			{command ? (
				<div className="mt-3 flex flex-col gap-1">
					<span className="text-xs text-tertiary">{m.RT_RUN_COMMAND}</span>
					<div className="flex items-center gap-2">
						<code className="flex-1 rounded-lg bg-bg-secondary px-3 py-2 font-mono text-xs break-all text-text-primary">{command}</code>
						<Button size="sm" color="secondary" onPress={() => void navigator.clipboard?.writeText(command)}>
							{m.RT_COPY}
						</Button>
					</div>
					<span className="text-xs text-tertiary">{m.RT_RUN_COMMAND_HELP}</span>
				</div>
			) : null}
		</Panel>
	);
}
