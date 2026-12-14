"use client";

/**
 * Alerts → Channels: where alerts go — email, Slack, Microsoft Teams, a
 * signed webhook, or PagerDuty. Channels belong to the organisation. What is
 * stored for each (a webhook URL, an integration key, a signing secret) is
 * encrypted and never shown again; a masked hint tells channels apart.
 */

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Pencil, Plus, Send, Slack, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import getMessage from "@/constants/messages";
import { CHANNEL_TYPES, type AlertsMeta, type ChannelType, type ChannelView, type ConnectionView } from "@/lib/alerts/shared";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, useAlertsData, useAlertsMeta } from "./parts";

type DeliveryMethod = "app" | "webhook";

type Form = {
	name: string;
	type: ChannelType;
	recipients: string;
	url: string;
	routingKey: string;
	signing: string;
	/** Slack and Teams: post as the connected app (or bot), or through a webhook URL. */
	method: DeliveryMethod;
	connectionId: string;
	channelId: string;
	channelName: string;
};

const emptyForm = (type: ChannelType = "slack", method: DeliveryMethod = "webhook"): Form => ({
	name: "",
	type,
	recipients: "",
	url: "",
	routingKey: "",
	signing: "",
	method,
	connectionId: "",
	channelId: "",
	channelName: "",
});

type SlackChannelOption = { id: string; name: string; isPrivate: boolean; isMember: boolean };

/** Starts "Add to Slack": a full page navigation, so the browser follows Slack's redirects. */
const SLACK_INSTALL_URL = "/api/alerting/slack/install";
const TEAMS_PACKAGE_URL = "/api/alerting/teams/package";

type AppProvider = "slack" | "teams";
const isAppType = (type: ChannelType): type is AppProvider => type === "slack" || type === "teams";
/** Whether this server can post to a type as an app, rather than only through a webhook. */
const appAvailable = (meta: AlertsMeta, type: ChannelType) => (type === "slack" ? meta.slackApp : type === "teams" ? meta.teamsBot : false);

