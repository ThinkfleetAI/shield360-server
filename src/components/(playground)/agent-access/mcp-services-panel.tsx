"use client";

// Tools: what agents can be granted besides documents — MCP servers and REST
// APIs wrapped from their OpenAPI description. Saving reads the tools at once.
// Credentials are write-only. Document sources are connectors, granted on the
// Documents page.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronDown, ChevronRight, Globe, Link2, Pencil, Plus, RefreshCw, Server, Trash2, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import type { Verification } from "@/lib/platform/agent-gateway/verified";

export type ResourceKind = "mcp_server" | "api";

export type McpService = {
	id: string;
	kind: ResourceKind;
	name: string;
	slug: string;
	description: string;
	settings: Record<string, unknown>;
	auth: string;
	/** SHIELD: flagged when a description looks like tool poisoning. */
	tools: { name: string; description: string; flagged?: boolean }[];
	catalogRefreshedAt: string | null;
	catalogError: string | null;
	enabled: boolean;
	/** SHIELD: per-person OAuth — whether the signed-in person has connected their own account. */
	connected?: boolean;
	/** SHIELD: verified MCP — the checks, the pin and any pending change. */
	verification?: Verification;
};

export function kindLabel(kind: string): string {
	const m = getMessage();
	return (
		{
			mcp_server: m.AGENT_ACCESS_KIND_MCP,
			api: m.AGENT_ACCESS_KIND_API,
		} as Record<string, string>
	)[kind] || kind;
}

const KIND_ICON: Record<ResourceKind, typeof Server> = {
	mcp_server: Server,
	api: Globe,
};

type Draft = Record<string, string | boolean> & { kind: ResourceKind };

/** SHIELD: MCP server catalog and discovery — form fields to start a new service from. */
export type ServicePrefill = { name: string; slug: string; url: string; transport: "streamable-http" | "sse"; description: string };

const BLANK: Draft = {
	kind: "mcp_server",
	name: "",
	slug: "",
	description: "",
	url: "",
	transport: "streamable-http",
	auth: "none",
	headerName: "Authorization",
	headerValue: "",
	vaultKey: "",
	specUrl: "",
	specText: "",
	baseUrl: "",
	readOnly: false,
	allowHttp: false,
	allowPrivateNetwork: false,
	// SHIELD: per-person OAuth.
	oauthAuthorizeUrl: "",
	oauthTokenUrl: "",
	oauthClientId: "",
	oauthClientSecret: "",
	oauthScopes: "",
};

function draftFrom(service: McpService): Draft {
	const s = service.settings;
	const auth =
		service.auth === "user_oauth" ? "user_oauth" : service.auth.startsWith("vault:") ? "vault" : service.auth.startsWith("header:") ? "header" : "none";
	return {
		...BLANK,
		kind: service.kind,
		name: service.name,
		slug: service.slug,
		description: service.description,
		url: String(s.url || ""),
		transport: String(s.transport || "streamable-http"),
		auth,
		headerName: auth === "header" ? service.auth.slice(7) : "Authorization",
		vaultKey: auth === "vault" ? service.auth.slice(6) : "",
		specUrl: String(s.specUrl || ""),
		baseUrl: String(s.baseUrl || ""),
		readOnly: s.readOnly === true,
		allowHttp: s.allowHttp === true,
		allowPrivateNetwork: s.allowPrivateNetwork === true,
		oauthAuthorizeUrl: String(s.oauthAuthorizeUrl || ""),
		oauthTokenUrl: String(s.oauthTokenUrl || ""),
		oauthClientId: String(s.oauthClientId || ""),
		oauthScopes: String(s.oauthScopes || ""),
	};
}

/** SHIELD: per-person OAuth — how a service authenticates, in words. */
function authLabel(auth: string): string {
	const m = getMessage();
	if (auth === "none") return m.AGENT_ACCESS_AUTH_NONE;
	if (auth === "user_oauth") return m.AGENT_ACCESS_AUTH_USER_OAUTH;
	return auth;
}

