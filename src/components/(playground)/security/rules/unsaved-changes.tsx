"use client";

// SHIELD: Protection settings sub-tabs — what every Protection settings
// section shares: its forms say when they have unsaved edits, one sticky
// "Unsaved changes · Save · Discard" bar saves or discards them (each form
// through its own request, exactly as its own Save button did), and leaving a
// section, the settings tab or the page asks first ("Discard unsaved
// changes?"). Switching a section's sub-tabs keeps its forms mounted, so it
// keeps every edit and asks nothing.
//
// A form outside a provider (its own page, a test) registers nothing and
// keeps its own Save button.

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

export type UnsavedForm = {
	/** What the bar calls the form ("RASP defaults"). */
	label: string;
	dirty: boolean;
	saving?: boolean;
	/** Absent: the form has a save bar of its own (Edge WAF); it only counts for the leave prompt. */
	save?: () => unknown;
	discard?: () => void;
};

type Registry = {
	set: (id: string, form: UnsavedForm | null) => void;
	forms: () => [string, UnsavedForm][];
	/** True when nothing unsaved would be lost, or the person agreed to lose it. `ids`: only those forms count. */
	confirmLeave: (ids?: string[]) => boolean;
	version: number;
};

const UnsavedContext = createContext<Registry | null>(null);

/** Asks before unsaved edits are dropped. Nested providers share the outermost one. */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
	const parent = useContext(UnsavedContext);
	if (parent) return <>{children}</>;
	return <RootProvider>{children}</RootProvider>;
}

function RootProvider({ children }: { children: ReactNode }) {
	const entries = useRef(new Map<string, UnsavedForm>());
	const [version, bump] = useReducer((n: number) => n + 1, 0);
	const set = useCallback((id: string, form: UnsavedForm | null) => {
		const prev = entries.current.get(id);
		if (form) entries.current.set(id, form);
		else entries.current.delete(id);
		// Only what the bar shows re-renders it; the latest save/discard are kept either way.
		if (!prev !== !form || prev?.dirty !== form?.dirty || prev?.saving !== form?.saving || prev?.label !== form?.label) bump();
	}, []);
	const forms = useCallback(() => Array.from(entries.current.entries()), []);
	const confirmLeave = useCallback((ids?: string[]) => {
		const dirty = Array.from(entries.current.entries()).some(([id, f]) => f.dirty && (!ids || ids.includes(id)));
		if (!dirty) return true;
		return typeof window === "undefined" || window.confirm(getMessage().SR_UNSAVED_CONFIRM);
	}, []);
	const anyDirty = Array.from(entries.current.values()).some((f) => f.dirty);
	// Closing or reloading the page with unsaved edits asks too (the browser words it).
	useEffect(() => {
		if (!anyDirty) return;
		const warn = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			e.returnValue = "";
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [anyDirty]);
	const value = useMemo(() => ({ set, forms, confirmLeave, version }), [set, forms, confirmLeave, version]);
	return <UnsavedContext.Provider value={value}>{children}</UnsavedContext.Provider>;
}

/**
 * A form's unsaved state, for the shared bar and the leave prompt. Returns
 * true inside a provider (the bar saves; hide the form's own Save button).
 */
export function useUnsavedForm(id: string, form: UnsavedForm): boolean {
	const registry = useContext(UnsavedContext);
	const set = registry?.set;
	useEffect(() => {
		set?.(id, form);
	});
	useEffect(() => () => set?.(id, null), [set, id]);
	return !!registry;
}

/** Asks before unsaved edits are dropped; true when it may go ahead. Without a provider it always may. */
export function useConfirmLeave(): (ids?: string[]) => boolean {
	const registry = useContext(UnsavedContext);
	return useCallback((ids?: string[]) => (registry ? registry.confirmLeave(ids) : true), [registry]);
}

/**
 * The sticky "Unsaved changes · Save · Discard" bar for the forms registered
 * with a save (one bar for a whole section; a form with a bar of its own is
 * left out). Save runs each changed form's own save, one request each.
 */
export function UnsavedChangesBar() {
	const m = getMessage();
	const registry = useContext(UnsavedContext);
	if (!registry) return null;
	const dirty = registry.forms().filter(([, f]) => f.dirty && f.save);
	if (!dirty.length) return null;
	const saving = dirty.some(([, f]) => f.saving);
	const text = m.SR_UNSAVED_IN(...dirty.map(([, f]) => f.label));
	return (
		<div role="region" aria-label={m.SR_UNSAVED} className="sticky bottom-0 z-10 flex max-w-4xl flex-wrap items-center gap-3 rounded-xl bg-bg-primary p-3 shadow-lg ring-1 ring-border-secondary">
			<span className="text-sm font-medium text-text-primary">{text}</span>
			<div className="ml-auto flex gap-2">
				<Button size="sm" variant="outline" disabled={saving} onClick={() => dirty.forEach(([, f]) => f.discard?.())}>
					{m.SR_UNSAVED_DISCARD}
				</Button>
				<Button
					size="sm"
					disabled={saving}
					onClick={() => {
						for (const [, f] of dirty) void f.save?.();
					}}
				>
					{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
					{saving ? m.SR_UNSAVED_SAVING : m.SR_UNSAVED_SAVE}
				</Button>
			</div>
		</div>
	);
}

/** A section's sub-tabs, styled as the Edge WAF section's. */
export function SettingsSubTabs<T extends string>({ label, tabs, labels, active, onSelect }: { label: string; tabs: readonly T[]; labels: Record<T, string>; active: T; onSelect: (tab: T) => void }) {
	return (
		<div role="tablist" aria-label={label} className="flex max-w-full flex-wrap gap-1 self-start rounded-lg bg-bg-secondary p-1">
			{tabs.map((t) => (
				<button
					key={t}
					type="button"
					role="tab"
					aria-selected={active === t}
					onClick={() => onSelect(t)}
					className={`rounded-md px-3 py-1.5 text-sm font-medium ${active === t ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}
				>
					{labels[t]}
				</button>
			))}
		</div>
	);
}
