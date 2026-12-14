"use client";

// SHIELD: managed tiers — Settings → Managed service → Pre-approved
// playbooks. A Guard+ organisation names actions its provider may take in one
// environment without asking each time, with limits (longest duration,
// routes, apps), and revokes them at any time. The server enforces the tier,
// the limits and who may manage them; this only offers what it would accept.

import { useCallback, useEffect, useState } from "react";
import { Loader2, ListChecks } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

type Template = "block_address" | "virtual_patch_kev" | "route_waf_block";
type Playbook = {
	id: string;
	databaseConfigId: string;
	template: Template;
	name: string;
	maxDurationMinutes: number | null;
	routes: string[];
	apps: string[];
	layer: string | null;
	status: "active" | "revoked";
	lastTriggeredAt: string | null;
};
type View = {
	playbooks: Playbook[];
	templates: Template[];
	environments: { id: string; name: string }[];
	tier: string | null;
	defaultDurationMinutes: number;
	maxDurationMinutes: number;
	canManage: boolean;
	canTrigger: boolean;
};

const list = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((v) => v.trim())
		.filter(Boolean);

/** What a playbook allows, in a line. */
export function scopeLine(p: Pick<Playbook, "maxDurationMinutes" | "routes" | "apps" | "template" | "layer">): string {
	const m = getMessage();
	const parts = [p.maxDurationMinutes ? m.MANAGED_PLAYBOOK_SCOPE_DURATION(m.MANAGED_DURATION(p.maxDurationMinutes)) : m.MANAGED_PLAYBOOK_SCOPE_UNTIMED];
	if (p.routes.length) parts.push(m.MANAGED_PLAYBOOK_SCOPE_ROUTES(p.routes.join(", ")));
	if (p.template === "virtual_patch_kev") {
		parts.push(p.apps.length ? m.MANAGED_PLAYBOOK_SCOPE_APPS(p.apps.join(", ")) : m.MANAGED_PLAYBOOK_SCOPE_ANY_APP);
		if (p.layer === "edge" || p.layer === "sdk") parts.push(m.MANAGED_ACTION_LAYER_LABEL[p.layer]);
	}
	return m.MANAGED_PLAYBOOK_SCOPE(parts);
}

