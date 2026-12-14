"use client";

// SHIELD: Rex panel — Rex in a right-side panel on every page, opened from
// the header button or ⌘J (Ctrl+J; see rex-panel-host.tsx), aware of what is open: the page, the
// shared filter and time range, and the selected item, shown in a chip the
// person can remove. Ids and names only; Rex's tools read the details on the
// server with the person's own access. "Open in chat" continues the same
// conversation on /chat. When Rex is off, its budget or hourly cap is spent,
// or there is no model, the panel says so before anyone types.

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import ReactMarkdown from "react-markdown";
import { Loader2, MessageSquarePlus, SearchCheck, Send, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { chatErrorText } from "@/lib/platform/chat/error-text";
import { screenLabel } from "@/lib/platform/chat/screen-context";
import { contextForPage, minimizeRexContext, rexContextKey, type RexContext } from "@/lib/platform/chat/rex-context";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
import { closeRexPanel, useRexPanelState } from "./rex-panel-store";
// SHIELD: Investigate an issue — from Rex, in the panel, on any page.
import InvestigateIssue from "@/components/(playground)/investigate/investigate-issue";
import { workspaceOfRoute } from "@/lib/workspaces/routes";

type PanelState = "checking" | "ready" | "no_provider" | "disabled" | "budget" | "hourly_cap" | "plan_allowance" | "error";
type Turn = { id: string; role: "user" | "assistant"; content: string; step?: string };

const STATES: readonly PanelState[] = ["ready", "no_provider", "disabled", "budget", "hourly_cap", "plan_allowance"];

function shortId(id: string) {
	return id.length > 14 ? `${id.slice(0, 12)}…` : id;
}

/** The chip's words: the page, then the item, filter and time range. */
export function contextChipLabel(context: RexContext): string {
	const m = getMessage();
	const parts = [screenLabel({ path: context.page.path, query: {} })];
	if (context.item) parts.push(`${m.REX_PANEL_ITEM_LABELS[context.item.kind]} ${context.item.kind === "app" ? context.item.id : shortId(context.item.id)}`);
	if (context.clauses.length) parts.push(m.REX_PANEL_FILTER_COUNT(context.clauses.length));
	if (context.time) parts.push(m.REX_PANEL_TIME_LABELS[context.time.type]);
	return parts.join(" · ");
}

function stateMessage(state: PanelState): { text: string; settings?: string } | null {
	const m = getMessage();
	switch (state) {
		case "disabled":
			return { text: m.REX_PANEL_OFF, settings: "/settings/analyst" };
		case "budget":
			return { text: m.REX_PANEL_BUDGET_SPENT, settings: "/settings/analyst" };
		case "hourly_cap":
			return { text: m.REX_PANEL_HOURLY_CAP };
		case "plan_allowance":
			return { text: m.REX_PANEL_PLAN_ALLOWANCE, settings: "/chat/settings" };
		case "no_provider":
			return { text: m.REX_PANEL_NO_PROVIDER, settings: "/chat/settings" };
		case "error":
			return { text: m.REX_PANEL_STATUS_FAILED };
		default:
			return null;
	}
}

export default function RexPanel() {
	const m = getMessage();
	const { open, selection } = useRexPanelState();
	const pathname = usePathname() || "/";
	const searchParams = useSearchParams();
	const search = searchParams?.toString() ?? "";
	const inDemo = Boolean(useDemoSnapshot());

	const [status, setStatus] = useState<PanelState>("checking");
	const [contentAllowed, setContentAllowed] = useState(false);
	const [dismissedKey, setDismissedKey] = useState<string | null>(null);
	const [question, setQuestion] = useState("");
	const [turns, setTurns] = useState<Turn[]>([]);
	const [streaming, setStreaming] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [conversationId, setConversationId] = useState<string | null>(null);
	// SHIELD: Investigate an issue — the panel shows the investigation instead of the chat.
	const [investigating, setInvestigating] = useState(false);
	const workspaceHere = workspaceOfRoute(pathname);
	const issueWorkspace = workspaceHere === "engineering" || workspaceHere === "security" ? workspaceHere : null;
	const abortRef = useRef<AbortController | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);

	const checkStatus = useCallback(async () => {
		setStatus("checking");
		try {
			const res = await fetch("/api/chat/panel", { headers: getRequestHeaders(), cache: "no-store" });
			const json = await res.json().catch(() => ({}));
			const state = json?.data?.state;
			if (!res.ok || !STATES.includes(state)) throw new Error("status");
			setContentAllowed(json.data.contentAllowed === true);
			setStatus(state);
		} catch {
			setStatus("error");
		}
	}, []);

	useEffect(() => {
		if (open && !inDemo) void checkStatus();
	}, [open, inDemo, checkStatus]);

	useEffect(() => {
		if (open && status === "ready") inputRef.current?.focus({ preventScroll: true });
	}, [open, status]);

	useEffect(() => {
		listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
	}, [turns]);

	useEffect(() => () => abortRef.current?.abort(), []);

	// An item opened from a page is kept while the person stays on that page.
	const chosen = selection && selection.path === pathname ? selection : null;
	const context = useMemo(
		() => contextForPage({ pathname, search, ...(chosen ? { item: chosen.item, query: chosen.query ?? null } : {}) }),
		[pathname, search, chosen]
	);
	const key = rexContextKey(context);
	const sharing = !!context && dismissedKey !== key;
	const shared = context && sharing ? minimizeRexContext(context, { contentAllowed }) : null;
	const withheld = !!shared?.clauses.some((c) => c.withheld);

	const ensureConversation = useCallback(async (): Promise<string> => {
		if (conversationId) return conversationId;
		const res = await fetch("/api/chat/conversation", {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			body: JSON.stringify({ title: m.REX_PANEL_CONVERSATION_TITLE, provider: "", model: "" }),
		});
		const body = await res.json().catch(() => null);
		const id = typeof body?.data === "string" ? body.data : body?.data?.id;
		if (!res.ok || !id) throw new Error(m.CHAT_FAILED_TO_CREATE_CONVERSATION);
		setConversationId(String(id));
		return String(id);
	}, [conversationId, m]);

	const update = (id: string, patch: Partial<Turn>) => setTurns((current) => current.map((t) => (t.id === id ? { ...t, ...patch } : t)));

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		const text = question.trim();
		if (!text || streaming || status !== "ready" || inDemo) return;
		setError(null);
		setQuestion("");
		const stamp = Date.now();
		const assistantId = `a-${stamp}`;
		setTurns((current) => [...current, { id: `u-${stamp}`, role: "user", content: text }, { id: assistantId, role: "assistant", content: "" }]);
		setStreaming(true);
		try {
			const id = await ensureConversation();
			const controller = new AbortController();
			abortRef.current = controller;
			const res = await fetch("/api/chat/message", {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ conversationId: id, content: text, surface: "panel", context: shared }),
				signal: controller.signal,
			});
			if (!res.ok) {
				const raw = await res.text();
				let state: unknown;
				try {
					state = JSON.parse(raw)?.state;
				} catch {
					state = undefined;
				}
				if (typeof state === "string" && STATES.includes(state as PanelState)) setStatus(state as PanelState);
				if (res.status === 402) setStatus("plan_allowance");
				throw new Error(chatErrorText(raw) || m.CHAT_FAILED_TO_GET_RESPONSE);
			}
			const reader = res.body?.getReader();
			if (!reader) throw new Error(m.CHAT_NO_RESPONSE_STREAM);
			const decoder = new TextDecoder();
			let buffer = "";
			let full = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop() || "";
				for (const line of lines) {
					if (!line.trim()) continue;
					let parsed: { type?: string; text?: string; label?: string; error?: string };
					try {
						parsed = JSON.parse(line);
					} catch {
						continue;
					}
					if (parsed.type === "delta") {
						full += parsed.text || "";
						update(assistantId, { content: full });
					} else if (parsed.type === "step" && parsed.label) {
						update(assistantId, { step: parsed.label });
					} else if (parsed.type === "error") {
						throw new Error(parsed.error || m.CHAT_SOMETHING_WENT_WRONG);
					}
				}
			}
		} catch (caught) {
			if ((caught as { name?: string })?.name === "AbortError") return;
			const message = caught instanceof Error ? caught.message : m.CHAT_SOMETHING_WENT_WRONG;
			setError(message);
			setTurns((current) => current.filter((t) => t.id !== assistantId || t.content));
		} finally {
			setStreaming(false);
			abortRef.current = null;
			update(assistantId, { step: undefined });
		}
	};

	const startOver = () => {
		abortRef.current?.abort();
		setTurns([]);
		setConversationId(null);
		setError(null);
	};

	if (!open) return null;

	const notice = inDemo ? { text: m.DEMO_AI_DISABLED } : stateMessage(status);
	const blocked = inDemo || status !== "ready" || streaming;

	return (
		<aside
			role="dialog"
			aria-modal="false"
			aria-label={m.REX_PANEL_LABEL}
			data-rex-panel
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					closeRexPanel();
				}
			}}
			className="fixed inset-y-2 right-2 z-50 flex w-[min(28rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-md border border-stone-200 bg-white shadow-2xl dark:border-stone-800 dark:bg-stone-950"
		>
			<header className="flex shrink-0 items-center gap-2 border-b border-stone-200 px-3 py-2 dark:border-stone-800">
				<Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-300" aria-hidden />
				<h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-950 dark:text-stone-50">{investigating ? m.ISSUE_PAGE_TITLE : m.REX_PANEL_TITLE}</h2>
				<Button
					type="button"
					variant={investigating ? "default" : "outline"}
					size="sm"
					className="h-7 gap-1 text-xs"
					onClick={() => setInvestigating((v) => !v)}
					aria-pressed={investigating}
					title={investigating ? m.ISSUE_REX_BACK : m.ISSUE_REX_ACTION}
				>
					<SearchCheck className="h-3.5 w-3.5" aria-hidden />
					{investigating ? m.ISSUE_REX_BACK : m.ISSUE_NAV}
				</Button>
				{conversationId ? (
					<Button asChild variant="outline" size="sm" className="h-7 text-xs">
						<Link href={`/chat?id=${encodeURIComponent(conversationId)}`} onClick={() => closeRexPanel()}>
							{m.REX_PANEL_OPEN_IN_CHAT}
						</Link>
					</Button>
				) : null}
				{turns.length ? (
					<Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" onClick={startOver} aria-label={m.REX_PANEL_NEW} title={m.REX_PANEL_NEW}>
						<MessageSquarePlus className="h-4 w-4" aria-hidden />
					</Button>
				) : null}
				<Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" onClick={closeRexPanel} aria-label={m.REX_PANEL_CLOSE} title={`${m.REX_PANEL_CLOSE} (${m.REX_PANEL_SHORTCUT_HINT})`}>
					<X className="h-4 w-4" aria-hidden />
				</Button>
			</header>

			<div className="shrink-0 border-b border-stone-200 px-3 py-2 text-xs dark:border-stone-800">
				{context && sharing ? (
					<div className="flex flex-col gap-1">
						<span className="inline-flex max-w-full items-center gap-1 self-start rounded-sm bg-primary/10 px-1.5 py-0.5 font-medium text-primary" data-testid="rex-context-chip">
							<span className="sr-only">{m.REX_PANEL_SHARING}</span>
							<span className="truncate" title={contextChipLabel(context)}>
								{contextChipLabel(context)}
							</span>
							<button type="button" className="ml-0.5 rounded-sm p-0.5 hover:bg-primary/20" onClick={() => setDismissedKey(key)} aria-label={m.REX_PANEL_REMOVE_CONTEXT} title={m.REX_PANEL_REMOVE_CONTEXT}>
								<X className="h-3 w-3" aria-hidden />
							</button>
						</span>
						{withheld ? <span className="text-[11px] text-stone-500 dark:text-stone-400">{m.REX_PANEL_CONTENT_WITHHELD}</span> : null}
					</div>
				) : context ? (
					<p className="flex flex-wrap items-center gap-2 text-stone-500 dark:text-stone-400">
						{m.REX_PANEL_NOT_SHARING}
						<button type="button" className="font-medium text-primary underline" onClick={() => setDismissedKey(null)}>
							{m.REX_PANEL_SHARE_AGAIN}
						</button>
					</p>
				) : null}
			</div>

			{investigating ? (
				<div className="min-h-0 flex-1 overflow-y-auto px-3 py-3" data-testid="rex-investigate">
					<InvestigateIssue workspace={issueWorkspace} compact prefill={{ question }} />
				</div>
			) : null}
			<div ref={listRef} className={`min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3 ${investigating ? "hidden" : ""}`} aria-live="polite">
				{status === "checking" && !inDemo ? (
					<p role="status" className="flex items-center gap-1.5 text-xs text-stone-500">
						<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
						{m.REX_PANEL_CHECKING}
					</p>
				) : null}
				{notice ? (
					<div role="alert" className="rounded-sm border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="rex-panel-notice">
						<p>{notice.text}</p>
						<div className="mt-1.5 flex gap-2">
							{"settings" in notice && notice.settings ? (
								<Link href={notice.settings} className="font-medium underline" onClick={() => closeRexPanel()}>
									{m.REX_PANEL_SETTINGS_LINK}
								</Link>
							) : null}
							{status === "error" || status === "hourly_cap" ? (
								<button type="button" className="font-medium underline" onClick={() => void checkStatus()}>
									{m.REX_PANEL_RETRY}
								</button>
							) : null}
						</div>
					</div>
				) : null}
				{!turns.length && !notice && status === "ready" ? <p className="text-xs leading-5 text-stone-500 dark:text-stone-400">{m.REX_PANEL_EMPTY}</p> : null}
				{turns.map((turn) => (
					<div key={turn.id} className={turn.role === "user" ? "rounded-md bg-stone-100 px-2.5 py-1.5 text-xs text-stone-800 dark:bg-stone-900 dark:text-stone-200" : "px-1 text-xs text-stone-700 dark:text-stone-300"}>
						{turn.role === "assistant" ? (
							<>
								{turn.step ? <p className="mb-1 text-[10px] uppercase tracking-wide text-stone-400">{turn.step}</p> : null}
								<div className="prose prose-sm max-w-none dark:prose-invert prose-p:my-1 prose-pre:my-1">
									<ReactMarkdown>{turn.content || (streaming ? m.REX_PANEL_THINKING : "")}</ReactMarkdown>
								</div>
							</>
						) : (
							<p className="whitespace-pre-wrap">{turn.content}</p>
						)}
					</div>
				))}
				{error ? (
					<p role="alert" className="text-xs text-rose-700 dark:text-rose-300">
						{error}
					</p>
				) : null}
			</div>

			<form onSubmit={submit} className={`flex shrink-0 items-center gap-2 border-t border-stone-200 px-3 py-3 dark:border-stone-800 ${investigating ? "hidden" : ""}`}>
				<Input ref={inputRef} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={m.REX_PANEL_PLACEHOLDER} disabled={blocked} className="h-9" aria-label={m.REX_PANEL_PLACEHOLDER} maxLength={4000} />
				<Button type="submit" size="sm" disabled={blocked || !question.trim()} className="shrink-0 gap-1.5">
					{streaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
					{m.REX_PANEL_SEND}
				</Button>
			</form>
		</aside>
	);
}
