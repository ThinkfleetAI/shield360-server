"use client";

/**
 * SHIELD: attack map — Security → Live → Attack map. Where the last hour's
 * attacks on this environment's apps came from: tiles, a world map with arcs
 * from each attacking country to "your apps", the countries, rules and paths,
 * the newest flagged requests and the most active networks. Every network
 * opens Security → Investigate. Polls every 30 s while the tab is visible.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { AM_POLL_MS, abuseIpdbHref, type AttackMap, type CountryRow, type Ranked } from "@/lib/security/attack-map/shared";
import { WORLD_COUNTRIES, WORLD_POINTS, WORLD_VIEWBOX } from "@/lib/security/attack-map/world";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { formatDateTime } from "@/utils/date";
import { actorHref } from "./live-panel";

export const ATTACK_MAP_API = "/api/security/live/attack-map";
const HOME_KEY = "shield360.attackMap.home";
const MAX_ARCS = 40;

const fmt = (n: number) => Number(n ?? 0).toLocaleString("en-US");

let regionNames: Intl.DisplayNames | null = null;
/** "Germany" for "DE"; the code itself when the browser has no name for it. */
export function countryName(code: string): string {
	if (!code) return getMessage().AM_UNKNOWN_COUNTRY;
	try {
		regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
		return regionNames.of(code) ?? code;
	} catch {
		return code;
	}
}
/** The flag emoji of an alpha-2 code, or "". */
export const flagOf = (code: string) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "");

const CENTERS: Record<string, readonly [number, number]> = (() => {
	const out: Record<string, readonly [number, number]> = { ...WORLD_POINTS };
	for (const c of WORLD_COUNTRIES) if (c.code) out[c.code] = c.c;
	return out;
})();
const HOME_CHOICES = WORLD_COUNTRIES.filter((c) => c.code).map((c) => c.code);

/** The browser's region ("en-US" -> "US") when the map knows it, else the United States. */
function defaultHome(): string {
	try {
		const region = new Intl.Locale(navigator.language).maximize().region ?? "";
		if (CENTERS[region]) return region;
	} catch {
		// fall through
	}
	return "US";
}

type State = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; data: AttackMap };

function useAttackMap(): State & { retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<State>({ status: "loading" });
	const [nonce, setNonce] = useState(0);
	useEffect(() => {
		let gone = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const load = async () => {
			if (document.visibilityState === "hidden") {
				timer = setTimeout(load, AM_POLL_MS);
				return;
			}
			try {
				const response = await fetch(ATTACK_MAP_API, { method: "GET", headers: getRequestHeaders() });
				const body = (await response.json().catch(() => ({}))) as { data?: AttackMap; err?: string };
				if (gone) return;
				if (!response.ok || !body.data) throw new Error(body.err || m.AM_LOAD_FAILED);
				setState({ status: "ready", data: body.data });
			} catch (err) {
				if (gone) return;
				// Keep showing the last map when a refresh fails.
				setState((prev) => (prev.status === "ready" ? prev : { status: "error", error: err instanceof Error && err.message ? err.message : m.AM_LOAD_FAILED }));
			}
			if (!gone) timer = setTimeout(load, AM_POLL_MS);
		};
		setState({ status: "loading" });
		load();
		return () => {
			gone = true;
			if (timer) clearTimeout(timer);
		};
	}, [nonce, m]);
	const retry = useCallback(() => setNonce((n) => n + 1), []);
	return { ...state, retry };
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone: "red" | "amber" | "blue" | "neutral" }) {
	return (
		<div className="rounded-xl bg-[#0d1328] p-3 ring-1 ring-white/10" title={hint}>
			<p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
			<p className={cx("mt-1 font-mono text-2xl font-semibold tabular-nums", tone === "red" ? "text-rose-400" : tone === "amber" ? "text-amber-300" : tone === "blue" ? "text-sky-300" : "text-slate-100")}>
				{value}
			</p>
			<p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">{hint}</p>
		</div>
	);
}

