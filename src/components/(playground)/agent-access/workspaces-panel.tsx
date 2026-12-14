"use client";

// SHIELD: gateway workspaces — curated MCP endpoints. Each workspace has its
// own address (/api/mcp/w/<slug>), narrows what a connecting agent sees to the
// tools picked here, and carries instructions and prompt templates. It never
// grants anything: an agent sees only tools that are both granted to it and
// picked here.

import { useCallback, useEffect, useState } from "react";
import { Copy, Layers, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import type { Agent } from "./agents-panel";
import type { McpService } from "./mcp-services-panel";

type Prompt = { name: string; description: string; template: string; arguments?: { name: string; description: string; required: boolean }[] };

export type Workspace = {
	id: string;
	slug: string;
	name: string;
	description: string;
	instructions: string;
	tools: string[];
	allAgents: boolean;
	agentIds: string[];
	prompts: Prompt[];
	enabled: boolean;
};

type Draft = Omit<Workspace, "id" | "tools"> & { tools: string };

const BLANK: Draft = {
	slug: "",
	name: "",
	description: "",
	instructions: "",
	tools: "",
	allAgents: false,
	agentIds: [],
	prompts: [],
	enabled: true,
};

const draftFrom = (w: Workspace): Draft => ({ ...w, tools: w.tools.join("\n") });
const patternsOf = (text: string) => [...new Set(text.split(/[\n,]/).map((p) => p.trim()).filter(Boolean))];

export default function WorkspacesPanel({ services, gatewayUrl }: { services: McpService[]; gatewayUrl: string }) {
	const m = getMessage();
	const list = useFetchWrapper<Workspace[]>();
	const agents = useFetchWrapper<Agent[]>();
	const mutate = useFetchWrapper();
	const [editing, setEditing] = useState<Workspace | null>(null);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [draft, setDraft] = useState<Draft>(BLANK);

	const load = useCallback(() => {
		list.fireRequest({ requestType: "GET", url: "/api/agent-access/workspaces", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		load();
		agents.fireRequest({ requestType: "GET", url: "/api/agent-access/agents", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load]);

	const rows = Array.isArray(list.data) ? list.data : [];
	const agentRows = (Array.isArray(agents.data) ? agents.data : []).filter((a) => !a.revokedAt);
	const endpointOf = (slug: string) => `${gatewayUrl.replace(/\/$/, "")}/w/${slug}`;

	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

	const openDialog = (workspace: Workspace | null) => {
		setEditing(workspace);
		setDraft(workspace ? draftFrom(workspace) : BLANK);
		setDialogOpen(true);
	};

	const fail = (err?: string) => toast.error(err || m.AGENT_ACCESS_SAVE_FAILED, { id: "agent-access-workspaces" });

	const save = () =>
		mutate.fireRequest({
			requestType: editing ? "PUT" : "POST",
			url: editing ? `/api/agent-access/workspaces/${editing.id}` : "/api/agent-access/workspaces",
			body: JSON.stringify({
				...draft,
				tools: patternsOf(draft.tools),
				prompts: draft.prompts.map(({ name, description, template }) => ({ name: name.trim(), description, template })),
			}),
			responseDataKey: "data",
			successCb: () => {
				setDialogOpen(false);
				toast.success(m.GATEWAY_WORKSPACE_SAVED, { id: "agent-access-workspaces" });
				load();
			},
			failureCb: fail,
		});

	const setEnabled = (workspace: Workspace, enabled: boolean) =>
		mutate.fireRequest({
			requestType: "PUT",
			url: `/api/agent-access/workspaces/${workspace.id}`,
			body: JSON.stringify({ enabled }),
			successCb: load,
			failureCb: fail,
		});

	const remove = (workspace: Workspace) =>
		mutate.fireRequest({
			requestType: "DELETE",
			url: `/api/agent-access/workspaces/${workspace.id}`,
			successCb: load,
			failureCb: fail,
		});

	const copy = async (value: string) => {
		try {
			await navigator.clipboard.writeText(value);
			toast.success(m.COPIED, { id: "agent-access-workspaces" });
		} catch {
			toast.error(value, { id: "agent-access-workspaces" });
		}
	};

	const addPattern = (pattern: string) => {
		const current = patternsOf(draft.tools);
		if (!current.includes(pattern)) set("tools", [...current, pattern].join("\n"));
	};
	const toggleAgent = (id: string, on: boolean) =>
		set("agentIds", on ? [...new Set([...draft.agentIds, id])] : draft.agentIds.filter((a) => a !== id));
	const setPrompt = (index: number, patch: Partial<Prompt>) =>
		set("prompts", draft.prompts.map((p, i) => (i === index ? { ...p, ...patch } : p)));

	const quickPatterns = [...services.filter((s) => s.enabled).map((s) => `${s.slug}.*`), "contexts.*", "data.*"];
	const canSave = !!draft.name.trim() && draft.prompts.every((p) => p.name.trim() && p.template.trim());

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-3">
				<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-300">{m.GATEWAY_WORKSPACES_INTRO}</p>
				<Button size="sm" className="h-8 shrink-0 gap-1" onClick={() => openDialog(null)}>
					<Plus className="h-4 w-4" />
					{m.GATEWAY_WORKSPACE_ADD}
				</Button>
			</div>

			{list.isLoading && !rows.length && <p className="text-sm text-stone-500">{m.LOADING}…</p>}
			{!!list.error && !list.isLoading && (
				<p className="rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">{m.GATEWAY_WORKSPACES_LOAD_FAILED}</p>
			)}
			{!list.isLoading && !list.error && rows.length === 0 && (
				<p className="rounded-md border border-dashed border-stone-300 p-4 text-sm text-stone-500 dark:border-stone-700">{m.GATEWAY_WORKSPACES_EMPTY}</p>
			)}

			{rows.map((workspace) => {
				const endpoint = endpointOf(workspace.slug);
				return (
					<Card key={workspace.id}>
						<CardContent className="flex flex-col gap-2 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex flex-wrap items-center gap-2">
									<Layers className="h-4 w-4 text-stone-500" />
									<span className="font-medium">{workspace.name}</span>
									<Badge variant="outline">{m.AGENT_ACCESS_TOOL_COUNT(workspace.tools.length)}</Badge>
									<Badge variant="outline">{m.GATEWAY_WORKSPACE_PROMPT_COUNT(workspace.prompts.length)}</Badge>
									<Badge variant="outline">
										{workspace.allAgents ? m.GATEWAY_WORKSPACE_ALL_AGENTS : m.GATEWAY_WORKSPACE_AGENT_COUNT(workspace.agentIds.length)}
									</Badge>
									{!workspace.enabled && <Badge variant="outline">{m.GATEWAY_WORKSPACE_DISABLED}</Badge>}
								</div>
								<div className="flex items-center gap-1">
									<Switch
										checked={workspace.enabled}
										disabled={mutate.isLoading}
										aria-label={m.GATEWAY_WORKSPACE_ENABLED}
										onCheckedChange={(v) => setEnabled(workspace, v)}
									/>
									<Button size="xs" variant="ghost" className="h-7" aria-label={m.AGENT_ACCESS_EDIT} onClick={() => openDialog(workspace)}>
										<Pencil className="h-3.5 w-3.5" />
									</Button>
									<Button size="xs" variant="ghost" className="h-7 text-red-600" aria-label={m.DELETE} disabled={mutate.isLoading} onClick={() => remove(workspace)}>
										<Trash2 className="h-3.5 w-3.5" />
									</Button>
								</div>
							</div>
							{workspace.description && <p className="text-xs text-stone-500 dark:text-stone-400">{workspace.description}</p>}
							<div className="flex items-center gap-2 text-xs">
								<span className="text-stone-500">{m.GATEWAY_WORKSPACE_ENDPOINT}:</span>
								<span className="truncate font-mono text-stone-800 dark:text-stone-200" title={endpoint}>{endpoint}</span>
								<Button size="xs" variant="ghost" className="h-6" aria-label={m.COPY} onClick={() => copy(endpoint)}>
									<Copy className="h-3 w-3" />
								</Button>
							</div>
							{workspace.tools.length > 0 && (
								<div className="flex flex-wrap gap-1">
									{workspace.tools.map((t) => (
										<Badge key={t} variant="outline" className="font-mono text-[11px]">{t}</Badge>
									))}
								</div>
							)}
						</CardContent>
					</Card>
				);
			})}

			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{editing ? m.GATEWAY_WORKSPACE_EDIT : m.GATEWAY_WORKSPACE_ADD}</DialogTitle>
						<DialogDescription>{m.GATEWAY_WORKSPACE_HELP}</DialogDescription>
					</DialogHeader>
					<div className="flex flex-col gap-4">
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label={m.AGENT_ACCESS_NAME} value={draft.name} onChange={(v) => set("name", v)} />
							<Field
								label={m.GATEWAY_WORKSPACE_SLUG}
								value={draft.slug}
								onChange={(v) => set("slug", v.toLowerCase())}
								help={draft.slug ? endpointOf(draft.slug) : m.GATEWAY_WORKSPACE_SLUG_HELP}
							/>
						</div>
						<Field label={m.GATEWAY_WORKSPACE_DESCRIPTION} value={draft.description} onChange={(v) => set("description", v)} />
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.GATEWAY_WORKSPACE_INSTRUCTIONS}</Label>
							<Textarea rows={3} className="text-xs" value={draft.instructions} onChange={(e) => set("instructions", e.target.value)} />
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.GATEWAY_WORKSPACE_INSTRUCTIONS_HELP}</p>
						</div>

						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.GATEWAY_WORKSPACE_TOOLS}</Label>
							<Textarea rows={4} className="font-mono text-xs" value={draft.tools} onChange={(e) => set("tools", e.target.value)} placeholder="github.*&#10;jira.create_issue" />
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.GATEWAY_WORKSPACE_TOOLS_HELP}</p>
							<div className="flex flex-wrap gap-1">
								{quickPatterns.map((p) => (
									<Button key={p} size="xs" variant="outline" className="h-6 font-mono text-[11px]" onClick={() => addPattern(p)}>
										+ {p}
									</Button>
								))}
							</div>
						</div>

						<div className="flex flex-col gap-2">
							<div className="flex items-center justify-between">
								<Label className="text-xs">{m.GATEWAY_WORKSPACE_ALL_AGENTS}</Label>
								<Switch checked={draft.allAgents} onCheckedChange={(v) => set("allAgents", v)} />
							</div>
							{!draft.allAgents && (
								<div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
									{agents.isLoading && <p className="text-xs text-stone-500">{m.LOADING}…</p>}
									{!agents.isLoading && agentRows.length === 0 && <p className="text-xs text-stone-500">{m.GATEWAY_WORKSPACE_NO_AGENTS}</p>}
									{agentRows.map((agent) => (
										<label key={agent.id} className="flex items-center gap-2 text-xs">
											<Checkbox checked={draft.agentIds.includes(agent.id)} onCheckedChange={(v) => toggleAgent(agent.id, v === true)} />
											{agent.name}
										</label>
									))}
								</div>
							)}
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.GATEWAY_WORKSPACE_AGENTS_HELP}</p>
						</div>

						<div className="flex flex-col gap-2">
							<div className="flex items-center justify-between">
								<Label className="text-xs">{m.GATEWAY_WORKSPACE_PROMPTS}</Label>
								<Button
									size="xs"
									variant="outline"
									className="h-7 gap-1"
									onClick={() => set("prompts", [...draft.prompts, { name: "", description: "", template: "" }])}
								>
									<Plus className="h-3.5 w-3.5" />
									{m.GATEWAY_WORKSPACE_ADD_PROMPT}
								</Button>
							</div>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.GATEWAY_WORKSPACE_PROMPTS_HELP}</p>
							{draft.prompts.map((prompt, index) => (
								<div key={index} className="flex flex-col gap-2 rounded-md border border-stone-200 p-2 dark:border-stone-800">
									<div className="flex items-center gap-2">
										<Input
											className="h-8 font-mono text-xs"
											placeholder={m.GATEWAY_WORKSPACE_PROMPT_NAME}
											value={prompt.name}
											onChange={(e) => setPrompt(index, { name: e.target.value })}
										/>
										<Button
											size="xs"
											variant="ghost"
											className="h-7"
											aria-label={m.DELETE}
											onClick={() => set("prompts", draft.prompts.filter((_, i) => i !== index))}
										>
											<X className="h-3.5 w-3.5" />
										</Button>
									</div>
									<Input
										className="h-8 text-xs"
										placeholder={m.GATEWAY_WORKSPACE_DESCRIPTION}
										value={prompt.description}
										onChange={(e) => setPrompt(index, { description: e.target.value })}
									/>
									<Textarea
										rows={3}
										className="font-mono text-xs"
										placeholder={m.GATEWAY_WORKSPACE_PROMPT_TEMPLATE_PLACEHOLDER}
										value={prompt.template}
										onChange={(e) => setPrompt(index, { template: e.target.value })}
									/>
								</div>
							))}
						</div>

						<div className="flex items-center justify-between">
							<Label className="text-xs">{m.GATEWAY_WORKSPACE_ENABLED}</Label>
							<Switch checked={draft.enabled} onCheckedChange={(v) => set("enabled", v)} />
						</div>
						<Button size="sm" className="w-fit" disabled={!canSave || mutate.isLoading} onClick={save}>
							{m.SAVE}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}

function Field({ label, value, onChange, help }: { label: string; value: string; onChange: (v: string) => void; help?: string }) {
	return (
		<div className="flex flex-col gap-1">
			<Label className="text-xs">{label}</Label>
			<Input className="h-8 text-xs" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
			{help && <p className="truncate text-xs text-stone-500 dark:text-stone-400" title={help}>{help}</p>}
		</div>
	);
}
