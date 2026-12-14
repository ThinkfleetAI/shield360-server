"use client";

// SHIELD: Defend — the app-protection API's own section of the Rules page
// (Layer settings): whether any app runs it (and how to add it, one line),
// what a trap hit does on every instance (block is the default and the
// recommendation), the kill switch, and the last day's events, most important
// first, each said as a sentence. Reads and saves /api/defend/settings.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { TRAP_ACTIONS, type DefendEventView, type DefendSettingsView, type TrapAction } from "@/lib/security/defend/settings";
import { api } from "./rule-text";
import { useUnsavedForm } from "./unsaved-changes";
import Link from "next/link";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { actorInvestigationHref, appRequestsAroundHref, wafClientHref } from "@/lib/security/drill/record-links";

const LINK = "text-xs font-medium text-brand-secondary hover:underline";
const CLIENT = /^[0-9a-fA-F:.]{2,45}(\/\d{1,3})?$/;

/** The client, its Edge events and the request behind one Defend event. */
function EventLinks({ e }: { e: DefendEventView }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const client = CLIENT.test(e.clientIp) ? e.clientIp : "";
	const requests = ((h) => (h ? inWorkspace(h) : null))(appRequestsAroundHref(e.app, e.occurredAt));
	if (!client && !requests) return null;
	return (
		<span className="flex flex-wrap gap-x-3 text-xs">
			{client ? (
				<Link className={LINK} href={actorInvestigationHref(client.includes("/") ? "network" : "ip", client)}>
					{m.DEFEND_OPEN_CLIENT}
				</Link>
			) : null}
			{client ? (
				<Link className={LINK} href={wafClientHref(client, "24h")}>
					{m.DEFEND_OPEN_CLIENT_EVENTS}
				</Link>
			) : null}
			{requests ? (
				<Link className={LINK} href={requests}>
					{m.DEFEND_OPEN_REQUESTS}
				</Link>
			) : null}
		</span>
	);
}

const SELECT = "h-9 rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand disabled:opacity-60";
const CARD = "flex flex-col gap-4 rounded-xl p-4 ring-1 ring-border-secondary";
const CODE = "overflow-x-auto rounded-lg bg-bg-secondary p-3 font-mono text-xs text-text-secondary";

type View = {
	settings: DefendSettingsView;
	apps: { app: string; sdk: string; lastPolicyAt: string }[];
	events: DefendEventView[];
	counts: Record<string, number>;
	canManage: boolean;
};

/** One reason code as words ("rule:block" → "a block rule"). */
export function reasonText(code: string): string {
	const m = getMessage();
	if (m.DEFEND_REASON_LABELS[code]) return m.DEFEND_REASON_LABELS[code];
	const [head, rest] = [code.slice(0, code.indexOf(":")), code.slice(code.indexOf(":") + 1)];
	if (head === "client") return m.DEFEND_REASON_CLIENT(rest);
	if (head === "agent") return m.DEFEND_REASON_AGENT(rest);
	if (head === "trap") return m.DEFEND_REASON_TRAP(rest);
	return code;
}

/** The event as a sentence: what happened, to whom, where. */
export function eventSentence(e: DefendEventView): string {
	const m = getMessage();
	const who = e.clientIp || m.DEFEND_UNKNOWN_CLIENT;
	const where = e.path ? `${e.method} ${e.path}`.trim() : m.DEFEND_UNKNOWN_PATH;
	if (e.kind === "trap_hit") return m.DEFEND_EVENT_TRAP(who, where, e.app);
	if (e.kind === "failed_login") return m.DEFEND_EVENT_FAILED_LOGIN(who, where, e.app);
	const verb = m.DEFEND_DECISION_VERBS[e.decision] ?? e.decision;
	return e.monitored ? m.DEFEND_EVENT_WOULD(verb, who, where, e.app) : m.DEFEND_EVENT_DECIDED(verb, who, where, e.app);
}

const severityColor = (e: DefendEventView) => (e.kind === "trap_hit" || (e.decision === "deny" && !e.monitored) ? "error" : e.decision === "challenge" && !e.monitored ? "warning" : "gray");