function Panel({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
	return (
		<section className={cx("flex min-w-0 flex-col rounded-xl bg-[#0d1328] p-3 ring-1 ring-white/10", className)}>
			<h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</h3>
			{children}
		</section>
	);
}

function Bars({ rows, label, onPick, picked }: { rows: { key: string; name: React.ReactNode; flagged: number; blocked: number }[]; label: string; onPick?: (key: string) => void; picked?: string | null }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-xs text-slate-500">{m.AM_NONE}</p>;
	const max = Math.max(...rows.map((r) => r.flagged), 1);
	return (
		<ul className="flex flex-col gap-1.5" aria-label={label}>
			{rows.map((r) => {
				const inner = (
					<>
						<span className="flex min-w-0 items-center justify-between gap-2 text-xs">
							<span className="truncate text-slate-200">{r.name}</span>
							<span className="shrink-0 font-mono tabular-nums text-slate-300">{fmt(r.flagged)}</span>
						</span>
						<span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-white/5" aria-hidden>
							<span className="block h-full rounded-full bg-gradient-to-r from-rose-500 to-sky-400" style={{ width: `${Math.max(3, (r.flagged / max) * 100)}%` }} />
						</span>
					</>
				);
				return (
					<li key={r.key} title={m.AM_FLAGGED_COUNT(r.flagged, r.blocked)}>
						{onPick ? (
							<button type="button" onClick={() => onPick(r.key)} aria-pressed={picked === r.key} className={cx("block w-full rounded-md px-1 py-0.5 text-left hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-sky-400", picked === r.key && "bg-white/10")}>
								{inner}
							</button>
						) : (
							<div className="px-1 py-0.5">{inner}</div>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** An arc from a country to home, bowed upward by its length. */
function arcPath(from: readonly [number, number], to: readonly [number, number]): string {
	const [x1, y1] = from;
	const [x2, y2] = to;
	const dist = Math.hypot(x2 - x1, y2 - y1);
	const cx_ = (x1 + x2) / 2;
	// Bowed up by its length, but never off the top of the map.
	const cy_ = Math.max(6, Math.min(y1, y2) - dist * 0.3);
	return `M${x1} ${y1} Q${cx_.toFixed(1)} ${cy_.toFixed(1)} ${x2} ${y2}`;
}

function WorldMap({ countries, home, picked, onPick }: { countries: CountryRow[]; home: string; picked: string | null; onPick: (code: string | null) => void }) {
	const m = getMessage();
	const byCode = useMemo(() => new Map(countries.map((c) => [c.country, c])), [countries]);
	const maxFlagged = Math.max(1, ...countries.map((c) => c.flagged));
	const homeAt = CENTERS[home] ?? CENTERS.US;
	const arcs = countries.filter((c) => c.flagged > 0 && c.country && CENTERS[c.country]).slice(0, MAX_ARCS);
	const heat = (flagged: number) => (flagged > 0 ? 0.35 + 0.65 * (Math.log1p(flagged) / Math.log1p(maxFlagged)) : 0);

	return (
		<svg viewBox={`0 0 ${WORLD_VIEWBOX.width} ${WORLD_VIEWBOX.height}`} role="img" aria-label={m.AM_MAP_LABEL} className="block h-auto w-full">
			<defs>
				<pattern id="am-grid" width="20" height="20" patternUnits="userSpaceOnUse">
					<path d="M20 0H0V20" fill="none" stroke="rgba(56,189,248,0.06)" strokeWidth="0.6" />
				</pattern>
				<radialGradient id="am-glow">
					<stop offset="0%" stopColor="#22d3ee" stopOpacity="0.9" />
					<stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
				</radialGradient>
			</defs>
			<style>{`
				.am-pulse{transform-box:fill-box;transform-origin:center;animation:am-pulse 2s ease-out infinite}
				@keyframes am-pulse{0%{transform:scale(.4);opacity:.9}100%{transform:scale(2.4);opacity:0}}
				.am-tracer{stroke-dasharray:4 96;stroke-dashoffset:100;animation:am-tracer-move var(--dur,2s) linear var(--delay,0s) infinite}
				@keyframes am-tracer-move{0%{stroke-dashoffset:100;opacity:0}5%{opacity:1}80%{opacity:0.85}100%{stroke-dashoffset:4;opacity:0}}
				.am-src-pulse{animation:am-src-ping 2.5s ease-out infinite}
				@keyframes am-src-ping{0%{r:3;opacity:0.7}100%{r:14;opacity:0}}
				@media (prefers-reduced-motion: reduce){.am-pulse,.am-tracer,.am-src-pulse{animation:none}}
			`}</style>
			<rect width={WORLD_VIEWBOX.width} height={WORLD_VIEWBOX.height} fill="url(#am-grid)" />
			<g>
				{WORLD_COUNTRIES.map((c, i) => {
					const row = c.code ? byCode.get(c.code) : undefined;
					const h = row ? heat(row.flagged) : 0;
					const isPicked = picked !== null && c.code === picked;
					return (
						<path
							key={`${c.code || c.name}-${i}`}
							d={c.d}
							fill={h > 0 ? `rgba(244,63,94,${h.toFixed(2)})` : row ? "#2b3a7a" : "#1e2a5e"}
							stroke={isPicked ? "#f8fafc" : "#0b1022"}
							strokeWidth={isPicked ? 1.4 : 0.5}
							className={row && c.code ? "cursor-pointer" : undefined}
							onClick={row && c.code ? () => onPick(isPicked ? null : c.code) : undefined}
						>
							<title>{row ? m.AM_COUNTRY_TITLE(countryName(c.code), row.flagged, row.blocked, row.attackers) : c.name}</title>
						</path>
					);
				})}
			</g>
			<g fill="none">
				{arcs.map((c) => {
					const isHome = c.country === home;
					const center = CENTERS[c.country];
					const from: readonly [number, number] = isHome ? [homeAt[0] + 70, homeAt[1] - 40] as const : center;
					const mostlyBlocked = c.blocked * 2 >= c.flagged;
					const w = 0.8 + 2.4 * (Math.log1p(c.flagged) / Math.log1p(maxFlagged));
					const dim = picked !== null && picked !== c.country;
					const color = mostlyBlocked ? "#fb7185" : "#fbbf24";
					const colorDim = mostlyBlocked ? "rgba(244,63,94,0.12)" : "rgba(251,191,36,0.12)";
					const n = Math.min(5, Math.max(2, Math.ceil(Math.log1p(c.flagged) * 1.5)));
					return (
						<g key={c.country} opacity={dim ? 0.15 : 1}>
							<path d={arcPath(from, homeAt)} stroke={colorDim} strokeWidth={w + 2} />
							{Array.from({ length: n }, (_, i) => (
								<path
									key={i}
									d={arcPath(from, homeAt)}
									pathLength={100}
									stroke={color}
									strokeWidth={2}
									strokeLinecap="round"
									className="am-tracer"
									style={{ "--dur": `${1.5 + (i % 3) * 0.3}s`, "--delay": `${(i * 8) / n}s` } as React.CSSProperties}
								/>
							))}
							{!isHome && <circle cx={from[0]} cy={from[1]} r={2.5 + w * 0.5} fill={color} opacity={0.9} />}
							{!isHome && <circle cx={from[0]} cy={from[1]} r={3} fill="none" stroke={color} strokeWidth={0.8} className="am-src-pulse" />}
						</g>
					);
				})}
			</g>
			<g>
				<circle cx={homeAt[0]} cy={homeAt[1]} r="14" fill="url(#am-glow)" className="am-pulse" />
				<circle cx={homeAt[0]} cy={homeAt[1]} r="4.5" fill="#22d3ee" stroke="#ecfeff" strokeWidth="1.2">
					<title>{m.AM_HOME_LABEL}</title>
				</circle>
			</g>
		</svg>
	);
}

function Legend() {
	const m = getMessage();
	const dot = (color: string, label: string) => (
		<span className="inline-flex items-center gap-1.5">
			<span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden />
			{label}
		</span>
	);
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-full bg-black/40 px-3 py-1 text-[11px] text-slate-300 ring-1 ring-white/10">
			{dot("#22d3ee", m.AM_LEGEND_HOME)}
			{dot("#f43f5e", m.AM_LEGEND_BLOCKED)}
			{dot("#f59e0b", m.AM_LEGEND_FLAGGED)}
		</div>
	);
}

const CountryLabel = ({ code }: { code: string }) => (
	<span className="inline-flex min-w-0 items-center gap-1.5">
		{flagOf(code) ? <span aria-hidden>{flagOf(code)}</span> : null}
		<span className="truncate">{countryName(code)}</span>
	</span>
);

export default function AttackMapView() {
	const m = getMessage();
	const state = useAttackMap();
	const [home, setHome] = useState<string>("US");
	const [picked, setPicked] = useState<string | null>(null);
	useEffect(() => {
		const saved = window.localStorage.getItem(HOME_KEY);
		setHome(saved && CENTERS[saved] ? saved : defaultHome());
	}, []);
	const chooseHome = (code: string) => {
		if (!CENTERS[code]) return;
		setHome(code);
		window.localStorage.setItem(HOME_KEY, code);
	};
	const homeOptions = useMemo(() => [...HOME_CHOICES].sort((a, b) => countryName(a).localeCompare(countryName(b))), []);

	if (state.status === "loading") {
		return (
			<p role="status" className="text-xs text-tertiary">
				{m.AM_LOADING}
			</p>
		);
	}
	if (state.status === "error") {
		return (
			<div role="alert" className="flex items-center gap-2">
				<p className="text-xs text-error-primary">{state.error}</p>
				<Button size="xs" color="secondary" onPress={state.retry}>
					{m.AM_RETRY}
				</Button>
			</div>
		);
	}
	const d = state.data;
	const noTraffic = d.totals.requests === 0 && d.failed.length === 0;
	const inPicked = <T extends { country: string }>(rows: T[]) => (picked ? rows.filter((r) => r.country === picked) : rows);
	const ranked = (rows: Ranked[]) => rows.map((r) => ({ key: r.name, name: <span className="font-mono">{r.name}</span>, flagged: r.flagged, blocked: r.blocked }));
	const attackers = inPicked(d.attackers);
	const feed = inPicked(d.feed);

	return (
		<div className="flex flex-col gap-3 rounded-2xl bg-[#070b1a] p-3 text-slate-200 ring-1 ring-white/10 lg:p-4">
			<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
				<Tile label={m.AM_TILE_BLOCKED_HOUR} value={fmt(d.totals.blocked)} hint={m.AM_TILE_BLOCKED_HOUR_HINT} tone="red" />
				<Tile label={m.AM_TILE_ATTACKERS} value={fmt(d.totals.attackers)} hint={m.AM_TILE_ATTACKERS_HINT} tone="blue" />
				<Tile
					label={m.AM_TILE_BLOCKED_DAY}
					value={d.totals.dayBlocked === null ? m.AM_UNKNOWN : fmt(d.totals.dayBlocked)}
					hint={d.totals.dayFlagged === null ? m.AM_PARTIAL : m.AM_TILE_BLOCKED_DAY_HINT(d.totals.dayFlagged)}
					tone="red"
				/>
				<Tile label={m.AM_TILE_NOT_BLOCKED} value={fmt(d.totals.notBlocked)} hint={m.AM_TILE_NOT_BLOCKED_HINT} tone={d.totals.notBlocked > 0 ? "amber" : "neutral"} />
			</div>

			{d.failed.length ? <p className="text-xs text-amber-300">{m.AM_PARTIAL}</p> : null}

			<section className="relative overflow-hidden rounded-xl bg-[#0a1030] ring-1 ring-sky-500/20">
				<WorldMap countries={d.countries} home={home} picked={picked} onPick={setPicked} />
				<div className="absolute left-3 top-3 flex flex-col gap-1 rounded-lg bg-black/50 px-3 py-2 font-mono text-[11px] ring-1 ring-white/10">
					<span>
						<span className="text-rose-400">{fmt(d.countries.filter((c) => c.flagged > 0 && c.country).length)}</span> {m.AM_COUNTRIES_TITLE.toLowerCase()}
					</span>
					<span>
						<span className="text-rose-400">{fmt(d.totals.flagged)}</span> {m.AM_COL_FLAGGED.toLowerCase()} · <span className="text-rose-400">{fmt(d.totals.blocked)}</span> {m.AM_COL_BLOCKED.toLowerCase()}
					</span>
				</div>
				<label className="absolute right-3 top-3 flex items-center gap-2 rounded-lg bg-black/50 px-2 py-1 text-[11px] text-slate-300 ring-1 ring-white/10" title={m.AM_HOME_HINT}>
					{m.AM_HOME_PICK}
					<select value={home} onChange={(e) => chooseHome(e.target.value)} className="rounded bg-[#0d1328] px-1 py-0.5 text-slate-100 ring-1 ring-white/10">
						{homeOptions.map((code) => (
							<option key={code} value={code}>
								{countryName(code)}
							</option>
						))}
					</select>
				</label>
				<div className="absolute bottom-3 left-3">
					<Legend />
				</div>
				{noTraffic || d.totals.flagged === 0 ? (
					<div className="absolute inset-0 flex items-center justify-center p-6">
						<div className="max-w-md rounded-xl bg-black/70 p-4 text-center ring-1 ring-white/10">
							<p className="text-sm font-semibold text-slate-100">{noTraffic ? m.AM_EMPTY_TITLE : m.AM_QUIET}</p>
							{noTraffic ? <p className="mt-1 text-xs text-slate-400">{m.AM_EMPTY_BODY}</p> : null}
						</div>
					</div>
				) : null}
			</section>

			{picked ? (
				<div className="flex items-center gap-2 text-xs text-slate-300">
					<span>{m.AM_SHOWING_COUNTRY(countryName(picked))}</span>
					<Button size="xs" color="secondary" onPress={() => setPicked(null)}>
						{m.AM_SHOW_ALL}
					</Button>
				</div>
			) : null}

			<div className="grid gap-3 lg:grid-cols-3">
				<Panel title={m.AM_COUNTRIES_TITLE}>
					<Bars
						label={m.AM_COUNTRIES_TITLE}
						rows={d.countries
							.filter((c) => c.flagged > 0)
							.slice(0, 10)
							.map((c) => ({ key: c.country, name: <CountryLabel code={c.country} />, flagged: c.flagged, blocked: c.blocked }))}
						onPick={(code) => setPicked((p) => (p === code || !code ? null : code))}
						picked={picked}
					/>
				</Panel>
				<Panel title={m.AM_RULES_TITLE}>
					<Bars label={m.AM_RULES_TITLE} rows={ranked(d.rules)} />
				</Panel>
				<Panel title={m.AM_PATHS_TITLE}>
					<Bars label={m.AM_PATHS_TITLE} rows={ranked(d.paths)} />
				</Panel>
			</div>

			<div className="grid gap-3 lg:grid-cols-5">
				<Panel title={m.AM_ATTACKERS_TITLE} className="lg:col-span-3">
					{attackers.length ? (
						<div className="overflow-x-auto">
							<table className="w-full text-left text-xs">
								<thead className="text-[10px] uppercase tracking-wider text-slate-500">
									<tr>
										<th className="py-1 pr-2 font-medium">{m.AM_COL_NETWORK}</th>
										<th className="py-1 pr-2 font-medium">{m.AM_COL_WHERE}</th>
										<th className="py-1 pr-2 font-medium">{m.AM_COL_OWNER}</th>
										<th className="py-1 pr-2 text-right font-medium">{m.AM_COL_FLAGGED}</th>
										<th className="py-1 pr-2 text-right font-medium">{m.AM_COL_BLOCKED}</th>
										<th className="py-1 font-medium">{m.AM_COL_CHECK}</th>
									</tr>
								</thead>
								<tbody>
									{attackers.map((a) => {
										const abuse = abuseIpdbHref(a.client);
										return (
											<tr key={a.client} className="border-t border-white/5">
												<td className="py-1.5 pr-2 font-mono">
													<Link href={actorHref(a.isNetwork ? "network" : "ip", a.client)} className="text-sky-300 hover:underline" title={m.AM_INVESTIGATE(a.client)}>
														{a.client}
													</Link>
												</td>
												<td className="max-w-[10rem] py-1.5 pr-2">
													<CountryLabel code={a.country} />
												</td>
												<td className="max-w-[14rem] truncate py-1.5 pr-2 text-slate-400">{a.org || (a.asn ? `AS${a.asn}` : m.AM_UNKNOWN)}</td>
												<td className="py-1.5 pr-2 text-right font-mono tabular-nums">{fmt(a.flagged)}</td>
												<td className="py-1.5 pr-2 text-right font-mono tabular-nums text-rose-300">{fmt(a.blocked)}</td>
												<td className="py-1.5">
													{abuse ? (
														<a href={abuse} target="_blank" rel="noopener noreferrer" className="text-sky-300 hover:underline" title={m.AM_ABUSEIPDB_HINT(a.client)}>
															{m.AM_ABUSEIPDB}
														</a>
													) : (
														<span className="text-slate-600">{m.AM_UNKNOWN}</span>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					) : (
						<p className="text-xs text-slate-500">{m.AM_NONE}</p>
					)}
				</Panel>
				<Panel title={m.AM_FEED_TITLE} className="lg:col-span-2">
					{feed.length ? (
						<ol className="flex max-h-80 flex-col gap-1 overflow-y-auto pr-1 text-xs" aria-live="polite">
							{feed.map((f, i) => (
								<li key={`${f.at}-${f.client}-${i}`} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-white/5">
									<span className="w-14 shrink-0 font-mono text-[11px] text-slate-500">{f.at ? formatDateTime(f.at, { timeStyle: "medium" }) : m.AM_UNKNOWN}</span>
									<span className={cx("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase", f.blocked ? "bg-rose-500/20 text-rose-300" : "bg-amber-500/20 text-amber-200")}>
										{f.blocked ? m.AM_FEED_BLOCKED : m.AM_FEED_FLAGGED}
									</span>
									<span className="min-w-0 flex-1 truncate" title={`${f.method} ${f.path} · ${f.rule}`}>
										<span className="font-mono text-slate-300">
											{f.method} {f.path}
										</span>{" "}
										<span className="text-slate-500">· {f.rule}</span>
									</span>
									<span className="shrink-0 text-[11px] text-slate-400" title={countryName(f.country)}>
										{flagOf(f.country) || f.country}
									</span>
								</li>
							))}
						</ol>
					) : (
						<p className="text-xs text-slate-500">{m.AM_NONE}</p>
					)}
				</Panel>
			</div>
			<p className="text-[11px] text-slate-500">{m.AM_UPDATED(d.cachedSeconds)}</p>
		</div>
	);
}
