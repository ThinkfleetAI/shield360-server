"use client";

// SHIELD: managed relay — Settings → Managed service → Relay to the
// provider's console. Connect with the connection string the provider gave,
// turn the relay on or off (off by default; "Stop now" is always one click),
// choose the opt-in fields, preview exactly what is sent, see what came back,
// disconnect. The server enforces all of it; this only offers what the routes
// accept.

import { useCallback, useEffect, useState } from "react";
import { Loader2, RadioTower } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

type OptIn = "titles" | "assetNames" | "notes";
type Status = {
	connected: boolean;
	enabled: boolean;
	switchedOff: boolean;
	consoleHost: string | null;
	customerId: string | null;
	keyFingerprint: string | null;
	consoleKeyFingerprint: string | null;
	keyPinned: boolean;
	optIns: OptIn[];
	lastSentAt: string | null;
	lastAttemptAt: string | null;
	lastError: string | null;
	nextAttemptAt: string | null;
	inbound: { applied: number; refused: number; last: { type: string; outcome: string; reason: string | null; at: string }[] };
	availableOptIns: OptIn[];
	fields: { section: string; fields: { name: string; optIn: OptIn | null }[] }[];
};
type Preview = { batch: { summary: Record<string, unknown> }; bytes: number; optIns: OptIn[] };

const when = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium", timeStyle: "short" }) : getMessage().MANAGED_RELAY_NEVER);

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; err?: string; data?: unknown }> {
	try {
		const response = await fetch(url, { method, headers: { ...getRequestHeaders({}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
		const parsed = (await response.json().catch(() => null)) as { err?: string; data?: unknown } | null;
		return { ok: response.ok, err: parsed?.err, data: parsed?.data };
	} catch {
		return { ok: false };
	}
}

function ConnectForm({ onDone, reconnect }: { onDone: () => Promise<void>; reconnect?: boolean }) {
	const m = getMessage();
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const connect = async () => {
		setBusy(true);
		const result = await send("/api/managed/relay/connect", "POST", { connection: text.trim() });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_RELAY_SAVE_FAILED, { id: "managed-relay" });
			return;
		}
		toast.success(m.MANAGED_RELAY_CONNECTED, { id: "managed-relay" });
		setText("");
		await onDone();
	};
	return (
		<div className="flex max-w-xl flex-col gap-1">
			<Label htmlFor="managed-relay-connection" className="text-xs">{reconnect ? m.MANAGED_RELAY_RECONNECT_LABEL : m.MANAGED_RELAY_CONNECTION_LABEL}</Label>
			<Textarea id="managed-relay-connection" value={text} onChange={(e) => setText(e.target.value)} placeholder={m.MANAGED_RELAY_CONNECTION_PLACEHOLDER} className="min-h-[64px] font-mono text-xs" />
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_CONNECTION_HINT}</p>
			<div>
				<Button size="sm" className="h-8" onClick={() => void connect()} disabled={busy || !text.trim()}>
					{busy ? m.MANAGED_RELAY_CONNECTING : m.MANAGED_RELAY_CONNECT}
				</Button>
			</div>
		</div>
	);
}

function PreviewPanel({ optIns }: { optIns: OptIn[] }) {
	const m = getMessage();
	const [preview, setPreview] = useState<Preview | null>(null);
	const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
	const load = async () => {
		setState("loading");
		try {
			const response = await fetch(`/api/managed/relay/preview?optIns=${encodeURIComponent(optIns.join(","))}`, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: Preview } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setPreview(body.data);
			setState("idle");
		} catch {
			setState("failed");
		}
	};
	const sections = preview ? Object.entries(preview.batch.summary) : [];
	return (
		<div className="flex flex-col gap-2" data-testid="managed-relay-preview">
			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => void load()} disabled={state === "loading"}>
					{state === "loading" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
					{preview ? m.MANAGED_RELAY_PREVIEW_REFRESH : m.MANAGED_RELAY_PREVIEW}
				</Button>
				{preview ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_PREVIEW_SIZE(preview.bytes)}</span> : null}
			</div>
			{state === "failed" ? <p className="text-xs text-red-700 dark:text-red-300">{m.MANAGED_RELAY_PREVIEW_FAILED}</p> : null}
			{preview ? (
				sections.length ? (
					<>
						<ul className="flex flex-wrap gap-1.5 text-xs">
							{sections.map(([name, value]) => (
								<li key={name}>
									<Badge variant="outline" className="text-xs">{m.MANAGED_RELAY_SECTION_COUNT(m.MANAGED_RELAY_SECTION_NAMES[name] ?? name, Array.isArray(value) ? value.length : 1)}</Badge>
								</li>
							))}
						</ul>
						<pre className="max-h-80 overflow-auto rounded-md border border-stone-200 bg-white p-2 text-[11px] leading-relaxed text-stone-800 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200">{JSON.stringify(preview.batch, null, 2)}</pre>
					</>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_PREVIEW_EMPTY}</p>
				)
			) : null}
		</div>
	);
}

