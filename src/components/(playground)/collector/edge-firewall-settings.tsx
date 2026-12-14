"use client";

/**
 * SHIELD: Edge firewall on WAF & RASP → Edge instances. What each Edge
 * instance reports about its TCP and UDP listeners (state, rules in force,
 * counts and issues in plain sentences), and the listeners the console
 * defines for the environment. The route authorizes and validates; Edge
 * enforces. A console listener opens only on instances whose edge.yaml
 * allows console listeners, and the instance's heartbeat says when it did
 * not.
 *
 * SHIELD: Edge firewall rules — set in Security → Rules → Protection settings
 * → Edge firewall now (PUT /api/security/rules/edge-listeners). On the Edge
 * screen this card is read only (`readOnly`), with a banner leading there.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Shield, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { isSerial } from "@/lib/platform/edge/sign-in-ca";
import MovedBanner from "@/components/(playground)/security/rules/moved-banner";
import { EDGE_LISTENERS_API } from "@/lib/security/rules/moved";
import { settingsHref } from "@/lib/security/rules/view";
import { FIREWALL_FAILURE, FIREWALL_PROTOCOLS, newListener, parseFirewallSettings, type FirewallListener, type FirewallSettings, type ReportedFirewall } from "@/lib/platform/edge/firewall";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";

type FirewallView = {
	settings: FirewallSettings;
	instances: { id: string; name: string; status: string; version: string; firewall: ReportedFirewall | null }[];
};

/** A listener as edited: numbers and lists as text until saved. */
type Draft = Omit<FirewallListener, "port" | "allowFrom" | "idleMinutes" | "maxHours"> & { port: string; allowFrom: string; idleMinutes: string; maxHours: string };

const toDraft = (l: FirewallListener): Draft => ({ ...l, port: String(l.port), allowFrom: l.allowFrom.join("\n"), idleMinutes: l.idleMinutes ? String(l.idleMinutes) : "", maxHours: l.maxHours ? String(l.maxHours) : "" });

const fromDraft = (d: Draft): FirewallListener => ({
	...d,
	name: d.name.trim(),
	bind: d.bind.trim(),
	upstream: d.upstream.trim(),
	port: Number(d.port),
	allowFrom: d.allowFrom
		.split(/[\s,]+/)
		.map((s) => s.trim())
		.filter(Boolean),
	idleMinutes: d.idleMinutes.trim() ? Number(d.idleMinutes) : null,
	maxHours: d.maxHours.trim() ? Number(d.maxHours) : null,
});