export default function McpServicesPanel({
	services,
	reload,
	prefill,
	onPrefillUsed,
}: {
	services: McpService[];
	reload: () => void;
	prefill?: ServicePrefill | null;
	onPrefillUsed?: () => void;
}) {
	const m = getMessage();
	const mutate = useFetchWrapper();
	const [editing, setEditing] = useState<McpService | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [draft, setDraft] = useState<Draft>(BLANK);
	const [open, setOpen] = useState<string | null>(null);
	const [origin, setOrigin] = useState("");
	const router = useRouter();
	const params = useSearchParams();

	// SHIELD: per-person OAuth — the result of a connection, carried back on the redirect.
	useEffect(() => {
		setOrigin(window.location.origin);
		const connected = params.get("connected");
		const connectError = params.get("connectError");
		if (!connected && !connectError) return;
		if (connected) toast.success(m.AGENT_ACCESS_CONNECTED_TOAST(connected), { id: "agent-access" });
		if (connectError) toast.error(connectError, { id: "agent-access" });
		router.replace("/mcp", { scroll: false });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [params]);

	const set = (key: string, value: string | boolean) => setDraft((d) => ({ ...d, [key]: value }));
	const str = (key: string) => String(draft[key] ?? "");

	const openDialog = (service: McpService | null) => {
		setEditing(service);
		setDraft(service ? draftFrom(service) : BLANK);
		setDialogOpen(true);
	};

	// SHIELD: MCP server catalog and discovery — open the form filled in from a catalog entry or a discovered server.
	useEffect(() => {
		if (!prefill) return;
		setEditing(null);
		setDraft({ ...BLANK, kind: "mcp_server", ...prefill });
		setDialogOpen(true);
		onPrefillUsed?.();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [prefill]);

	const report = (saved: McpService) => {
		if (saved?.catalogError) toast.error(`${m.AGENT_ACCESS_CATALOG_FAILED}: ${saved.catalogError}`, { id: "agent-access" });
		else toast.success(m.AGENT_ACCESS_SAVED_TOOLS(saved?.tools?.length ?? 0), { id: "agent-access" });
	};

	const save = () =>
		mutate.fireRequest({
			requestType: editing ? "PUT" : "POST",
			url: editing ? `/api/agent-access/mcp-services/${editing.id}` : "/api/agent-access/mcp-services",
			body: JSON.stringify(draft),
			responseDataKey: "data",
			successCb: (saved: McpService) => {
				setDialogOpen(false);
				report(saved);
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const refresh = (service: McpService) =>
		mutate.fireRequest({
			requestType: "POST",
			url: `/api/agent-access/mcp-services/${service.id}/refresh`,
			responseDataKey: "data",
			successCb: (saved: McpService) => {
				report(saved);
				reload();
			},
		});

	// SHIELD: verified MCP — pin, approve a pending change, or unpin.
	const pin = (service: McpService, action: "pin" | "approve" | "unpin") =>
		mutate.fireRequest({
			requestType: "POST",
			url: `/api/agent-access/mcp-services/${service.id}/pin`,
			body: JSON.stringify({ action }),
			responseDataKey: "data",
			successCb: () => {
				toast.success(action === "pin" ? m.MCP_PIN_DONE : action === "approve" ? m.MCP_PIN_APPROVED : m.MCP_PIN_REMOVED, { id: "agent-access" });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const disconnect = (service: McpService) =>
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/agent-access/mcp-services/${service.id}/connection`,
			successCb: () => {
				toast.success(m.AGENT_ACCESS_DISCONNECTED_TOAST, { id: "agent-access" });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const remove = (service: McpService) =>
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/agent-access/mcp-services/${service.id}`,
			successCb: reload,
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const kind = draft.kind;
	const canSave =
		!!str("name").trim() &&
		(kind !== "mcp_server" || !!str("url").trim()) &&
		(kind !== "api" || !!str("specUrl").trim() || !!str("specText").trim() || !!editing) &&
		(str("auth") !== "user_oauth" || (!!str("oauthAuthorizeUrl").trim() && !!str("oauthTokenUrl").trim() && !!str("oauthClientId").trim()));

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between">
				<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-300">
					{m.AGENT_ACCESS_SERVICES_INTRO}{" "}
					{m.AGENT_ACCESS_DOCUMENTS_MOVED}{" "}
					<Link href="/documents" className="underline underline-offset-2">{m.FEATURE_DOCUMENTS}</Link>.
				</p>
				<Button size="sm" className="h-8 gap-1" onClick={() => openDialog(null)}>
					<Plus className="h-4 w-4" />
					{m.AGENT_ACCESS_ADD_SERVICE}
				</Button>
			</div>

			{services.length === 0 && (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">{m.AGENT_ACCESS_NO_SERVICES}</p>
			)}

			{services.map((service) => {
				const Icon = KIND_ICON[service.kind] || Server;
				const where = String(service.settings.url || service.settings.resolvedBaseUrl || service.settings.baseUrl || "");
				return (
					<Card key={service.id}>
						<CardContent className="flex flex-col gap-2 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen(open === service.id ? null : service.id)}>
									{open === service.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
									<Icon className="h-4 w-4 text-stone-500" />
									<span className="font-medium">{service.name}</span>
									<Badge variant="outline">{kindLabel(service.kind)}</Badge>
									<Badge variant="outline" className="font-mono">{service.slug}.*</Badge>
									<Badge variant="outline">{m.AGENT_ACCESS_TOOL_COUNT(service.tools.length)}</Badge>
									{service.settings.readOnly === true && <Badge variant="outline">{m.AGENT_ACCESS_READ_ONLY}</Badge>}
									{service.auth === "user_oauth" && (
										<Badge variant="outline">{service.connected ? m.AGENT_ACCESS_CONNECTED_MINE : m.AGENT_ACCESS_NOT_CONNECTED_MINE}</Badge>
									)}
									{service.tools.some((tool) => tool.flagged) && (
										<Badge variant="outline" className="border-red-300 text-red-700 dark:border-red-900 dark:text-red-300" title={m.AGENT_ACCESS_TOOL_FLAGGED_HINT}>
											{m.AGENT_ACCESS_TOOLS_FLAGGED(service.tools.filter((tool) => tool.flagged).length)}
										</Badge>
									)}
									{service.verification?.pending ? (
										<Badge variant="outline" className="border-amber-300 text-amber-700 dark:border-amber-900 dark:text-amber-300">
											{m.MCP_PIN_CHANGED}
										</Badge>
									) : service.verification?.pinned ? (
										<Badge variant="outline" className="border-emerald-300 text-emerald-700 dark:border-emerald-900 dark:text-emerald-300" title={service.verification.pinned.hash}>
											{m.MCP_PIN_PINNED}
										</Badge>
									) : null}
									{service.catalogError && (
										<span className="inline-flex items-center gap-1 text-xs text-amber-600" title={service.catalogError}>
											<AlertTriangle className="h-3.5 w-3.5" />
											{m.AGENT_ACCESS_UNREACHABLE}
										</span>
									)}
								</button>
								<div className="flex items-center gap-1 text-xs text-stone-500">
									{where && <span className="mr-2 max-w-88 truncate font-mono" title={where}>{where}</span>}
									<span className="mr-2">{authLabel(service.auth)}</span>
									{service.auth === "user_oauth" &&
										(service.connected ? (
											<Button size="xs" variant="ghost" className="h-7 gap-1" disabled={mutate.isLoading} onClick={() => disconnect(service)}>
												<Unlink className="h-3.5 w-3.5" />
												{m.AGENT_ACCESS_DISCONNECT_MINE}
											</Button>
										) : (
											<Button size="xs" variant="outline" className="h-7 gap-1" asChild>
												<a href={`/api/agent-access/mcp-services/${service.id}/connect`}>
													<Link2 className="h-3.5 w-3.5" />
													{m.AGENT_ACCESS_CONNECT_MINE}
												</a>
											</Button>
										))}
									<Button size="xs" variant="ghost" className="h-7 gap-1" disabled={mutate.isLoading} onClick={() => refresh(service)}>
										<RefreshCw className="h-3.5 w-3.5" />
										{m.AGENT_ACCESS_REFRESH}
									</Button>
									<Button size="xs" variant="ghost" className="h-7" aria-label={m.AGENT_ACCESS_EDIT} onClick={() => openDialog(service)}>
										<Pencil className="h-3.5 w-3.5" />
									</Button>
									<Button size="xs" variant="ghost" className="h-7 text-red-600" aria-label={m.DELETE} onClick={() => remove(service)}>
										<Trash2 className="h-3.5 w-3.5" />
									</Button>
								</div>
							</div>
							{service.catalogRefreshedAt && (
								<p className="text-xs text-stone-500">{m.AGENT_ACCESS_TOOLS_READ} {formatDateTime(service.catalogRefreshedAt)}</p>
							)}
							{service.verification && (
								<div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.MCP_PIN_SUMMARY(service.verification.tools, service.verification.writeTools, service.verification.deleteTools)}</span>
									{service.verification.knownProvider && <Badge variant="outline">{m.MCP_PIN_KNOWN(service.verification.knownProvider)}</Badge>}
									{service.verification.pending && (
										<span className="text-amber-700 dark:text-amber-300">
											{m.MCP_PIN_DIFF(service.verification.pending.added.length, service.verification.pending.removed.length, service.verification.pending.changed.length)}
										</span>
									)}
									{service.verification.pending ? (
										<Button size="xs" variant="outline" className="h-7" disabled={mutate.isLoading} onClick={() => pin(service, "approve")}>
											{m.MCP_PIN_APPROVE}
										</Button>
									) : !service.verification.pinned || !service.verification.pinned.current ? (
										<Button size="xs" variant="outline" className="h-7" disabled={mutate.isLoading || service.verification.blockers.length > 0} title={service.verification.blockers.map((b) => m.MCP_PIN_BLOCKERS[b]).join(", ") || m.MCP_PIN_HINT} onClick={() => pin(service, "pin")}>
											{m.MCP_PIN_VERIFY}
										</Button>
									) : null}
									{service.verification.pinned && (
										<Button size="xs" variant="ghost" className="h-7" disabled={mutate.isLoading} onClick={() => pin(service, "unpin")}>
											{m.MCP_PIN_UNPIN}
										</Button>
									)}
								</div>
							)}
							{open === service.id && (
								<ul className="flex max-h-72 flex-col gap-1 overflow-y-auto border-t border-stone-200 pt-2 text-xs dark:border-stone-800">
									{service.tools.map((tool) => (
										<li key={tool.name}>
											<span className="font-mono">{service.slug}.{tool.name}</span>
											{tool.flagged && (
												<span className="ml-1 inline-flex items-center gap-1 text-red-700 dark:text-red-300" title={m.AGENT_ACCESS_TOOL_FLAGGED_HINT}>
													<AlertTriangle className="h-3 w-3" />
													{m.AGENT_ACCESS_TOOL_FLAGGED}
												</span>
											)}
											{tool.description && <span className="text-stone-500"> — {tool.description.slice(0, 200)}</span>}
										</li>
									))}
								</ul>
							)}
						</CardContent>
					</Card>
				);
			})}

			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{editing ? m.AGENT_ACCESS_EDIT_SERVICE : m.AGENT_ACCESS_ADD_SERVICE}</DialogTitle>
						<DialogDescription>{m.AGENT_ACCESS_SERVICE_HELP}</DialogDescription>
					</DialogHeader>
					<div className="flex flex-col gap-3">
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.AGENT_ACCESS_KIND}</Label>
							<Select value={kind} onValueChange={(v) => set("kind", v)} disabled={!!editing}>
								<SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
								<SelectContent>
									{(["mcp_server", "api"] as ResourceKind[]).map((k) => (
										<SelectItem key={k} value={k}>{kindLabel(k)}</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<Field label={m.AGENT_ACCESS_NAME} value={str("name")} onChange={(v) => set("name", v)} />
						<Field label={m.AGENT_ACCESS_PREFIX} value={str("slug")} onChange={(v) => set("slug", v.toLowerCase())} help={m.AGENT_ACCESS_PREFIX_HELP} />

						{kind === "mcp_server" && (
							<>
								<Field label={m.AGENT_ACCESS_URL} value={str("url")} onChange={(v) => set("url", v)} placeholder="https://mcp.example.com/mcp" />
								<div className="flex flex-col gap-1">
									<Label className="text-xs">{m.AGENT_ACCESS_TRANSPORT}</Label>
									<Select value={str("transport")} onValueChange={(v) => set("transport", v)}>
										<SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
										<SelectContent>
											<SelectItem value="streamable-http">Streamable HTTP</SelectItem>
											<SelectItem value="sse">SSE (older servers)</SelectItem>
										</SelectContent>
									</Select>
								</div>
							</>
						)}

						{kind === "api" && (
							<>
								<Field label={m.AGENT_ACCESS_SPEC_URL} value={str("specUrl")} onChange={(v) => set("specUrl", v)} placeholder="https://api.example.com/openapi.json" />
								<div className="flex flex-col gap-1">
									<Label className="text-xs">{m.AGENT_ACCESS_SPEC_TEXT}</Label>
									<Textarea rows={4} className="font-mono text-xs" value={str("specText")} onChange={(e) => set("specText", e.target.value)} placeholder="openapi: 3.0.0 …" />
								</div>
								<Field label={m.AGENT_ACCESS_BASE_URL} value={str("baseUrl")} onChange={(v) => set("baseUrl", v)} help={m.AGENT_ACCESS_BASE_URL_HELP} />
								<Toggle label={m.AGENT_ACCESS_READ_ONLY_TOGGLE} help={m.AGENT_ACCESS_READ_ONLY_HELP} checked={!!draft.readOnly} onChange={(v) => set("readOnly", v)} />
							</>
						)}

						{(kind === "mcp_server" || kind === "api") && (
							<>
								<div className="flex flex-col gap-1">
									<Label className="text-xs">{m.AGENT_ACCESS_AUTH}</Label>
									<Select value={str("auth")} onValueChange={(v) => set("auth", v)}>
										<SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
										<SelectContent>
											<SelectItem value="none">{m.AGENT_ACCESS_AUTH_NONE}</SelectItem>
											<SelectItem value="header">{m.AGENT_ACCESS_AUTH_HEADER}</SelectItem>
											<SelectItem value="vault">{m.AGENT_ACCESS_AUTH_VAULT}</SelectItem>
											<SelectItem value="user_oauth">{m.AGENT_ACCESS_AUTH_USER_OAUTH}</SelectItem>
										</SelectContent>
									</Select>
								</div>
								{str("auth") === "user_oauth" && (
									<>
										<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_ACCESS_USER_OAUTH_HELP}</p>
										<Field label={m.AGENT_ACCESS_OAUTH_AUTHORIZE_URL} value={str("oauthAuthorizeUrl")} onChange={(v) => set("oauthAuthorizeUrl", v)} placeholder="https://github.com/login/oauth/authorize" />
										<Field label={m.AGENT_ACCESS_OAUTH_TOKEN_URL} value={str("oauthTokenUrl")} onChange={(v) => set("oauthTokenUrl", v)} placeholder="https://github.com/login/oauth/access_token" />
										<Field label={m.AGENT_ACCESS_OAUTH_CLIENT_ID} value={str("oauthClientId")} onChange={(v) => set("oauthClientId", v)} />
										<Field
											label={m.AGENT_ACCESS_OAUTH_CLIENT_SECRET}
											value={str("oauthClientSecret")}
											onChange={(v) => set("oauthClientSecret", v)}
											secret
											placeholder={editing ? m.VAULT_STORE_KEEP_SAVED : ""}
											help={m.AGENT_ACCESS_OAUTH_CLIENT_SECRET_HELP}
										/>
										<Field label={m.AGENT_ACCESS_OAUTH_SCOPES} value={str("oauthScopes")} onChange={(v) => set("oauthScopes", v)} placeholder="repo read:org" />
										{origin && <p className="break-all text-xs text-stone-500 dark:text-stone-400">{m.AGENT_ACCESS_OAUTH_REDIRECT_HELP(`${origin}/api/agent-access/oauth/callback`)}</p>}
									</>
								)}
								{(str("auth") === "header" || str("auth") === "vault") && <Field label={m.AGENT_ACCESS_HEADER_NAME} value={str("headerName")} onChange={(v) => set("headerName", v)} />}
								{str("auth") === "header" && (
									<Field label={m.AGENT_ACCESS_HEADER_VALUE} value={str("headerValue")} onChange={(v) => set("headerValue", v)} secret placeholder={editing ? m.VAULT_STORE_KEEP_SAVED : "Bearer …"} />
								)}
								{str("auth") === "vault" && (
									<Field label={m.AGENT_ACCESS_VAULT_KEY} value={str("vaultKey")} onChange={(v) => set("vaultKey", v)} help={m.AGENT_ACCESS_VAULT_KEY_HELP} />
								)}
							</>
						)}

						<Toggle label={m.AGENT_ACCESS_ALLOW_PRIVATE} checked={!!draft.allowPrivateNetwork} onChange={(v) => set("allowPrivateNetwork", v)} />
						<Toggle label={m.AGENT_ACCESS_ALLOW_HTTP} checked={!!draft.allowHttp} onChange={(v) => set("allowHttp", v)} />
						<Button size="sm" className="w-fit" disabled={!canSave || mutate.isLoading} onClick={save}>
							{m.AGENT_ACCESS_SAVE_AND_READ}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}

function Toggle({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center justify-between">
				<Label className="text-xs">{label}</Label>
				<Switch checked={checked} onCheckedChange={onChange} />
			</div>
			{help && <p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>}
		</div>
	);
}

function Field({
	label,
	value,
	onChange,
	placeholder,
	help,
	secret,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	placeholder?: string;
	help?: string;
	secret?: boolean;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label className="text-xs">{label}</Label>
			<Input
				className="h-8 text-xs"
				type={secret ? "password" : "text"}
				autoComplete="off"
				value={value}
				placeholder={placeholder}
				onChange={(e) => onChange(e.target.value)}
			/>
			{help && <p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>}
		</div>
	);
}
