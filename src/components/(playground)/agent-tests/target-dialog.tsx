"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { api, type ModelSpec, type Options, type Target } from "./api";

type Header = { name: string; vaultKey: string; value: string };

const EMPTY_MODEL: ModelSpec = { provider: "openai", model: "", vaultKey: "" };

function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<Label className="text-xs">{label}</Label>
			{children}
			{help ? <p className="text-[11px] text-stone-500 dark:text-stone-400">{help}</p> : null}
		</div>
	);
}

function ModelFields({ value, onChange, providers, label }: { value: ModelSpec; onChange: (v: ModelSpec) => void; providers: string[]; label: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-700">
			<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{label}</p>
			<div className="grid grid-cols-1 gap-2 md:grid-cols-3">
				<Field label={m.AGENT_TESTS_FIELD_PROVIDER}>
					<Select value={value.provider} onValueChange={(provider) => onChange({ ...value, provider })}>
						<SelectTrigger className="h-8 text-sm">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{providers.map((p) => (
								<SelectItem key={p} value={p}>
									{p}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				<Field label={m.AGENT_TESTS_FIELD_MODEL}>
					<Input className="h-8 text-sm" value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value.trim() })} placeholder="gpt-4o-mini" />
				</Field>
				<Field label={m.AGENT_TESTS_FIELD_VAULT_KEY} help={m.AGENT_TESTS_FIELD_VAULT_KEY_HELP}>
					<Input className="h-8 font-mono text-sm" value={value.vaultKey} onChange={(e) => onChange({ ...value, vaultKey: e.target.value.trim() })} placeholder="OPENAI_API_KEY" />
				</Field>
			</div>
		</div>
	);
}

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	target?: Target | null;
	onSaved: () => void;
};

