"use client";

// Agents: create one (its token is shown once), connect it, and grant it what
// it may use. Nothing is allowed until it is granted here.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, KeyRound, Plus, RotateCcw, ShieldOff, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DocBrowser, { type DocItem } from "@/components/(playground)/documents/doc-browser";
import { type McpService, kindLabel } from "./mcp-services-panel";
import { useCrossModuleLock } from "@/components/module-teaser";

const CONTEXTS_API = "/api/context";

export type Agent = {
	id: string;
	name: string;
	description: string;
	tokenPrefix: string;
	lastUsedAt: string | null;
	revokedAt: string | null;
	createdAt: string;
	grantCount: number;
};

type Grant = {
	id: string;
	resourceKind: "tool_resource" | "documents" | "contexts";
	resourceId: string;
	tools: string[];
	allTools?: boolean;
	scopes: string[];
	scopeLabels: Record<string, string>;
	expiresAt: string | null;
};
export type DocSourceRow = { id: string; name: string; type: string; typeLabel: string };
type ContextRow = { id: string; name: string };

const ALL_CONTEXTS = "*";

function gatewayUrl() {
	return typeof window === "undefined" ? "/api/mcp" : `${window.location.origin}/api/mcp`;
}

/** How to connect a client, with the token filled in. */
function ConnectSnippets({ token }: { token: string }) {
	const m = getMessage();
	const url = gatewayUrl();
	const snippets = [
		{ label: "Claude Code", text: `claude mcp add --transport http shield360 ${url} --header "Authorization: Bearer ${token}"` },
		{
			label: "Cursor / JSON config",
			text: JSON.stringify({ mcpServers: { shield360: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
		},
	];
	const [copied, setCopied] = useState<string | null>(null);
	return (
		<div className="flex flex-col gap-3">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_ACCESS_CONNECT_HELP}</p>
			{snippets.map((s) => (
				<div key={s.label} className="flex flex-col gap-1">
					<div className="flex items-center justify-between">
						<span className="text-xs font-medium">{s.label}</span>
						<Button
							size="xs"
							variant="ghost"
							className="h-6 gap-1"
							onClick={() => {
								void navigator.clipboard.writeText(s.text);
								setCopied(s.label);
							}}
						>
							{copied === s.label ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
							{m.AGENT_ACCESS_COPY}
						</Button>
					</div>
					<pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-stone-100 p-2 font-mono text-[11px] dark:bg-stone-900">
						{s.text}
					</pre>
				</div>
			))}
		</div>
	);
}

function TokenDialog({ token, agentName, onClose }: { token: string | null; agentName: string; onClose: () => void }) {
	const m = getMessage();
	return (
		<Dialog open={!!token} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.AGENT_ACCESS_TOKEN_TITLE(agentName)}</DialogTitle>
					<DialogDescription>{m.AGENT_ACCESS_TOKEN_ONCE}</DialogDescription>
				</DialogHeader>
				{token && <ConnectSnippets token={token} />}
			</DialogContent>
		</Dialog>
	);
}

function GrantsEditor({
	agent,
	services,
	docSources,
	contexts,
	onChanged,
}: {
	agent: Agent;
	services: McpService[];
	docSources: DocSourceRow[];
	contexts: ContextRow[];
	onChanged: () => void;
}) {
	const m = getMessage();
	const grants = useFetchWrapper<Grant[]>();
	const mutate = useFetchWrapper();
	const [target, setTarget] = useState("");
	const [pickedTools, setPickedTools] = useState<string[]>([]);
	// SHIELD: Shield Protect — every tool is ticked on purpose, never implied by ticking none.
	const [allTools, setAllTools] = useState(false);
	const [pickedFolders, setPickedFolders] = useState<DocItem[]>([]);

	const load = useCallback(() => {
		grants.fireRequest({ requestType: "GET", url: `/api/agent-access/agents/${agent.id}/grants`, responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agent.id]);
	useEffect(() => load(), [load]);

	const rows = Array.isArray(grants.data) ? grants.data : [];
	const service = target.startsWith("svc:") ? services.find((s) => s.id === target.slice(4)) : undefined;
	const docSource = target.startsWith("doc:") ? docSources.find((s) => s.id === target.slice(4)) : undefined;

	const label = (g: Grant) => {
		if (g.resourceKind === "contexts") {
			return g.resourceId === ALL_CONTEXTS
				? m.AGENT_ACCESS_ALL_CONTEXTS
				: `${m.AGENT_ACCESS_CONTEXT}: ${contexts.find((c) => c.id === g.resourceId)?.name || g.resourceId}`;
		}
		if (g.resourceKind === "documents") {
			const d = docSources.find((x) => x.id === g.resourceId);
			return `${d?.typeLabel || m.FEATURE_DOCUMENTS}: ${d?.name || g.resourceId}`;
		}
		const s = services.find((x) => x.id === g.resourceId);
		return `${s ? kindLabel(s.kind) : m.AGENT_ACCESS_MCP}: ${s?.name || g.resourceId}`;
	};

	const add = () => {
		if (!target) return;
		const body = target.startsWith("svc:")
			? { resourceKind: "tool_resource", resourceId: target.slice(4), tools: pickedTools, allTools: pickedTools.length === 0 && allTools }
			: target.startsWith("doc:")
				? {
						resourceKind: "documents",
						resourceId: target.slice(4),
						scopes: pickedFolders.map((f) => f.id),
						scopeLabels: Object.fromEntries(pickedFolders.map((f) => [f.id, f.name])),
					}
				: { resourceKind: "contexts", resourceId: target.slice(4) };
		mutate.fireRequest({
			requestType: "POST",
			url: `/api/agent-access/agents/${agent.id}/grants`,
			body: JSON.stringify(body),
			successCb: () => {
				setTarget("");
				setPickedTools([]);
				setAllTools(false);
				setPickedFolders([]);
				load();
				onChanged();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});
	};

	const remove = (grant: Grant) =>
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/agent-access/agents/${agent.id}/grants/${grant.id}`,
			successCb: () => {
				load();
				onChanged();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	return (
		<div className="flex flex-col gap-3 border-t border-stone-200 pt-3 dark:border-stone-800">
			<p className="text-xs font-medium">{m.AGENT_ACCESS_GRANTS}</p>
			{rows.length === 0 ? (
				<p className="text-xs text-stone-500">{m.AGENT_ACCESS_NO_GRANTS}</p>
			) : (
				<ul className="flex flex-col gap-1.5">
					{rows.map((g) => (
						<li key={g.id} className="flex items-center justify-between gap-2 rounded-md border border-stone-200 px-2 py-1.5 text-xs dark:border-stone-800">
							<span>
								{label(g)}
								{g.resourceKind === "tool_resource" && g.allTools && <span className="text-stone-500"> · {m.AGENT_AUTHZ_GRANT_ALL_TOOLS}</span>}
								{g.tools.length > 0 && (
									<span className="text-stone-500"> · {m.AGENT_ACCESS_ONLY_TOOLS(g.tools.length)}: {g.tools.join(", ")}</span>
								)}
								{g.scopes.length > 0 && (
									<span className="text-stone-500" title={g.scopes.join("\n")}>
										{" "}· {g.scopes.map((id) => g.scopeLabels?.[id] || id).join(", ")}
									</span>
								)}
								{g.resourceKind === "documents" && g.scopes.length === 0 && (
									<span className="text-amber-600"> · {m.AGENT_ACCESS_ALL_FOLDERS}</span>
								)}
							</span>
							<Button size="xs" variant="ghost" className="h-6" aria-label={m.AGENT_ACCESS_REVOKE_GRANT} onClick={() => remove(g)}>
								<Trash2 className="h-3.5 w-3.5" />
							</Button>
						</li>
					))}
				</ul>
			)}
			<div className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-2 dark:border-stone-700">
				<Label className="text-xs">{m.AGENT_ACCESS_ADD_GRANT}</Label>
				<Select value={target} onValueChange={(v) => { setTarget(v); setPickedTools([]); setPickedFolders([]); }}>
					<SelectTrigger className="h-8 text-xs">
						<SelectValue placeholder={m.AGENT_ACCESS_CHOOSE} />
					</SelectTrigger>
					<SelectContent>
						{services.map((s) => (
							<SelectItem key={s.id} value={`svc:${s.id}`}>
								{kindLabel(s.kind)}: {s.name} ({s.tools.length})
							</SelectItem>
						))}
						{docSources.map((d) => (
							<SelectItem key={d.id} value={`doc:${d.id}`}>
								{d.typeLabel}: {d.name}
							</SelectItem>
						))}
						<SelectItem value={`ctx:${ALL_CONTEXTS}`}>{m.AGENT_ACCESS_ALL_CONTEXTS}</SelectItem>
						{contexts.map((c) => (
							<SelectItem key={c.id} value={`ctx:${c.id}`}>
								{m.AGENT_ACCESS_CONTEXT}: {c.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{docSource && (
					<div className="flex flex-col gap-2">
						<p className="text-xs text-stone-500">{m.AGENT_ACCESS_FOLDERS_HELP}</p>
						{pickedFolders.length > 0 && (
							<div className="flex flex-wrap gap-1">
								{pickedFolders.map((f) => (
									<Badge key={f.id} variant="outline" className="gap-1 font-normal">
										{f.name}
										<button type="button" aria-label={m.DELETE} onClick={() => setPickedFolders((list) => list.filter((x) => x.id !== f.id))}>×</button>
									</Badge>
								))}
							</div>
						)}
						<DocBrowser
							sourceId={docSource.id}
							pick="folders"
							onPick={(folder) => setPickedFolders((list) => (list.some((x) => x.id === folder.id) ? list : [...list, folder]))}
						/>
					</div>
				)}
				{service && service.tools.length > 0 && (
					<div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
						<p className="text-xs text-stone-500">{m.AGENT_ACCESS_TOOLS_HELP}</p>
						<label className="flex items-start gap-2 text-xs font-medium">
							<Checkbox checked={allTools} onCheckedChange={(on) => setAllTools(on === true)} />
							<span>{m.AGENT_ACCESS_ALL_TOOLS_OPTION}</span>
						</label>
						{service.tools.map((tool) => (
							<label key={tool.name} className="flex items-start gap-2 text-xs">
								<Checkbox
									disabled={allTools}
									checked={!allTools && pickedTools.includes(tool.name)}
									onCheckedChange={(on) =>
										setPickedTools((list) => (on ? [...list, tool.name] : list.filter((t) => t !== tool.name)))
									}
								/>
								<span>
									<span className="font-mono">{tool.name}</span>
									{tool.description && <span className="text-stone-500"> — {tool.description.slice(0, 120)}</span>}
								</span>
							</label>
						))}
					</div>
				)}
				<Button size="sm" className="h-8 w-fit" disabled={!target || mutate.isLoading || (!!service && !allTools && pickedTools.length === 0)} onClick={add}>
					{m.AGENT_ACCESS_GRANT}
				</Button>
			</div>
		</div>
	);
}

export default function AgentsPanel({ services, onServicesStale }: { services: McpService[]; onServicesStale?: () => void }) {
	const m = getMessage();
	const agents = useFetchWrapper<Agent[]>();
	const contexts = useFetchWrapper<ContextRow[]>();
	const contextsLocked = useCrossModuleLock(CONTEXTS_API, "GET");
	const documents = useFetchWrapper<{ sources: DocSourceRow[] }>();
	const mutate = useFetchWrapper<{ agent: Agent; token: string }>();
	const [open, setOpen] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [shownToken, setShownToken] = useState<{ token: string; name: string } | null>(null);

	const load = useCallback(() => {
		agents.fireRequest({ requestType: "GET", url: "/api/agent-access/agents", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		load();
		// SHIELD: product modules — contexts are Developer's; without it an agent
		// is offered no contexts to grant (documents and services still work).
		if (!contextsLocked) contexts.fireRequest({ requestType: "GET", url: CONTEXTS_API });
		documents.fireRequest({ requestType: "GET", url: "/api/documents", responseDataKey: "data" });
		onServicesStale?.();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load]);

	const contextRows = useMemo(() => {
		const raw = contexts.data as unknown;
		const list = Array.isArray(raw) ? raw : Array.isArray((raw as { data?: unknown })?.data) ? (raw as { data: unknown[] }).data : [];
		return (list as { id: string; name: string }[]).map((c) => ({ id: c.id, name: c.name }));
	}, [contexts.data]);

	const docSourceRows = useMemo(() => documents.data?.sources || [], [documents.data]);

	const create = () =>
		mutate.fireRequest({
			requestType: "POST",
			url: "/api/agent-access/agents",
			body: JSON.stringify({ name, description }),
			responseDataKey: "data",
			successCb: (res: { agent: Agent; token: string }) => {
				setShownToken({ token: res.token, name: res.agent.name });
				setCreating(false);
				setName("");
				setDescription("");
				setOpen(res.agent.id);
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const act = (agent: Agent, action: "rotate" | "revoke" | "delete") =>
		mutate.fireRequest({
			requestType: action === "delete" ? "DELETE" : "PATCH",
			url: `/api/agent-access/agents/${agent.id}`,
			body: action === "delete" ? undefined : JSON.stringify({ action }),
			responseDataKey: "data",
			successCb: (res: { agent?: Agent; token?: string }) => {
				if (action === "rotate" && res?.token) setShownToken({ token: res.token, name: agent.name });
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access" }),
		});

	const rows = Array.isArray(agents.data) ? agents.data : [];

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between">
				<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-300">{m.AGENT_ACCESS_AGENTS_INTRO}</p>
				<Button size="sm" className="h-8 gap-1" onClick={() => setCreating(true)}>
					<Plus className="h-4 w-4" />
					{m.AGENT_ACCESS_NEW_AGENT}
				</Button>
			</div>

			{rows.length === 0 && agents.isFetched && (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">{m.AGENT_ACCESS_NO_AGENTS}</p>
			)}

			{rows.map((agent) => (
				<Card key={agent.id}>
					<CardContent className="flex flex-col gap-3 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen(open === agent.id ? null : agent.id)}>
								{open === agent.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
								<span className="font-medium">{agent.name}</span>
								{agent.revokedAt ? (
									<Badge variant="outline" className="border-red-300 text-red-600">{m.AGENT_ACCESS_REVOKED}</Badge>
								) : (
									<Badge variant="outline">{m.AGENT_ACCESS_GRANT_COUNT(agent.grantCount)}</Badge>
								)}
							</button>
							<div className="flex items-center gap-3 text-xs text-stone-500">
								<span className="inline-flex items-center gap-1 font-mono">
									<KeyRound className="h-3 w-3" />
									{agent.tokenPrefix}
								</span>
								<span>{agent.lastUsedAt ? `${m.AGENT_ACCESS_LAST_USED} ${formatDateTime(agent.lastUsedAt)}` : m.AGENT_ACCESS_NEVER_USED}</span>
								<Button size="xs" variant="ghost" className="h-7 gap-1" onClick={() => act(agent, "rotate")} title={m.AGENT_ACCESS_ROTATE_HINT}>
									<RotateCcw className="h-3.5 w-3.5" />
									{m.AGENT_ACCESS_ROTATE}
								</Button>
								{!agent.revokedAt && (
									<Button size="xs" variant="ghost" className="h-7 gap-1 text-amber-700" onClick={() => act(agent, "revoke")}>
										<ShieldOff className="h-3.5 w-3.5" />
										{m.AGENT_ACCESS_REVOKE}
									</Button>
								)}
								<Button size="xs" variant="ghost" className="h-7 text-red-600" aria-label={m.DELETE} onClick={() => act(agent, "delete")}>
									<Trash2 className="h-3.5 w-3.5" />
								</Button>
							</div>
						</div>
						{agent.description && <p className="text-xs text-stone-500">{agent.description}</p>}
						{open === agent.id && (
							<GrantsEditor agent={agent} services={services} docSources={docSourceRows} contexts={contextRows} onChanged={load} />
						)}
					</CardContent>
				</Card>
			))}

			<Dialog open={creating} onOpenChange={setCreating}>
				<DialogContent className="max-w-lg">
					<DialogHeader>
						<DialogTitle>{m.AGENT_ACCESS_NEW_AGENT}</DialogTitle>
						<DialogDescription>{m.AGENT_ACCESS_NEW_AGENT_HELP}</DialogDescription>
					</DialogHeader>
					<div className="flex flex-col gap-3">
						<div className="flex flex-col gap-1">
							<Label htmlFor="agent-name" className="text-xs">{m.AGENT_ACCESS_NAME}</Label>
							<Input id="agent-name" className="h-8 text-xs" value={name} onChange={(e) => setName(e.target.value)} placeholder="support-bot" />
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="agent-desc" className="text-xs">{m.AGENT_ACCESS_DESCRIPTION}</Label>
							<Input id="agent-desc" className="h-8 text-xs" value={description} onChange={(e) => setDescription(e.target.value)} />
						</div>
						<Button size="sm" className="w-fit" disabled={!name.trim() || mutate.isLoading} onClick={create}>
							{m.AGENT_ACCESS_CREATE}
						</Button>
					</div>
				</DialogContent>
			</Dialog>

			<TokenDialog token={shownToken?.token ?? null} agentName={shownToken?.name ?? ""} onClose={() => setShownToken(null)} />
		</div>
	);
}