export default function ManagedPlaybooks({ refreshKey = 0 }: { refreshKey?: number }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [template, setTemplate] = useState<Template>("block_address");
	const [environment, setEnvironment] = useState("");
	const [name, setName] = useState("");
	const [hours, setHours] = useState("24");
	const [routes, setRoutes] = useState("");
	const [apps, setApps] = useState("");
	const [layer, setLayer] = useState<"edge" | "sdk">("edge");
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch("/api/managed/playbooks", { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: View } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setView(body.data);
			setEnvironment((e) => e || body.data!.environments[0]?.id || "");
			setState("ready");
		} catch {
			setState("failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load, refreshKey]);

	const send = async (url: string, method: string, body?: unknown) => {
		setBusy(true);
		try {
			const response = await fetch(url, { method, headers: { ...getRequestHeaders({}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
			const parsed = (await response.json().catch(() => null)) as { err?: string } | null;
			return { ok: response.ok, err: parsed?.err };
		} catch {
			return { ok: false, err: undefined };
		} finally {
			setBusy(false);
		}
	};

	const minutes = hours.trim() ? Math.round(Number(hours) * 60) : null;
	const create = async () => {
		const result = await send("/api/managed/playbooks", "POST", {
			template,
			databaseConfigId: environment,
			name: name.trim() || undefined,
			...(minutes ? { maxDurationMinutes: minutes } : {}),
			...(template === "route_waf_block" ? { routes: list(routes) } : {}),
			...(template === "virtual_patch_kev" ? { apps: list(apps), layer } : {}),
		});
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_ACTION_FAILED, { id: "managed-playbook" });
			return;
		}
		toast.success(m.MANAGED_PLAYBOOK_CREATED, { id: "managed-playbook" });
		setName("");
		setRoutes("");
		setApps("");
		await load();
	};

	const revoke = async (p: Playbook) => {
		if (!window.confirm(m.MANAGED_PLAYBOOK_REVOKE_CONFIRM(p.name))) return;
		const result = await send(`/api/managed/playbooks/${p.id}`, "DELETE");
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_ACTION_FAILED, { id: "managed-playbook" });
			return;
		}
		toast.success(m.MANAGED_PLAYBOOK_REVOKED_DONE, { id: "managed-playbook" });
		await load();
	};

	if (state === "loading" && !view) {
		return (
			<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="h-3.5 w-3.5 animate-spin" />
				{m.MANAGED_PLAYBOOKS_LOADING}
			</div>
		);
	}
	if (state === "failed" && !view) {
		return (
			<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
				<span>{m.MANAGED_PLAYBOOKS_LOAD_FAILED}</span>
				<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return null;
	const guardPlus = view.tier === "guard_plus";
	const envName = (id: string) => view.environments.find((e) => e.id === id)?.name ?? id;
	const canCreate = view.canManage && !!environment && !busy && (template !== "route_waf_block" || list(routes).length > 0) && (minutes === null || minutes >= 5);

	return (
		<section className="flex flex-col gap-3" data-testid="managed-playbooks">
			<div>
				<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
					<ListChecks className="h-4 w-4" />
					{m.MANAGED_PLAYBOOKS_TITLE}
				</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_PLAYBOOKS_DESCRIPTION}</p>
			</div>
			{!guardPlus ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.MANAGED_PLAYBOOKS_TIER_NOTE}</p> : null}
			{view.canManage ? (
				<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="managed-playbook-form">
					<div className="flex flex-wrap items-end gap-2">
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_TEMPLATE}</Label>
							<Select value={template} onValueChange={(v) => setTemplate(v as Template)}>
								<SelectTrigger className="h-8 w-[320px] text-xs" aria-label={m.MANAGED_PLAYBOOK_FIELD_TEMPLATE}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{view.templates.map((t) => (
										<SelectItem key={t} value={t} className="text-xs">
											{m.MANAGED_PLAYBOOK_TEMPLATE_NAME[t]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_ENVIRONMENT}</Label>
							<Select value={environment} onValueChange={setEnvironment} disabled={!view.environments.length}>
								<SelectTrigger className="h-8 w-[220px] text-xs" aria-label={m.MANAGED_PLAYBOOK_FIELD_ENVIRONMENT}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{view.environments.map((e) => (
										<SelectItem key={e.id} value={e.id} className="text-xs">
											{e.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_PLAYBOOK_TEMPLATE_HINT[template]}</p>
					<div className="flex flex-wrap items-end gap-2">
						<div className="flex flex-col gap-1">
							<Label htmlFor="playbook-name" className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_NAME}</Label>
							<Input id="playbook-name" value={name} maxLength={120} placeholder={m.MANAGED_PLAYBOOK_TEMPLATE_NAME[template]} onChange={(e) => setName(e.target.value)} className="h-8 w-[280px] text-xs" />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="playbook-hours" className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_DURATION}</Label>
							<Input id="playbook-hours" type="number" min={1} max={view.maxDurationMinutes / 60} value={hours} onChange={(e) => setHours(e.target.value)} className="h-8 w-[120px] text-xs" />
						</div>
						{template === "route_waf_block" ? (
							<div className="flex flex-col gap-1">
								<Label htmlFor="playbook-routes" className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_ROUTES}</Label>
								<Input id="playbook-routes" value={routes} onChange={(e) => setRoutes(e.target.value)} className="h-8 w-[240px] text-xs" />
							</div>
						) : null}
						{template === "virtual_patch_kev" ? (
							<>
								<div className="flex flex-col gap-1">
									<Label htmlFor="playbook-apps" className="text-xs">{m.MANAGED_PLAYBOOK_FIELD_APPS}</Label>
									<Input id="playbook-apps" value={apps} onChange={(e) => setApps(e.target.value)} className="h-8 w-[240px] text-xs" />
								</div>
								<div className="flex flex-col gap-1">
									<Label className="text-xs">{m.MANAGED_ACTION_FIELD_LAYER}</Label>
									<Select value={layer} onValueChange={(v) => setLayer(v as "edge" | "sdk")}>
										<SelectTrigger className="h-8 w-[120px] text-xs" aria-label={m.MANAGED_ACTION_FIELD_LAYER}>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{(["edge", "sdk"] as const).map((l) => (
												<SelectItem key={l} value={l} className="text-xs">
													{m.MANAGED_ACTION_LAYER_LABEL[l]}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							</>
						) : null}
					</div>
					<div>
						<Button size="sm" className="h-8" onClick={() => void create()} disabled={!canCreate}>
							{m.MANAGED_PLAYBOOK_CREATE}
						</Button>
					</div>
				</div>
			) : null}
			{view.playbooks.length ? (
				<ul className="flex flex-col gap-2">
					{view.playbooks.map((p) => (
						<li key={p.id} className="flex flex-wrap items-center gap-2 rounded-md border border-stone-200 p-3 text-xs dark:border-stone-800" data-testid="managed-playbook">
							<span className="font-medium text-stone-900 dark:text-stone-100">{p.name}</span>
							<Badge variant="outline" className="h-5 px-2 text-[11px]">
								{m.MANAGED_PLAYBOOK_STATUS_LABEL[p.status]}
							</Badge>
							<span className="text-stone-500 dark:text-stone-400">{envName(p.databaseConfigId)}</span>
							<span className="text-stone-500 dark:text-stone-400">{scopeLine(p)}</span>
							{p.lastTriggeredAt ? <span className="text-stone-500 dark:text-stone-400">{m.MANAGED_PLAYBOOK_LAST_RUN(formatDateTime(p.lastTriggeredAt, { dateStyle: "medium", timeStyle: "short" }))}</span> : null}
							{view.canManage && p.status === "active" ? (
								<Button size="sm" variant="outline" className="ml-auto h-7 text-xs" disabled={busy} onClick={() => void revoke(p)}>
									{m.MANAGED_PLAYBOOK_REVOKE}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_PLAYBOOKS_NONE}</p>
			)}
		</section>
	);
}
