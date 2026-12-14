"use client";

// SHIELD: APM — the Services list (a tab of the Telemetry hub). Every service
// that sent requests in the range, with requests per second, error rate, p50,
// p95 and p99 latency, Apdex and when it was last seen; sortable, searchable,
// and each row opens the app's Performance tab.

import { sdkSetupPage } from "@/lib/apm/ebpf-map";
import { docsPageUrl } from "@/constants/documentation-links";
import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Loader2, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import {
  LIST_RANGES,
  type ApmRange,
  type ServiceRow,
  type ServicesOverview,
} from "@/lib/apm/shared";
import RangePicker from "./range-picker";
import ServiceMap from "./service-map";
import { useApm } from "./use-apm";
import {
  apdexTone,
  errorTone,
  fmtAgo,
  fmtCount,
  fmtMs,
  fmtPct,
  fmtRate,
} from "./format";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
// SHIELD: cost behind everything — each service's cost, read once for the list after it renders.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";

export type SortKey =
  | "service"
  | "perSecond"
  | "errorRate"
  | "p50"
  | "p95"
  | "p99"
  | "apdex"
  | "lastSeen";

export function sortServices(
  rows: ServiceRow[],
  key: SortKey,
  desc: boolean,
): ServiceRow[] {
  const val = (r: ServiceRow): number | string =>
    key === "service" ? r.service.toLowerCase() : (r[key] ?? -1);
  return [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const c = x < y ? -1 : x > y ? 1 : 0;
    return desc ? -c : c;
  });
}

