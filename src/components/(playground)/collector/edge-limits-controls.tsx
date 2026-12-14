"use client";

// SHIELD: per-route request limits (cli/internal/edge/request_limits.go) — a
// route's body, header, query, JSON, multipart, decompression and slow-body
// limits, each not set (the instance's file), off, monitor or block, in the
// Edge WAF settings (lib/platform/edge/request-limits.ts checks them as Edge
// does; the settings route checks them again).

import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import {
	EDGE_LIMIT_BOUNDS,
	EDGE_LIMIT_KEYS,
	EDGE_LIMIT_MODES,
	EDGE_LIMIT_SAFE_DEFAULTS,
	type EdgeLimitKey,
	type EdgeLimitMode,
	type EdgeLimits,
	type EdgeRouteLimits,
	withRouteLimits,
} from "@/lib/platform/edge/request-limits";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-8 w-full rounded-md border border-stone-200 bg-transparent px-2 text-xs dark:border-stone-800";

function RouteLimits({ id, route, value, onChange, disabled }: { id: string; route: string; value: EdgeRouteLimits; onChange: (v: EdgeRouteLimits) => void; disabled: boolean }) {
	const m = getMessage();
	const set = (key: EdgeLimitKey, patch: { value?: number; mode?: EdgeLimitMode | null }) => {
		const next = { ...value };
		if (patch.mode === null) delete next[key];
		else next[key] = { value: patch.value ?? value[key]?.value ?? EDGE_LIMIT_SAFE_DEFAULTS[key], mode: patch.mode ?? value[key]?.mode ?? "monitor" };
		onChange(next);
	};
	const count = Object.values(value).filter((l) => l && l.mode !== "off").length;
	return (
		<details className="rounded-md border border-stone-200 dark:border-stone-800" open={count > 0}>
			<summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2">
				<span className="font-mono text-xs">{route === "*" ? m.EDGE_LIMITS_ALL_ROUTES : route}</span>
				<span className={MUTED}>{m.EDGE_LIMITS_ON_COUNT(count)}</span>
			</summary>
			<div className="grid gap-2 border-t border-stone-200 p-3 sm:grid-cols-2 lg:grid-cols-3 dark:border-stone-800">
				{EDGE_LIMIT_KEYS.map((key) => {
					const l = value[key];
					const b = EDGE_LIMIT_BOUNDS[key];
					const fieldId = `${id}-${key}`;
					return (
						<div key={key} className="space-y-1">
							<label htmlFor={`${fieldId}-mode`} className="text-xs font-medium">
								{m.EDGE_LIMIT_LABELS[key]}
							</label>
							<div className="flex gap-1">
								<select
									id={`${fieldId}-mode`}
									className={SELECT}
									disabled={disabled}
									value={l?.mode ?? ""}
									onChange={(e) => set(key, { mode: e.target.value === "" ? null : (e.target.value as EdgeLimitMode) })}
								>
									<option value="">{m.EDGE_LIMIT_NOT_SET}</option>
									{EDGE_LIMIT_MODES.map((mode) => (
										<option key={mode} value={mode}>
											{m.EDGE_LIMIT_MODE_LABELS[mode]}
										</option>
									))}
								</select>
								<Input
									id={`${fieldId}-value`}
									aria-label={m.EDGE_LIMIT_VALUE_ARIA(m.EDGE_LIMIT_LABELS[key], m.EDGE_LIMIT_UNITS[b.unit])}
									type="number"
									inputMode="numeric"
									min={b.min}
									max={b.max}
									className="h-8 w-32 text-xs"
									disabled={disabled || !l}
									value={l ? String(l.value) : ""}
									placeholder={String(EDGE_LIMIT_SAFE_DEFAULTS[key])}
									onChange={(e) => {
										const n = Number(e.target.value);
										if (Number.isInteger(n)) set(key, { value: n });
									}}
								/>
							</div>
							<p className={MUTED}>{m.EDGE_LIMIT_RANGE(b.min, b.max, m.EDGE_LIMIT_UNITS[b.unit])}</p>
						</div>
					);
				})}
			</div>
		</details>
	);
}

/** Every route's limits: "*" (every app route) first, then each named route. */
export default function EdgeLimitsControls({ limits, routes, onChange, disabled }: { limits: EdgeLimits | undefined; routes: string[]; onChange: (v: EdgeLimits | undefined) => void; disabled: boolean }) {
	const m = getMessage();
	const names = Array.from(new Set(["*", ...routes, ...Object.keys(limits ?? {})]));
	return (
		<section className="space-y-2" aria-describedby="edge-limits-hint">
			<h3 className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_LIMITS_TITLE}</h3>
			<p id="edge-limits-hint" className={MUTED}>
				{m.EDGE_LIMITS_HINT}
			</p>
			{names.map((route) => (
				<RouteLimits
					key={route}
					id={`edge-limits-${route === "*" ? "all" : route}`}
					route={route}
					value={limits?.[route] ?? {}}
					disabled={disabled}
					onChange={(v) => onChange(withRouteLimits(limits, route, v))}
				/>
			))}
		</section>
	);
}