function Reported({ view }: { view: FirewallView }) {
	const m = getMessage();
	const withFirewall = view.instances.filter((i) => i.firewall);
	if (!view.instances.length) return <p className={MUTED}>{m.EFW_NO_INSTANCES}</p>;
	if (!withFirewall.length) return <p className={MUTED}>{m.EFW_NONE_REPORTED}</p>;
	return (
		<div className="space-y-3">
			{withFirewall.map((i) => {
				const fw = i.firewall as ReportedFirewall;
				return (
					<div key={i.id} className="space-y-1.5 rounded-md border border-stone-200 p-3 dark:border-stone-800">
						<p className="text-sm font-medium">
							{i.name} {i.status !== "active" ? <span className={MUTED}>{m.EFW_STALE}</span> : null}
						</p>
						{fw.issues.map((issue) => (
							<p key={issue} role="alert" className="text-sm text-amber-700 dark:text-amber-400">
								{issue}
							</p>
						))}
						{!fw.listeners.length ? <p className={MUTED}>{m.EFW_NO_LISTENERS}</p> : null}
						<ul className="space-y-1">
							{fw.listeners.map((l) => (
								<li key={l.name} className="flex flex-wrap items-center gap-2 text-sm">
									<span className="font-mono text-xs">
										{l.name} · {l.protocol.toUpperCase()} {l.port}
									</span>
									<Badge variant="outline" className={l.state === "listening" ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
										{m.EFW_STATE[l.state]}
									</Badge>
									<span className={MUTED}>{m.EFW_LISTENER_SUMMARY(l)}</span>
									{/* SHIELD: sign-in by address is never per-person authentication; say so. */}
									{l.binding === "shared_ip" ? (
										<Badge variant="outline" className="text-amber-700 dark:text-amber-400" title={m.EFW_BINDING_SHARED_HINT}>
											{m.EFW_BINDING_SHARED}
										</Badge>
									) : l.binding === "certificate" ? (
										<Badge variant="outline">{m.EFW_BINDING_CERT}</Badge>
									) : null}
								</li>
							))}
						</ul>
					</div>
				);
			})}
		</div>
	);
}

type SignInCaView = { rotatedAt: string | null; revoked: { serial: string; at: string }[] };

/** SHIELD: L4 sign-in — rotate the sign-in CA or revoke one certificate. The route authorizes; Edge enforces. */
function SignInCertificates({ readOnly = false }: { readOnly?: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<SignInCaView | null>(null);
	const [serial, setSerial] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	const { fireRequest: load, error } = useFetchWrapper<SignInCaView>();
	const { fireRequest: send, isLoading: sending } = useFetchWrapper<SignInCaView>();
	const refresh = useCallback(() => {
		load({ requestType: "GET", url: "/api/edge/firewall/sign-in-ca", successCb: (res?: SignInCaView) => res && setView(res) });
	}, [load]);
	useEffect(() => {
		refresh();
	}, [refresh]);
	const post = (body: Record<string, unknown>, done: string) =>
		send({
			requestType: "POST",
			url: "/api/edge/firewall/sign-in-ca",
			body: JSON.stringify(body),
			successCb: (res?: SignInCaView) => {
				if (res) setView(res);
				setProblem(null);
				toast.success(done);
			},
			failureCb: (err?: string) => setProblem(err || m.OPERATION_FAILED),
		});
	const onRevoke = () => {
		const s = serial.trim().replace(/:/g, "");
		if (!isSerial(s)) {
			setProblem(m.EFW_SIGN_IN_CA_BAD_SERIAL);
			return;
		}
		post({ op: "revoke", serial: s }, m.EFW_SIGN_IN_CA_REVOKE_DONE);
		setSerial("");
	};
	const onRotate = () => {
		if (typeof window !== "undefined" && !window.confirm(m.EFW_SIGN_IN_CA_ROTATE_CONFIRM)) return;
		post({ op: "rotate" }, m.EFW_SIGN_IN_CA_ROTATE_DONE);
	};
	return (
		<section className="space-y-2" aria-label={m.EFW_SIGN_IN_CA_TITLE}>
			<h4 className="text-sm font-medium">{m.EFW_SIGN_IN_CA_TITLE}</h4>
			<p className={MUTED}>{m.EFW_SIGN_IN_CA_HINT}</p>
			{error && !view ? <p className="text-sm text-red-600 dark:text-red-400">{m.EFW_LOAD_FAILED}</p> : null}
			{view ? (
				<p className={MUTED}>
					{m.EFW_SIGN_IN_CA_ROTATED(view.rotatedAt ? new Date(view.rotatedAt).toLocaleString() : null)} {view.revoked.length ? m.EFW_SIGN_IN_CA_REVOKED(view.revoked.length) : null}
				</p>
			) : null}
			{readOnly ? null : (
			<div className="flex flex-wrap items-end gap-2">
				<div className="space-y-1.5">
					<Label htmlFor="efw-serial">{m.EFW_SIGN_IN_CA_SERIAL}</Label>
					<Input id="efw-serial" value={serial} spellCheck={false} className="w-72 font-mono text-xs" onChange={(e) => setSerial(e.target.value)} disabled={sending} />
				</div>
				<Button size="sm" variant="outline" onClick={onRevoke} disabled={sending || !serial.trim()}>
					{m.EFW_SIGN_IN_CA_REVOKE}
				</Button>
				<Button size="sm" variant="outline" className="text-red-600 dark:text-red-400" onClick={onRotate} disabled={sending}>
					{sending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
					{m.EFW_SIGN_IN_CA_ROTATE}
				</Button>
			</div>
			)}
			{problem ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{problem}
				</p>
			) : null}
		</section>
	);
}

function ListenerForm({ draft, index, disabled, onChange, onRemove }: { draft: Draft; index: number; disabled: boolean; onChange: (d: Draft) => void; onRemove: () => void }) {
	const m = getMessage();
	const id = (f: string) => `efw-${index}-${f}`;
	const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...draft, [k]: v });
	return (
		<fieldset className="space-y-3 rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={m.EFW_LISTENER_LABEL(draft.name || String(index + 1))}>
			<div className="grid gap-3 sm:grid-cols-4">
				<div className="space-y-1.5">
					<Label htmlFor={id("name")}>{m.EFW_NAME}</Label>
					<Input id={id("name")} value={draft.name} placeholder="ssh" spellCheck={false} className="font-mono text-xs" onChange={(e) => set("name", e.target.value)} disabled={disabled} />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={id("protocol")}>{m.EFW_PROTOCOL}</Label>
					<select id={id("protocol")} className={SELECT} value={draft.protocol} onChange={(e) => set("protocol", e.target.value as Draft["protocol"])} disabled={disabled}>
						{FIREWALL_PROTOCOLS.map((p) => (
							<option key={p} value={p}>
								{p.toUpperCase()}
							</option>
						))}
					</select>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={id("port")}>{m.EFW_PORT}</Label>
					<Input id={id("port")} type="number" min={1} max={65535} value={draft.port} onChange={(e) => set("port", e.target.value)} disabled={disabled} />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={id("upstream")}>{m.EFW_UPSTREAM}</Label>
					<Input id={id("upstream")} value={draft.upstream} placeholder="10.0.1.20:22" spellCheck={false} className="font-mono text-xs" onChange={(e) => set("upstream", e.target.value)} disabled={disabled} />
				</div>
			</div>
			<div className="grid gap-3 sm:grid-cols-4">
				<div className="space-y-1.5 sm:col-span-2">
					<Label htmlFor={id("allow")}>{m.EFW_ALLOW_FROM}</Label>
					<textarea
						id={id("allow")}
						rows={2}
						className="w-full rounded-md border border-stone-200 bg-transparent px-3 py-2 font-mono text-xs dark:border-stone-800"
						value={draft.allowFrom}
						placeholder="203.0.113.0/24"
						spellCheck={false}
						onChange={(e) => set("allowFrom", e.target.value)}
						disabled={disabled}
					/>
					<p className={MUTED}>{m.EFW_ALLOW_FROM_HINT}</p>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={id("failure")}>{m.EFW_FAILURE}</Label>
					<select id={id("failure")} className={SELECT} value={draft.failure} onChange={(e) => set("failure", e.target.value as Draft["failure"])} disabled={disabled}>
						{FIREWALL_FAILURE.map((f) => (
							<option key={f} value={f}>
								{m.EFW_FAILURE_OPTIONS[f]}
							</option>
						))}
					</select>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor={id("idle")}>{m.EFW_IDLE}</Label>
					<Input id={id("idle")} type="number" min={1} value={draft.idleMinutes} placeholder={m.EFW_DEFAULT} onChange={(e) => set("idleMinutes", e.target.value)} disabled={disabled} />
				</div>
			</div>
			<div className="flex justify-end">
				<Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled} aria-label={m.EFW_REMOVE_LABEL(draft.name || String(index + 1))}>
					<Trash2 className="mr-1.5 size-3.5" />
					{m.EFW_REMOVE}
				</Button>
			</div>
		</fieldset>
	);
}