export default function ServicesPage() {
  const m = getMessage();
  const [range, setRange] = useState<ApmRange>("1h");
  // SHIELD: APM — the service map, beside the list.
  const [view, setView] = useState<"list" | "map">("list");
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "perSecond",
    desc: true,
  });
  const { data, error, loading, retry } = useApm<ServicesOverview>(
    view === "list" ? `/api/telemetry/services?range=${range}` : null,
  );

  const costUrl = useMemo(() => {
    const ids = Array.from(new Set((data?.services || []).map((r) => r.service).filter(Boolean)));
    return view === "list" && data && ids.length
      ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "service", ids, range: data.range })}`
      : null;
  }, [data, view]);
  const costs = useEntityCosts(costUrl);

  const rows = useMemo(() => {
    const needle = find.trim().toLowerCase();
    const list = (data?.services || []).filter(
      (r) =>
        !needle ||
        r.service.toLowerCase().includes(needle) ||
        r.environment.toLowerCase().includes(needle),
    );
    return sortServices(list, sort.key, sort.desc);
  }, [data, find, sort]);

  const columns: { key: SortKey; label: string; align?: "right" }[] = [
    { key: "service", label: m.APM_COL_SERVICE },
    { key: "perSecond", label: m.APM_COL_RATE, align: "right" },
    { key: "errorRate", label: m.APM_COL_ERRORS, align: "right" },
    { key: "p50", label: m.APM_COL_P50, align: "right" },
    { key: "p95", label: m.APM_COL_P95, align: "right" },
    { key: "p99", label: m.APM_COL_P99, align: "right" },
    { key: "apdex", label: m.APM_COL_APDEX, align: "right" },
    { key: "lastSeen", label: m.APM_COL_LAST_SEEN, align: "right" },
  ];

  return (
    <section className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-base font-semibold text-stone-900 dark:text-stone-100">
            {m.APM_SERVICES_TITLE}
          </h1>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {m.APM_SERVICES_DESCRIPTION}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={m.APM_VIEW_LABEL}
            className="inline-flex rounded-md border border-stone-200 dark:border-stone-700"
          >
            {(["list", "map"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${view === v ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
              >
                {v === "list" ? m.APM_VIEW_LIST : m.APM_VIEW_MAP}
              </button>
            ))}
          </div>
          {view === "list" ? (
            <>
              <div className="relative w-56">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400"
                  aria-hidden
                />
                <Input
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  placeholder={m.APM_SEARCH}
                  aria-label={m.APM_SEARCH}
                  className="h-8 pl-7 text-xs"
                />
              </div>
              <RangePicker
                value={range}
                options={LIST_RANGES}
                onChange={setRange}
              />
            </>
          ) : null}
        </div>
      </div>

      {view === "map" ? <ServiceMap /> : null}

      {view === "map" ? null : error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            {m.APM_RETRY}
          </Button>
        </div>
      ) : loading && !data ? (
        <div
          role="status"
          className="flex items-center justify-center gap-2 py-12 text-sm text-stone-500 dark:text-stone-400"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          {m.CHART_LOADING}
        </div>
      ) : !data?.services.length ? (
        <p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
          {m.APM_EMPTY}
        </p>
      ) : (
        <div
          className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-70" : ""}`}
          aria-busy={loading}
        >
          <table className="w-full text-sm">
            <thead className="bg-stone-50 dark:bg-stone-900">
              <tr>
                {columns.map((c) => {
                  const active = sort.key === c.key;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      aria-sort={
                        active
                          ? sort.desc
                            ? "descending"
                            : "ascending"
                          : "none"
                      }
                      className={`px-3 py-2 text-xs font-medium text-stone-500 dark:text-stone-400 ${c.align === "right" ? "text-right" : "text-left"}`}
                    >
                      <button
                        type="button"
                        title={m.APM_SORT_BY(c.label)}
                        onClick={() =>
                          setSort((s) => ({
                            key: c.key,
                            desc:
                              s.key === c.key ? !s.desc : c.key !== "service",
                          }))
                        }
                        className="inline-flex items-center gap-1 hover:text-stone-900 dark:hover:text-stone-100"
                      >
                        {c.label}
                        {active ? (
                          sort.desc ? (
                            <ArrowDown className="h-3 w-3" aria-hidden />
                          ) : (
                            <ArrowUp className="h-3 w-3" aria-hidden />
                          )
                        ) : null}
                      </button>
                    </th>
                  );
                })}
                <th
                  scope="col"
                  title={m.COST_COLUMN_TITLE(m.COST_RANGE(range))}
                  className="px-3 py-2 text-right text-xs font-medium text-stone-500 dark:text-stone-400"
                >
                  {m.COST_COLUMN}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((r) => (
                  <tr
                    key={`${r.service}|${r.environment}|${r.agentKey}`}
                    className="border-t border-stone-100 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900/60"
                  >
                    <td className="px-3 py-2">
                      <Link
                        href={appTracesHref(r.service)}
                        title={m.APM_OPEN_APP_TRACES(r.service)}
                        className="font-medium text-stone-900 hover:underline dark:text-stone-100"
                      >
                        {r.service}
                      </Link>
                      <span className="ml-2 rounded-sm bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                        {r.environment}
                      </span>
                      {/* SHIELD: eBPF request telemetry — requests OBI traced, no SDK. */}
                      {r.telemetrySource === "ebpf" || r.telemetrySource === "both" ? (
                        <span
                          className="ml-1 rounded-sm border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:border-violet-900 dark:bg-violet-950/50 dark:text-violet-300"
                          title={r.telemetrySource === "ebpf" ? m.APM_EBPF_TITLE : m.APM_EBPF_BOTH_TITLE}
                        >
                          {m.APM_EBPF_BADGE}
                        </span>
                      ) : null}
                      {r.telemetrySource === "ebpf" ? (
                        <a
                          href={docsPageUrl(sdkSetupPage(r.runtime))}
                          target="_blank"
                          rel="noreferrer"
                          className="ml-2 text-[11px] font-medium text-sky-700 hover:underline dark:text-sky-400"
                        >
                          {m.APM_UPGRADE_SDK}
                        </a>
                      ) : null}
                      <div className="text-[11px] text-stone-500 dark:text-stone-400">
                        {fmtCount(r.requests)}{" "}
                        {m.APM_COL_REQUESTS.toLowerCase()}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {fmtRate(r.perSecond)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right tabular-nums ${errorTone(r.errorRate)}`}
                    >
                      {fmtPct(r.errorRate, 2)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {fmtMs(r.p50)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {fmtMs(r.p95)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {fmtMs(r.p99)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span
                        title={m.APM_APDEX_HINT}
                        className={`rounded-sm px-1.5 py-0.5 text-xs font-medium tabular-nums ${apdexTone(r.apdex)}`}
                      >
                        {r.apdex == null ? "—" : r.apdex.toFixed(2)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right text-xs text-stone-500 dark:text-stone-400">
                      {fmtAgo(r.lastSeen)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <CostCell
                        state={costs.state}
                        cost={costs.report?.costs?.[r.service]}
                        window={costs.report?.window}
                      />
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={columns.length + 1}
                    className="px-3 py-6 text-center text-sm text-stone-500 dark:text-stone-400"
                  >
                    {m.APM_NO_MATCH}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