export default function DefendPanel({ canEdit }: { canEdit: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [trapAction, setTrapAction] = useState<TrapAction>("block");
	const [ttl, setTtl] = useState(60);
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		const m = getMessage();
		setError(null);
		const r = await api<View>("GET", "/api/defend/settings");
		if (!r.ok || !r.data?.settings || !Array.isArray(r.data.apps)) {
			setError(r.ok ? m.DEFEND_LOAD_FAILED : r.err);
			return;
		}
		setView(r.data);
		setTrapAction(r.data.settings.trapAction);
		setTtl(r.data.settings.trapTtlMinutes);
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const save = async (change: Partial<Omit<DefendSettingsView, "updatedAt">>) => {
		setSaving(true);
		const r = await api<{ settings: DefendSettingsView }>("PUT", "/api/defend/settings", change);
		setSaving(false);
		if (!r.ok) {
			toast.error(r.err);
			return;
		}
		toast.success(m.DEFEND_SAVED);
		await load();
	};

	// SHIELD: Protection settings sub-tabs — the trap form (action and duration) with the section's save bar, the same PUT
	// as its Save button; the kill switch and agent containment still save on the click, as before.
	const trapsDirty = !!view && canEdit && view.canManage && (trapAction !== view.settings.trapAction || ttl !== view.settings.trapTtlMinutes);
	const inBar = useUnsavedForm("defend", {
		label: m.SR_UNSAVED_FORM_LABELS.defend,
		dirty: trapsDirty,
		saving,
		save: () => save({ trapAction, trapTtlMinutes: ttl }),
		discard: () => {
			if (!view) return;
			setTrapAction(view.settings.trapAction);
			setTtl(view.settings.trapTtlMinutes);
		},
	});

	if (error) {
		return (
			<section className={CARD} aria-label={m.DEFEND_TITLE}>
				<h3 className="text-sm font-semibold text-text-primary">{m.DEFEND_TITLE}</h3>
				<p role="alert" className="text-sm text-error-primary">
					{error}
				</p>
				<div>
					<Button size="sm" color="secondary" onPress={() => void load()}>
						{m.SR_RETRY}
					</Button>
				</div>
			</section>
		);
	}
	if (!view) {
		return (
			<section className={CARD} aria-label={m.DEFEND_TITLE}>
				<p className="text-sm text-tertiary">{m.DEFEND_LOADING}</p>
			</section>
		);
	}

	const editable = canEdit && view.canManage;
	const installed = view.apps.length > 0;
	const s = view.settings;
	const dirty = trapAction !== s.trapAction || ttl !== s.trapTtlMinutes;
	const status = s.killSwitch ? { color: "error" as const, text: m.DEFEND_STATUS_OFF } : !installed ? { color: "warning" as const, text: m.DEFEND_STATUS_NOT_INSTALLED } : { color: "success" as const, text: m.DEFEND_STATUS_ACTIVE(view.apps.length) };
	// SHIELD: honeypot controls — a trap hit always blocks (the owner's rule); the duration is the setting.
	const trapStatus = m.DEFEND_TRAP_STATUS_BLOCK(s.trapTtlMinutes);

	return (
		<section className={CARD} aria-label={m.DEFEND_TITLE}>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex flex-col gap-1">
					<h3 className="text-sm font-semibold text-text-primary">{m.DEFEND_TITLE}</h3>
					<p className="text-xs text-tertiary">{m.DEFEND_DESCRIPTION}</p>
				</div>
				<Badge size="sm" color={status.color}>
					{status.text}
				</Badge>
			</div>

			{s.killSwitch ? (
				<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-bg-error-secondary p-3">
					<p className="text-sm text-error-primary">{m.DEFEND_KILL_SWITCH_ON}</p>
					{editable ? (
						<Button size="sm" color="primary" isDisabled={saving} onPress={() => void save({ killSwitch: false })}>
							{m.DEFEND_TURN_ON}
						</Button>
					) : null}
				</div>
			) : null}

			{!installed ? (
				<div className="flex flex-col gap-2">
					<p className="text-sm text-text-secondary">{m.DEFEND_NOT_INSTALLED}</p>
					<pre className={CODE}>{m.DEFEND_SNIPPET_NODE}</pre>
					<p className="text-xs text-tertiary">{m.DEFEND_SNIPPET_HINT}</p>
					<a className="text-sm font-medium text-brand-secondary underline" href={m.DEFEND_DOCS_URL} target="_blank" rel="noreferrer">
						{m.DEFEND_DOCS_LINK}
					</a>
				</div>
			) : (
				<p className="text-sm text-text-secondary">{m.DEFEND_RUNNING_IN(view.apps.map((a) => a.app).join(", "))}</p>
			)}

			<div className="flex flex-col gap-2">
				<h4 className="text-sm font-medium text-text-secondary">{m.DEFEND_TRAPS_TITLE}</h4>
				<p className="text-xs text-tertiary">{trapStatus}</p>
				<div className="flex flex-wrap items-end gap-3">
					<label className="flex flex-col gap-1 text-xs text-tertiary">
						{m.DEFEND_TRAP_ACTION}
						<select className={SELECT} value={trapAction} disabled={!editable || saving} onChange={(e) => setTrapAction(e.target.value as TrapAction)}>
							{TRAP_ACTIONS.map((a) => (
								<option key={a} value={a}>
									{m.DEFEND_TRAP_ACTION_LABELS[a]}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs text-tertiary">
						{m.DEFEND_TRAP_TTL}
						<input
							type="number"
							min={1}
							max={1440}
							className={`${SELECT} w-28`}
							value={ttl}
							disabled={!editable || saving}
							onChange={(e) => setTtl(Math.max(1, Math.min(1440, Math.floor(Number(e.target.value) || 1))))}
						/>
					</label>
					{editable ? (
						inBar ? null : (
							<Button size="sm" color="primary" isDisabled={!dirty || saving} onPress={() => void save({ trapAction, trapTtlMinutes: ttl })}>
								{m.DEFEND_SAVE}
							</Button>
						)
					) : (
						<span className="text-xs text-tertiary">{m.DEFEND_READ_ONLY}</span>
					)}
				</div>
			</div>

			{/* SHIELD: Defend traps — what happens to an agent that touches a fake MCP tool or credential. */}
			<div className="flex flex-col gap-2">
				<h4 className="text-sm font-medium text-text-secondary">{m.DEFEND_CONTAIN_TITLE}</h4>
				<p className="text-xs text-tertiary">{s.containAgents ? m.DEFEND_CONTAIN_ON : m.DEFEND_CONTAIN_OFF}</p>
				<label className="flex items-center gap-2 text-sm text-text-secondary">
					<input type="checkbox" checked={s.containAgents === true} disabled={!editable || saving} onChange={(e) => void save({ containAgents: e.target.checked })} />
					{m.DEFEND_CONTAIN_LABEL}
				</label>
				<p className="text-xs text-tertiary">{m.DEFEND_HONEYPOTS_NOTE}</p>
			</div>

			<div className="flex flex-col gap-2">
				<h4 className="text-sm font-medium text-text-secondary">{m.DEFEND_EVENTS_TITLE}</h4>
				<p className="text-xs text-tertiary">{m.DEFEND_COUNTS(view.counts.trap_hit ?? 0, view.counts.deny ?? 0, view.counts.challenge ?? 0, view.counts.monitored ?? 0)}</p>
				{view.events.length ? (
					<ul className="flex flex-col divide-y divide-border-secondary">
						{view.events.map((e) => (
							<li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
								<div className="flex flex-col gap-0.5">
									<span className="text-sm text-text-primary">
										{eventSentence(e)}
										{e.count > 1 ? <span className="text-tertiary">{m.DEFEND_TIMES(e.count)}</span> : null}
									</span>
									{e.reasons.length ? <span className="text-xs text-tertiary">{m.DEFEND_BECAUSE(e.reasons.map(reasonText).join(", "))}</span> : null}
									<EventLinks e={e} />
								</div>
								<div className="flex items-center gap-2">
									<Badge size="sm" color={severityColor(e)}>
										{e.kind === "trap_hit" ? m.DEFEND_KIND_LABELS.trap_hit : e.kind === "failed_login" ? m.DEFEND_KIND_LABELS.failed_login : e.monitored ? m.DEFEND_MONITORED : (m.DEFEND_DECISION_VERBS[e.decision] ?? e.decision)}
									</Badge>
									<time className="text-xs text-tertiary" dateTime={e.occurredAt}>
										{new Date(e.occurredAt).toLocaleString()}
									</time>
								</div>
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-tertiary">{installed ? m.DEFEND_NO_EVENTS : m.DEFEND_NO_EVENTS_NOT_INSTALLED}</p>
				)}
			</div>
		</section>
	);
}