function randomHex(bytes = 32): string {
	const buffer = new Uint8Array(bytes);
	crypto.getRandomValues(buffer);
	return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only what the person typed is sent; a blank stored field keeps what is saved. */
function bodyOf(form: Form, editing: boolean): Record<string, unknown> {
	const body: Record<string, unknown> = { name: form.name };
	if (!editing) body.type = form.type;
	if (form.type === "email") body.recipients = form.recipients;
	if (isAppType(form.type) && form.method === "app") {
		// Sent whenever the app is chosen, so switching from a webhook takes effect.
		if (form.connectionId && form.channelId) Object.assign(body, { connectionId: form.connectionId, channelId: form.channelId, channelName: form.channelName });
		return body;
	}
	if ((form.type === "slack" || form.type === "teams") && form.url) body.url = form.url;
	if (form.type === "pagerduty" && form.routingKey) body.routingKey = form.routingKey;
	if (form.type === "webhook" && (form.url || form.signing)) {
		body.url = form.url;
		body.signingSecret = form.signing;
	}
	return body;
}

/** Through the connected app: pick a Slack workspace or Teams team, then one of its channels. */
function AppFields({ provider, form, set, connections: all }: { provider: AppProvider; form: Form; set: (patch: Partial<Form>) => void; connections: ConnectionView[] }) {
	const m = getMessage();
	const connections = all.filter((c) => c.provider === provider);
	const hash = provider === "slack" ? "#" : "";
	const [options, setOptions] = useState<{ state: "idle" | "loading" | "ready" | "error"; list: SlackChannelOption[]; error?: string }>({ state: "idle", list: [] });

	useEffect(() => {
		if (!form.connectionId) return;
		let live = true;
		setOptions({ state: "loading", list: [] });
		alertsApi<SlackChannelOption[]>(`/api/alerting/connections/${form.connectionId}/channels`)
			.then((list) => live && setOptions({ state: "ready", list }))
			.catch((err: unknown) => live && setOptions({ state: "error", list: [], error: err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED }));
		return () => {
			live = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [form.connectionId]);

	if (!connections.length) {
		return (
			<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-stone-300 p-3 text-xs text-stone-600 dark:border-stone-700 dark:text-stone-300">
				<span>{provider === "slack" ? m.ALERT_SLACK_NO_WORKSPACE : m.ALERT_TEAMS_NO_TEAM}</span>
				{provider === "slack" ? (
				<a
					href={SLACK_INSTALL_URL}
					className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2.5 py-1.5 font-medium text-stone-800 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100 dark:hover:bg-stone-800"
				>
					<Slack className="h-3.5 w-3.5" aria-hidden />
					{m.ALERT_SLACK_ADD}
				</a>
				) : null}
			</div>
		);
	}

	// A channel saved earlier stays selectable while the list loads, or if it is no longer listed.
	const known = options.list.some((c) => c.id === form.channelId);
	return (
		<>
			<Field label={provider === "slack" ? m.ALERT_SLACK_WORKSPACE : m.ALERT_TEAMS_TEAM}>
				<select className={SELECT_CLASSES} value={form.connectionId} onChange={(e) => set({ connectionId: e.target.value, channelId: "", channelName: "" })}>
					{connections.map((c) => (
						<option key={c.id} value={c.id}>
							{c.name}
						</option>
					))}
				</select>
			</Field>
			<Field label={m.ALERT_SLACK_CHANNEL} help={options.state === "error" || provider !== "slack" ? undefined : m.ALERT_SLACK_WORKSPACES_HELP}>
				<select
					className={SELECT_CLASSES}
					value={form.channelId}
					disabled={options.state === "loading"}
					onChange={(e) => {
						const picked = options.list.find((c) => c.id === e.target.value);
						set({ channelId: e.target.value, channelName: picked?.name || "" });
					}}
				>
					<option value="">{options.state === "loading" ? m.ALERT_SLACK_CHANNELS_LOADING : m.ALERT_SLACK_CHANNEL_PICK}</option>
					{form.channelId && !known ? <option value={form.channelId}>{hash}{form.channelName || form.channelId}</option> : null}
					{options.list.map((c) => (
						<option key={c.id} value={c.id} disabled={c.isPrivate && !c.isMember}>
							{hash}
							{c.name}
							{c.isPrivate && !c.isMember ? ` (${m.ALERT_SLACK_PRIVATE_NOT_MEMBER})` : ""}
						</option>
					))}
				</select>
			</Field>
			{options.state === "error" ? <p className="text-xs text-red-600 dark:text-red-400">{options.error}</p> : null}
		</>
	);
}

function ChannelDialog({
	channel,
	meta,
	connections,
	onClose,
	onSaved,
}: {
	channel: ChannelView | null;
	meta: AlertsMeta;
	connections: ConnectionView[];
	onClose: () => void;
	onSaved: (c: ChannelView) => void;
}) {
	const m = getMessage();
	const editing = !!channel;
	// With a Slack app on this server, new Slack channels default to it.
	const methodFor = (type: ChannelType): DeliveryMethod => (appAvailable(meta, type) ? "app" : "webhook");
	const firstConnection = (type: ChannelType) => connections.find((c) => c.provider === type)?.id || "";
	const [form, setForm] = useState<Form>(() => {
		if (!channel) return { ...emptyForm("slack", methodFor("slack")), connectionId: firstConnection("slack") };
		return {
			...emptyForm(channel.type, channel.app ? "app" : "webhook"),
			name: channel.name,
			recipients: (channel.recipients || []).join(", "),
			connectionId: channel.app?.connectionId || firstConnection(channel.type),
			channelId: channel.app?.channelId || "",
			channelName: channel.app?.channelName || "",
		};
	});
	const [saving, setSaving] = useState(false);
	const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
	const keepHint = channel?.hasSecret ? (channel.secretHint ? m.ALERTS_STORED_KEEP(channel.secretHint) : m.ALERTS_STORED_KEEP_PLAIN) : m.ALERTS_STORED_NOTE;

	const save = async () => {
		setSaving(true);
		try {
			const saved = await alertsApi<ChannelView>(editing ? `/api/alerting/channels/${channel!.id}` : "/api/alerting/channels", {
				method: editing ? "PATCH" : "POST",
				body: JSON.stringify(bodyOf(form, editing)),
			});
			toast.success(m.ALERTS_CHANNEL_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_CHANNEL_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{editing ? m.ALERTS_CHANNEL_EDIT_TITLE : m.ALERTS_CHANNEL_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.ALERTS_CHANNEL_TYPE_HELP[form.type]}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.ALERTS_FIELD_TYPE}>
						<select className={SELECT_CLASSES} value={form.type} disabled={editing} onChange={(e) => {
									const type = e.target.value as ChannelType;
									setForm({ ...emptyForm(type, methodFor(type)), name: form.name, connectionId: firstConnection(type) });
								}}>
							{CHANNEL_TYPES.map((t) => (
								<option key={t} value={t}>
									{m.ALERTS_CHANNEL_TYPE_LABELS[t]}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.ALERTS_FIELD_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
					</Field>
					{form.type === "email" ? (
						<>
							{!meta.email.available ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.ALERTS_EMAIL_UNAVAILABLE}</p> : null}
							<Field label={m.ALERTS_FIELD_RECIPIENTS} help={m.ALERTS_FIELD_RECIPIENTS_HELP}>
								<Input value={form.recipients} onChange={(e) => set({ recipients: e.target.value })} placeholder={m.ALERTS_FIELD_RECIPIENTS_PLACEHOLDER} />
							</Field>
						</>
					) : null}
					{isAppType(form.type) && (appAvailable(meta, form.type) || form.method === "app") ? (
							<div className="inline-flex rounded-md border border-stone-200 p-0.5 dark:border-stone-800" role="radiogroup">
								{(["app", "webhook"] as DeliveryMethod[]).map((method) => (
									<button
										key={method}
										type="button"
										role="radio"
										aria-checked={form.method === method}
										onClick={() => set({ method: method })}
										className={`rounded px-2.5 py-1 text-xs font-medium ${
											form.method === method
												? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
												: "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
										}`}
									>
										{method === "webhook" ? m.ALERT_SLACK_METHOD_WEBHOOK : form.type === "teams" ? m.ALERT_TEAMS_METHOD_APP : m.ALERT_SLACK_METHOD_APP}
									</button>
								))}
							</div>
						) : null}
						{isAppType(form.type) && form.method === "app" ? <AppFields provider={form.type} form={form} set={set} connections={connections} /> : null}
						{(isAppType(form.type) && form.method === "webhook") || form.type === "webhook" ? (
						<Field label={m.ALERTS_FIELD_URL} help={editing ? keepHint : m.ALERTS_STORED_NOTE}>
							<Input type="url" autoComplete="off" value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://" />
						</Field>
					) : null}
					{form.type === "webhook" ? (
						<Field label={m.ALERTS_FIELD_SIGNING} help={m.ALERTS_FIELD_SIGNING_HELP}>
							<div className="flex gap-2">
								<Input autoComplete="off" spellCheck={false} className="font-mono text-xs" value={form.signing} onChange={(e) => set({ signing: e.target.value })} />
								<Button type="button" variant="outline" onClick={() => set({ signing: randomHex() })}>
									{m.ALERTS_GENERATE}
								</Button>
							</div>
						</Field>
					) : null}
					{form.type === "pagerduty" ? (
						<Field label={m.ALERTS_FIELD_ROUTING_KEY} help={editing ? keepHint : m.ALERTS_STORED_NOTE}>
							<Input type="password" autoComplete="off" value={form.routingKey} onChange={(e) => set({ routingKey: e.target.value })} />
						</Field>
					) : null}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim() || (isAppType(form.type) && form.method === "app" && !form.channelId)}>
						{saving ? m.ALERTS_SAVING : m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ChannelRow({
	channel,
	meta,
	connections,
	onEdit,
	onChanged,
	onDelete,
}: {
	channel: ChannelView;
	meta: AlertsMeta;
	connections: ConnectionView[];
	onEdit: () => void;
	onChanged: (c: ChannelView) => void;
	onDelete: () => void;
}) {
	const m = getMessage();
	const [testing, setTesting] = useState(false);
	const [toggling, setToggling] = useState(false);
	const canManage = meta.canManage;
	const emailOff = channel.type === "email" && !meta.email.available;

	const test = async () => {
		setTesting(true);
		try {
			const result = await alertsApi<ChannelView & { ok: boolean }>(`/api/alerting/channels/${channel.id}/test`, { method: "POST", body: "{}" });
			onChanged(result);
			if (result.ok) toast.success(m.ALERTS_TEST_SENT);
			else toast.error(m.ALERTS_TEST_FAILED(result.lastTestError || ""));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setTesting(false);
		}
	};

	const toggle = async (enabled: boolean) => {
		setToggling(true);
		try {
			onChanged(await alertsApi<ChannelView>(`/api/alerting/channels/${channel.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_CHANNEL_SAVE_FAILED);
		} finally {
			setToggling(false);
		}
	};

	const lastTest = channel.lastTestedAt
		? channel.lastTestOk
			? m.ALERTS_LAST_TEST_OK(formatDateTime(channel.lastTestedAt))
			: m.ALERTS_LAST_TEST_FAILED(formatDateTime(channel.lastTestedAt))
		: m.ALERTS_NEVER_TESTED;

	return (
		<li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
			<div className="min-w-0 space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{channel.name}</span>
					<span className="inline-flex rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 ring-1 ring-inset ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700">
						{m.ALERTS_CHANNEL_TYPE_LABELS[channel.type]}
					</span>
					{emailOff ? (
						<span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900">
							{m.ALERTS_EMAIL_UNAVAILABLE_BADGE}
						</span>
					) : null}
				</div>
				<p className="truncate text-xs text-stone-500 dark:text-stone-400">
					{[
							channel.type === "email"
								? (channel.recipients || []).join(", ")
								: channel.app
									? (channel.type === "teams" ? m.ALERT_TEAMS_POSTS_TO : m.ALERT_SLACK_POSTS_TO)(
											channel.app.channelName,
											connections.find((c) => c.id === channel.app!.connectionId)?.name || m.ALERTS_CHANNEL_TYPE_LABELS[channel.type]
										)
									: channel.secretHint,
							lastTest,
						]
							.filter(Boolean)
							.join(" · ")}
				</p>
				{channel.lastTestOk === false && channel.lastTestError ? <p className="text-xs text-red-600 dark:text-red-400">{channel.lastTestError}</p> : null}
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<Switch checked={channel.enabled} disabled={!canManage || toggling} onCheckedChange={toggle} aria-label={m.ALERTS_TOGGLE_LABEL(channel.name)} />
				<span className="w-6 text-xs text-stone-500 dark:text-stone-400">{channel.enabled ? m.ALERTS_ENABLED : m.ALERTS_DISABLED}</span>
				{canManage ? (
					<>
						<Button size="sm" variant="outline" onClick={test} disabled={testing || !channel.enabled}>
							<Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{testing ? m.ALERTS_TESTING : m.ALERTS_TEST}
						</Button>
						<Button size="sm" variant="ghost" onClick={onEdit} aria-label={`${m.ALERTS_EDIT} ${channel.name}`}>
							<Pencil className="h-3.5 w-3.5" aria-hidden />
						</Button>
						<Button size="sm" variant="ghost" onClick={onDelete} aria-label={`${m.ALERTS_DELETE} ${channel.name}`}>
							<Trash2 className="h-3.5 w-3.5" aria-hidden />
						</Button>
					</>
				) : null}
			</div>
		</li>
	);
}

export default function AlertChannels() {
	const m = getMessage();
	const meta = useAlertsMeta();
	const [channels, reload, update] = useAlertsData<ChannelView[]>("/api/alerting/channels");
	const [connectionsLoad, reloadConnections] = useAlertsData<ConnectionView[]>("/api/alerting/connections");
	const [dialog, setDialog] = useState<{ channel: ChannelView | null } | null>(null);
	const [deleting, setDeleting] = useState<ChannelView | null>(null);
	const [disconnecting, setDisconnecting] = useState<ConnectionView | null>(null);
	const [busy, setBusy] = useState(false);
	const router = useRouter();
	const params = useSearchParams();
	const connections = connectionsLoad.state === "ready" ? connectionsLoad.data : [];
	const slackConnections = connections.filter((c) => c.provider === "slack");
	const teamsConnections = connections.filter((c) => c.provider === "teams");
	const [linking, setLinking] = useState<{ code: string; expiresAt: string; known: string[] } | null>(null);

	/** A code to post in the team; the page then watches for the team to appear. */
	const startLink = async () => {
		setBusy(true);
		try {
			const issued = await alertsApi<{ code: string; expiresAt: string }>("/api/alerting/teams/code", { method: "POST", body: "{}" });
			setLinking({ ...issued, known: teamsConnections.map((c) => c.id) });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	useEffect(() => {
		if (!linking) return;
		const timer = setInterval(reloadConnections, 4000);
		return () => clearInterval(timer);
	}, [linking, reloadConnections]);
	useEffect(() => {
		if (!linking || connectionsLoad.state !== "ready") return;
		const linked = connectionsLoad.data.find((c) => c.provider === "teams" && !linking.known.includes(c.id));
		if (!linked) return;
		toast.success(m.ALERT_TEAMS_LINKED_TOAST(linked.name));
		setLinking(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [connectionsLoad, linking]);

	// Back from Slack: say how it went once, then drop it from the address.
	const slackConnected = params.get("slackConnected");
	const slackError = params.get("slackError");
	useEffect(() => {
		if (!slackConnected && !slackError) return;
		if (slackError) toast.error(slackError.slice(0, 300));
		router.replace("/alerts/channels", { scroll: false });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [slackConnected, slackError]);
	useEffect(() => {
		if (!slackConnected || connectionsLoad.state !== "ready") return;
		const workspace = connectionsLoad.data.find((c) => c.id === slackConnected);
		if (workspace) toast.success(m.ALERT_SLACK_CONNECTED(workspace.name));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [slackConnected, connectionsLoad.state]);

	const disconnect = async () => {
		if (!disconnecting) return;
		setBusy(true);
		try {
			await alertsApi(`/api/alerting/connections/${disconnecting.id}`, { method: "DELETE" });
			toast.success(disconnecting.provider === "teams" ? m.ALERT_TEAMS_UNLINKED : m.ALERT_SLACK_DISCONNECTED);
			setDisconnecting(null);
			reloadConnections();
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_CHANNEL_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const saved = (channel: ChannelView) => {
		update((list) => (list.some((c) => c.id === channel.id) ? list.map((c) => (c.id === channel.id ? channel : c)) : [...list, channel]));
		setDialog(null);
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(true);
		try {
			await alertsApi(`/api/alerting/channels/${deleting.id}`, { method: "DELETE" });
			update((list) => list.filter((c) => c.id !== deleting.id));
			toast.success(m.ALERTS_CHANNEL_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_CHANNEL_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (channels.state === "loading" || meta.state === "loading") return <Loading />;
	if (channels.state === "forbidden") return <Forbidden message={channels.message} />;
	if (meta.state === "forbidden") return <Forbidden message={meta.message} />;
	if (channels.state === "error") return <Failed message={channels.message} onRetry={reload} />;
	if (meta.state === "error") return <Failed message={meta.message} onRetry={reload} />;

	const canManage = meta.data.canManage;
	const addButton = canManage ? (
		<Button size="sm" onClick={() => setDialog({ channel: null })}>
			<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
			{m.ALERTS_CHANNELS_ADD}
		</Button>
	) : null;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="space-y-1">
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_CHANNELS_SHARED}</p>
					{canManage ? null : <ReadOnlyNote />}
				</div>
				{channels.data.length ? addButton : null}
			</div>
			{!meta.data.email.available ? (
				<p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
					{m.ALERTS_EMAIL_UNAVAILABLE}
				</p>
			) : null}
			{meta.data.slackApp && (slackConnections.length || canManage) ? (
				<section className="rounded-lg border border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="space-y-0.5">
							<h2 className="flex items-center gap-1.5 text-sm font-medium text-stone-900 dark:text-stone-100">
								<Slack className="h-4 w-4" aria-hidden />
								{m.ALERT_SLACK_WORKSPACES}
							</h2>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERT_SLACK_WORKSPACES_HELP}</p>
						</div>
						{canManage ? (
							<Button size="sm" variant="outline" asChild>
								<a href={SLACK_INSTALL_URL}>{m.ALERT_SLACK_ADD}</a>
							</Button>
						) : null}
					</div>
					{slackConnections.length ? (
						<ul className="mt-2 divide-y divide-stone-100 dark:divide-stone-800">
							{slackConnections.map((c) => (
								<li key={c.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
									<span className="text-stone-800 dark:text-stone-200">
										{c.name} <span className="text-xs text-stone-500 dark:text-stone-400">· {m.ALERT_SLACK_WORKSPACE_CHANNELS(c.channels)}</span>
									</span>
									{canManage ? (
										<Button size="sm" variant="ghost" onClick={() => setDisconnecting(c)}>
											{m.ALERT_SLACK_DISCONNECT}
										</Button>
									) : null}
								</li>
							))}
						</ul>
					) : null}
				</section>
			) : null}
			{meta.data.teamsBot && (teamsConnections.length || canManage) ? (
				<section className="rounded-lg border border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="space-y-0.5">
							<h2 className="flex items-center gap-1.5 text-sm font-medium text-stone-900 dark:text-stone-100">
								<Users className="h-4 w-4" aria-hidden />
								{m.ALERT_TEAMS_TEAMS}
							</h2>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERT_TEAMS_TEAMS_HELP}</p>
						</div>
						{canManage ? (
							<div className="flex gap-2">
								<Button size="sm" variant="outline" asChild>
									<a href={TEAMS_PACKAGE_URL} download>
										{m.ALERT_TEAMS_DOWNLOAD}
									</a>
								</Button>
								<Button size="sm" variant="outline" onClick={startLink} disabled={busy}>
									{m.ALERT_TEAMS_LINK}
								</Button>
							</div>
						) : null}
					</div>
					{teamsConnections.length ? (
						<ul className="mt-2 divide-y divide-stone-100 dark:divide-stone-800">
							{teamsConnections.map((c) => (
								<li key={c.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
									<span className="text-stone-800 dark:text-stone-200">
										{c.name} <span className="text-xs text-stone-500 dark:text-stone-400">· {m.ALERT_SLACK_WORKSPACE_CHANNELS(c.channels)}</span>
									</span>
									{canManage ? (
										<Button size="sm" variant="ghost" onClick={() => setDisconnecting(c)}>
											{m.ALERT_TEAMS_UNLINK}
										</Button>
									) : null}
								</li>
							))}
						</ul>
					) : null}
				</section>
			) : null}
			{!channels.data.length ? (
				<Empty action={addButton}>{m.ALERTS_CHANNELS_EMPTY}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{channels.data.map((channel) => (
						<ChannelRow
							key={channel.id}
							channel={channel}
							meta={meta.data}
							connections={connections}
							onEdit={() => setDialog({ channel })}
							onChanged={(c) => update((list) => list.map((x) => (x.id === c.id ? c : x)))}
							onDelete={() => setDeleting(channel)}
						/>
					))}
				</ul>
			)}
			{dialog ? <ChannelDialog key={dialog.channel?.id || "new"} channel={dialog.channel} meta={meta.data} connections={connections} onClose={() => setDialog(null)} onSaved={saved} /> : null}
			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.ALERTS_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{deleting ? m.ALERTS_CHANNEL_DELETE_CONFIRM(deleting.name) : ""}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.ALERTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={busy}>
							{busy ? m.ALERTS_DELETING : m.ALERTS_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			{linking ? (
				<Dialog open onOpenChange={(o) => !o && setLinking(null)}>
					<DialogContent className="sm:max-w-md">
						<DialogHeader>
							<DialogTitle>{m.ALERT_TEAMS_LINK_TITLE}</DialogTitle>
							<DialogDescription>{m.ALERT_TEAMS_LINK_STEPS}</DialogDescription>
						</DialogHeader>
						<div className="flex items-center gap-2">
							<code className="flex-1 rounded-md border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100">
								{m.ALERT_TEAMS_LINK_COMMAND(linking.code)}
							</code>
							<Button
								variant="outline"
								onClick={() => {
									void navigator.clipboard?.writeText(m.ALERT_TEAMS_LINK_COMMAND(linking.code)).then(() => toast.success(m.ALERT_TEAMS_COPIED));
								}}
							>
								{m.ALERT_TEAMS_COPY}
							</Button>
						</div>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERT_TEAMS_LINK_WAITING}</p>
					</DialogContent>
				</Dialog>
			) : null}
			<AlertDialog open={!!disconnecting} onOpenChange={(o) => !o && setDisconnecting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{disconnecting?.provider === "teams" ? m.ALERT_TEAMS_UNLINK : m.ALERT_SLACK_DISCONNECT}</AlertDialogTitle>
						<AlertDialogDescription>
							{disconnecting
								? (disconnecting.provider === "teams" ? m.ALERT_TEAMS_UNLINK_CONFIRM : m.ALERT_SLACK_DISCONNECT_CONFIRM)(disconnecting.name, disconnecting.channels)
								: ""}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.ALERTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={disconnect} disabled={busy}>
							{disconnecting?.provider === "teams" ? m.ALERT_TEAMS_UNLINK : m.ALERT_SLACK_DISCONNECT}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