export default function ManagedRelaySettings() {
	const m = getMessage();
	const [status, setStatus] = useState<Status | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [busy, setBusy] = useState(false);
	const [draft, setDraft] = useState<OptIn[] | null>(null);
	const [confirmDisconnect, setConfirmDisconnect] = useState(false);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch("/api/managed/relay", { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: Status } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setStatus(body.data);
			setDraft(null);
			setState("ready");
		} catch {
			setState("failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const change = async (body: Record<string, unknown>, done: string) => {
		setBusy(true);
		const result = await send("/api/managed/relay", "PUT", body);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_RELAY_SAVE_FAILED, { id: "managed-relay" });
			return;
		}
		toast.success(done, { id: "managed-relay" });
		await load();
	};

	const disconnect = async () => {
		setBusy(true);
		const result = await send("/api/managed/relay", "DELETE");
		setBusy(false);
		setConfirmDisconnect(false);
		if (!result.ok) {
			toast.error(result.err || m.MANAGED_RELAY_SAVE_FAILED, { id: "managed-relay" });
			return;
		}
		toast.success(m.MANAGED_RELAY_DISCONNECTED, { id: "managed-relay" });
		await load();
	};

	const header = (
		<div>
			<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
				<RadioTower className="h-4 w-4" />
				{m.MANAGED_RELAY_TITLE}
			</h3>
			<p className="max-w-2xl text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_DESCRIPTION}</p>
		</div>
	);

	if (state === "loading" && !status) {
		return (
			<section className="flex flex-col gap-3" data-testid="managed-relay">
				{header}
				<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					{m.MANAGED_RELAY_LOADING}
				</div>
			</section>
		);
	}
	if (!status) {
		return (
			<section className="flex flex-col gap-3" data-testid="managed-relay">
				{header}
				<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
					<span>{m.MANAGED_RELAY_LOAD_FAILED}</span>
					<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			</section>
		);
	}

	const optIns = draft ?? status.optIns;
	const toggleOptIn = (key: OptIn, on: boolean) => setDraft(on ? Array.from(new Set([...optIns, key])) : optIns.filter((k) => k !== key));
	const optInsChanged = !!draft && [...draft].sort().join(",") !== [...status.optIns].sort().join(",");

	return (
		<section className="flex flex-col gap-3" data-testid="managed-relay">
			{header}
			<ul className="list-disc pl-5 text-xs text-stone-600 dark:text-stone-300">
				<li>{m.MANAGED_RELAY_SCOPE_SENDS}</li>
				<li>{m.MANAGED_RELAY_SCOPE_NEVER}</li>
				<li>{m.MANAGED_RELAY_SCOPE_BACK}</li>
				<li>{m.MANAGED_RELAY_SCOPE_AUDIT}</li>
			</ul>
			{status.switchedOff ? <p className="max-w-2xl text-xs text-amber-700 dark:text-amber-400">{m.MANAGED_RELAY_SWITCHED_OFF}</p> : null}

			{!status.connected ? (
				<>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_NOT_CONNECTED}</p>
					<ConnectForm onDone={load} />
				</>
			) : (
				<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<div className="flex flex-wrap items-center gap-3">
						<div className="flex items-center gap-2">
							<Switch
								id="managed-relay-enabled"
								checked={status.enabled}
								disabled={busy || (status.switchedOff && !status.enabled)}
								onCheckedChange={(on) => void change({ enabled: on }, on ? m.MANAGED_RELAY_ENABLED : m.MANAGED_RELAY_STOPPED)}
								aria-label={m.MANAGED_RELAY_TOGGLE}
							/>
							<Label htmlFor="managed-relay-enabled" className="text-xs">{status.enabled ? m.MANAGED_RELAY_ON : m.MANAGED_RELAY_OFF}</Label>
						</div>
						{status.enabled ? (
							<Button size="sm" variant="destructive" className="h-8 text-xs" disabled={busy} onClick={() => void change({ enabled: false }, m.MANAGED_RELAY_STOPPED)}>
								{m.MANAGED_RELAY_STOP_NOW}
							</Button>
						) : null}
						<Badge variant="outline" className="text-xs">{status.keyPinned ? m.MANAGED_RELAY_ENROLLED : m.MANAGED_RELAY_ENROLLING}</Badge>
					</div>
					<dl className="grid max-w-2xl grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
						<div><dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_CONSOLE}</dt><dd className="font-mono">{status.consoleHost}</dd></div>
						<div><dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_CUSTOMER_ID}</dt><dd className="font-mono">{status.customerId}</dd></div>
						<div><dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_KEY}</dt><dd className="font-mono">{status.keyFingerprint}</dd></div>
						<div><dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_CONSOLE_KEY}</dt><dd className="font-mono">{status.consoleKeyFingerprint}</dd></div>
						<div><dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_LAST_SENT}</dt><dd>{when(status.lastSentAt)}</dd></div>
						<div>
							<dt className="text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_LAST_ERROR}</dt>
							<dd className={status.lastError ? "text-amber-700 dark:text-amber-400" : ""}>{status.lastError ? m.MANAGED_RELAY_ERROR_TEXT(status.lastError, status.nextAttemptAt ? when(status.nextAttemptAt) : null) : m.MANAGED_RELAY_NO_ERROR}</dd>
						</div>
					</dl>

					<div className="flex flex-col gap-1.5">
						<p className="text-xs font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_RELAY_OPT_INS_TITLE}</p>
						<p className="max-w-2xl text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_OPT_INS_HINT}</p>
						<ul className="flex flex-col gap-1 text-xs">
							{status.availableOptIns.map((key) => (
								<li key={key}>
									<label className="flex items-start gap-2">
										<input type="checkbox" className="mt-0.5" checked={optIns.includes(key)} disabled={busy} onChange={(e) => toggleOptIn(key, e.target.checked)} />
										<span>
											<span className="font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_RELAY_OPT_IN_LABEL[key]}</span>
											<span className="block text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_OPT_IN_HINT[key]}</span>
										</span>
									</label>
								</li>
							))}
						</ul>
						<div>
							<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy || !optInsChanged} onClick={() => void change({ optIns }, m.MANAGED_RELAY_OPT_INS_SAVED)}>
								{m.MANAGED_RELAY_OPT_INS_SAVE}
							</Button>
						</div>
					</div>

					<PreviewPanel optIns={optIns} />

					<div className="flex flex-col gap-1">
						<p className="text-xs font-medium text-stone-900 dark:text-stone-100">{m.MANAGED_RELAY_INBOUND_TITLE(status.inbound.applied, status.inbound.refused)}</p>
						{status.inbound.last.length ? (
							<ul className="flex flex-col gap-0.5 text-xs text-stone-600 dark:text-stone-300">
								{status.inbound.last.map((item, i) => (
									<li key={`${item.at}-${i}`}>
										{m.MANAGED_RELAY_INBOUND_ROW(m.MANAGED_RELAY_INBOUND_TYPES[item.type] ?? item.type, item.outcome === "applied", item.reason, when(item.at))}
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.MANAGED_RELAY_INBOUND_NONE}</p>
						)}
					</div>

					<div className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-3 dark:border-stone-800">
						{confirmDisconnect ? (
							<>
								<span className="text-xs text-stone-600 dark:text-stone-300">{m.MANAGED_RELAY_DISCONNECT_CONFIRM}</span>
								<Button size="sm" variant="destructive" className="h-8 text-xs" disabled={busy} onClick={() => void disconnect()}>
									{m.MANAGED_RELAY_DISCONNECT}
								</Button>
								<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => setConfirmDisconnect(false)}>
									{m.MANAGED_RELAY_CANCEL}
								</Button>
							</>
						) : (
							<Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
								{m.MANAGED_RELAY_DISCONNECT}
							</Button>
						)}
					</div>
				</div>
			)}
		</section>
	);
}