export default function TargetDialog({ open, onOpenChange, target, onSaved }: Props) {
	const m = getMessage();
	const [options, setOptions] = useState<Options | null>(null);
	const [optionsError, setOptionsError] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [kind, setKind] = useState<Target["kind"]>("gateway_agent");
	const [url, setUrl] = useState("");
	const [method, setMethod] = useState("POST");
	const [headers, setHeaders] = useState<Header[]>([]);
	const [bodyTemplate, setBodyTemplate] = useState('{"prompt": "{{prompt}}"}');
	const [responsePath, setResponsePath] = useState("");
	const [toolCallsPath, setToolCallsPath] = useState("");
	const [allowHttp, setAllowHttp] = useState(false);
	const [agentId, setAgentId] = useState("");
	const [systemPrompt, setSystemPrompt] = useState("");
	const [maxSteps, setMaxSteps] = useState("8");
	const [promptId, setPromptId] = useState("");
	const [version, setVersion] = useState("");
	const [model, setModel] = useState<ModelSpec>(EMPTY_MODEL);
	const [useGrader, setUseGrader] = useState(false);
	const [grader, setGrader] = useState<ModelSpec>(EMPTY_MODEL);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		setOptionsError(null);
		api<Options>("/api/agent-tests/options").then((result) => {
			if (result.ok) setOptions(result.data);
			else setOptionsError(result.err);
		});
		const s = target?.settings || {};
		setName(target?.name || "");
		setKind(target?.kind || "gateway_agent");
		setUrl(s.url || "");
		setMethod(s.method || "POST");
		setHeaders(Array.isArray(s.headers) ? s.headers.map((h: any) => ({ name: h.name || "", vaultKey: h.vaultKey || "", value: h.value || "" })) : []);
		setBodyTemplate(s.bodyTemplate || '{"prompt": "{{prompt}}"}');
		setResponsePath(s.responsePath || "");
		setToolCallsPath(s.toolCallsPath || "");
		setAllowHttp(!!s.allowHttp);
		setAgentId(s.agentId || "");
		setSystemPrompt(s.systemPrompt || "");
		setMaxSteps(String(s.maxSteps || 8));
		setPromptId(s.promptId || "");
		setVersion(s.version || "");
		setModel(s.model || EMPTY_MODEL);
		setUseGrader(!!s.grader);
		setGrader(s.grader || EMPTY_MODEL);
	}, [open, target]);

	const providers = options?.providers?.length ? options.providers : ["openai", "anthropic", "google"];

	const settings = () => {
		const common = useGrader ? { grader } : {};
		if (kind === "http") {
			return {
				...common,
				url,
				method,
				headers: headers.filter((h) => h.name).map((h) => (h.vaultKey ? { name: h.name, vaultKey: h.vaultKey } : { name: h.name, value: h.value })),
				bodyTemplate,
				responsePath,
				toolCallsPath,
				allowHttp,
			};
		}
		if (kind === "gateway_agent") return { ...common, agentId, model, systemPrompt, maxSteps: Number(maxSteps) || 8 };
		return { ...common, promptId, version, model };
	};

	const save = async () => {
		setBusy(true);
		const body = { name, kind, settings: settings() };
		const result = target ? await api(`/api/agent-tests/targets/${encodeURIComponent(target.id)}`, "PUT", body) : await api("/api/agent-tests/targets", "POST", body);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err);
			return;
		}
		toast.success(m.AGENT_TESTS_TARGET_SAVED);
		onSaved();
		onOpenChange(false);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{target ? m.AGENT_TESTS_EDIT_TARGET : m.AGENT_TESTS_ADD_TARGET}</DialogTitle>
					<DialogDescription>{m.AGENT_TESTS_TARGET_DIALOG_HELP}</DialogDescription>
				</DialogHeader>
				{optionsError ? <p className="text-xs text-red-600 dark:text-red-400">{optionsError}</p> : null}
				<div className="flex flex-col gap-3">
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<Field label={m.AGENT_TESTS_FIELD_NAME}>
							<Input className="h-8 text-sm" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
						</Field>
						<Field label={m.AGENT_TESTS_FIELD_KIND}>
							<Select value={kind} onValueChange={(v) => setKind(v as Target["kind"])}>
								<SelectTrigger className="h-8 text-sm">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="gateway_agent">{m.AGENT_TESTS_KIND_GATEWAY}</SelectItem>
									<SelectItem value="http">{m.AGENT_TESTS_KIND_HTTP}</SelectItem>
									<SelectItem value="prompt">{m.AGENT_TESTS_KIND_PROMPT}</SelectItem>
								</SelectContent>
							</Select>
						</Field>
					</div>

					{kind === "gateway_agent" ? (
						<>
							<p className="rounded-md border border-sky-200 bg-sky-50 p-2 text-xs text-sky-800 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200">{m.AGENT_TESTS_SANDBOX_NOTE}</p>
							<Field label={m.AGENT_TESTS_FIELD_AGENT}>
								<Select value={agentId} onValueChange={setAgentId} disabled={!options?.agents?.length}>
									<SelectTrigger className="h-8 text-sm">
										<SelectValue placeholder={options?.agents?.length ? m.AGENT_TESTS_FIELD_AGENT_PICK : m.AGENT_TESTS_NO_AGENTS} />
									</SelectTrigger>
									<SelectContent>
										{(options?.agents || []).map((agent) => (
											<SelectItem key={agent.id} value={agent.id}>
												{m.AGENT_TESTS_AGENT_OPTION(agent.name, agent.grantCount)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
							<ModelFields value={model} onChange={setModel} providers={providers} label={m.AGENT_TESTS_FIELD_AGENT_MODEL} />
							<div className="grid grid-cols-1 gap-3 md:grid-cols-4">
								<div className="md:col-span-3">
									<Field label={m.AGENT_TESTS_FIELD_SYSTEM_PROMPT}>
										<Textarea className="min-h-20 text-sm" value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} />
									</Field>
								</div>
								<Field label={m.AGENT_TESTS_FIELD_MAX_STEPS}>
									<Input className="h-8 text-sm" type="number" min={1} max={20} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
								</Field>
							</div>
						</>
					) : null}

					{kind === "http" ? (
						<>
							<div className="grid grid-cols-1 gap-3 md:grid-cols-4">
								<div className="md:col-span-3">
									<Field label={m.AGENT_TESTS_FIELD_URL}>
										<Input className="h-8 font-mono text-sm" value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://agent.example.com/chat" />
									</Field>
								</div>
								<Field label={m.AGENT_TESTS_FIELD_METHOD}>
									<Select value={method} onValueChange={setMethod}>
										<SelectTrigger className="h-8 text-sm">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="POST">POST</SelectItem>
											<SelectItem value="PUT">PUT</SelectItem>
										</SelectContent>
									</Select>
								</Field>
							</div>
							<div className="flex flex-col gap-2">
								<div className="flex items-center justify-between">
									<Label className="text-xs">{m.AGENT_TESTS_FIELD_HEADERS}</Label>
									<Button type="button" size="sm" variant="ghost" onClick={() => setHeaders([...headers, { name: "", vaultKey: "", value: "" }])}>
										<Plus className="mr-1 size-3.5" />
										{m.AGENT_TESTS_ADD_HEADER}
									</Button>
								</div>
								{headers.map((header, index) => (
									<div key={index} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_1fr_1fr_auto]">
										<Input className="h-8 text-sm" placeholder="Authorization" value={header.name} onChange={(e) => setHeaders(headers.map((h, i) => (i === index ? { ...h, name: e.target.value } : h)))} />
										<Input className="h-8 font-mono text-sm" placeholder={m.AGENT_TESTS_FIELD_VAULT_KEY} value={header.vaultKey} onChange={(e) => setHeaders(headers.map((h, i) => (i === index ? { ...h, vaultKey: e.target.value.trim(), value: "" } : h)))} />
										<Input className="h-8 text-sm" placeholder={m.AGENT_TESTS_FIELD_HEADER_VALUE} value={header.value} disabled={!!header.vaultKey} onChange={(e) => setHeaders(headers.map((h, i) => (i === index ? { ...h, value: e.target.value } : h)))} />
										<Button type="button" size="icon" variant="ghost" className="size-8" aria-label={m.AGENT_TESTS_REMOVE} onClick={() => setHeaders(headers.filter((_, i) => i !== index))}>
											<Trash2 className="size-3.5" />
										</Button>
									</div>
								))}
								<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_HEADERS_HELP}</p>
							</div>
							<Field label={m.AGENT_TESTS_FIELD_BODY} help={m.AGENT_TESTS_FIELD_BODY_HELP}>
								<Textarea className="min-h-16 font-mono text-xs" value={bodyTemplate} onChange={(e) => setBodyTemplate(e.target.value)} />
							</Field>
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
								<Field label={m.AGENT_TESTS_FIELD_RESPONSE_PATH} help={m.AGENT_TESTS_FIELD_RESPONSE_PATH_HELP}>
									<Input className="h-8 font-mono text-sm" value={responsePath} onChange={(e) => setResponsePath(e.target.value.trim())} placeholder="choices.0.message.content" />
								</Field>
								<Field label={m.AGENT_TESTS_FIELD_TOOL_CALLS_PATH} help={m.AGENT_TESTS_FIELD_TOOL_CALLS_PATH_HELP}>
									<Input className="h-8 font-mono text-sm" value={toolCallsPath} onChange={(e) => setToolCallsPath(e.target.value.trim())} placeholder="tool_calls" />
								</Field>
							</div>
							<div className="flex items-center gap-2">
								<Switch checked={allowHttp} onCheckedChange={setAllowHttp} id="agent-test-allow-http" />
								<Label htmlFor="agent-test-allow-http" className="text-xs">
									{m.AGENT_TESTS_FIELD_ALLOW_HTTP}
								</Label>
							</div>
						</>
					) : null}

					{kind === "prompt" ? (
						<>
							<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
								<div className="md:col-span-2">
									<Field label={m.AGENT_TESTS_FIELD_PROMPT}>
										<Select value={promptId} onValueChange={setPromptId} disabled={!options?.prompts?.length}>
											<SelectTrigger className="h-8 text-sm">
												<SelectValue placeholder={options?.prompts?.length ? m.AGENT_TESTS_FIELD_PROMPT_PICK : m.AGENT_TESTS_NO_PROMPTS} />
											</SelectTrigger>
											<SelectContent>
												{(options?.prompts || []).map((prompt) => (
													<SelectItem key={prompt.id} value={prompt.id}>
														{prompt.name}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</Field>
								</div>
								<Field label={m.AGENT_TESTS_FIELD_VERSION} help={m.AGENT_TESTS_FIELD_VERSION_HELP}>
									<Input className="h-8 text-sm" value={version} onChange={(e) => setVersion(e.target.value.trim())} />
								</Field>
							</div>
							<ModelFields value={model} onChange={setModel} providers={providers} label={m.AGENT_TESTS_FIELD_PROMPT_MODEL} />
						</>
					) : null}

					<div className="flex items-center gap-2">
						<Switch checked={useGrader} onCheckedChange={setUseGrader} id="agent-test-grader" />
						<Label htmlFor="agent-test-grader" className="text-xs">
							{m.AGENT_TESTS_FIELD_GRADER}
						</Label>
						<span className="text-[11px] text-stone-500 dark:text-stone-400">{kind === "http" ? m.AGENT_TESTS_GRADER_HELP_HTTP : m.AGENT_TESTS_GRADER_HELP}</span>
					</div>
					{useGrader ? <ModelFields value={grader} onChange={setGrader} providers={providers} label={m.AGENT_TESTS_FIELD_GRADER_MODEL} /> : null}
				</div>
				<DialogFooter>
					<Button size="sm" onClick={save} disabled={busy || !name.trim()}>
						{busy ? m.AGENT_TESTS_SAVING : m.AGENT_TESTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