export default function EdgeFirewallSettings({ reloadKey, readOnly = false }: { reloadKey: string; readOnly?: boolean }) {
	const m = getMessage();
	const [drafts, setDrafts] = useState<Draft[]>([]);
	const [problem, setProblem] = useState<string | null>(null);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<FirewallView>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ settings: FirewallSettings }>();
	// SHIELD: Edge firewall rules — the old route reads only; changes go to the Rules page's route.
	const load = useCallback(() => fireRequest({ requestType: "GET", url: readOnly ? "/api/edge/firewall" : EDGE_LISTENERS_API }), [fireRequest, readOnly]);

	useEffect(() => {
		load();
	}, [load, reloadKey]);

	useEffect(() => {
		if (data) setDrafts(data.settings.listeners.map(toDraft));
	}, [data]);

	const onSave = () => {
		const settings = { listeners: drafts.map(fromDraft) };
		const parsed = parseFirewallSettings(settings);
		if (!parsed.ok) {
			setProblem(m.EFW_INVALID(parsed.problem, parsed.index));
			return;
		}
		setProblem(null);
		save({
			requestType: "PUT",
			url: EDGE_LISTENERS_API,
			body: JSON.stringify(parsed.settings),
			successCb: (res?: { settings: FirewallSettings }) => {
				if (res) setDrafts(res.settings.listeners.map(toDraft));
				toast.success(m.EFW_SAVED);
				load();
			},
			failureCb: (err?: string) => setProblem(err || m.OPERATION_FAILED),
		});
	};

	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Shield className="size-4" />
					{m.EFW_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.EFW_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-4">
				{readOnly ? <MovedBanner text={m.SR_MOVED_BANNER_LISTENERS} href={settingsHref("edge_firewall")} linkText={m.SR_MOVED_OPEN_SETTINGS} /> : null}
				{isLoading && !data ? (
					<div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />
				) : error && !data ? (
					<div className="flex items-center justify-between gap-4">
						<p className="text-sm text-red-600 dark:text-red-400">{m.EFW_LOAD_FAILED}</p>
						<Button size="sm" variant="outline" onClick={load}>
							{m.EDGE_RETRY}
						</Button>
					</div>
				) : data ? (
					<>
						<section className="space-y-2" aria-label={m.EFW_REPORTED_TITLE}>
							<h4 className="text-sm font-medium">{m.EFW_REPORTED_TITLE}</h4>
							<Reported view={data} />
						</section>
						<section className="space-y-2" aria-label={m.EFW_CONSOLE_TITLE}>
							<h4 className="text-sm font-medium">{m.EFW_CONSOLE_TITLE}</h4>
							<p className={MUTED}>{m.EFW_CONSOLE_HINT}</p>
							{!drafts.length ? <p className={MUTED}>{m.EFW_CONSOLE_EMPTY}</p> : null}
							{drafts.map((d, i) => (
								<ListenerForm
									key={i}
									draft={d}
									index={i}
									disabled={saving || readOnly}
									onChange={(next) => setDrafts(drafts.map((x, j) => (j === i ? next : x)))}
									onRemove={() => setDrafts(drafts.filter((_, j) => j !== i))}
								/>
							))}
							{problem ? (
								<p role="alert" className="text-sm text-red-600 dark:text-red-400">
									{problem}
								</p>
							) : null}
							{readOnly ? null : (
							<div className="flex justify-between">
								<Button size="sm" variant="outline" onClick={() => setDrafts([...drafts, toDraft(newListener())])} disabled={saving}>
									<Plus className="mr-1.5 size-3.5" />
									{m.EFW_ADD}
								</Button>
								<Button size="sm" onClick={onSave} disabled={saving}>
									{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
									{m.EFW_SAVE}
								</Button>
							</div>
							)}
						</section>
						<SignInCertificates readOnly={readOnly} />
					</>
				) : null}
			</CardContent>
		</Card>
	);
}
