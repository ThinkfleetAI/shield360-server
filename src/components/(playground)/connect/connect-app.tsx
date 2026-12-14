"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  KeyRound,
  Loader2,
} from "lucide-react";
import ConnectNoCode, {
  type NoCodeChoices,
} from "@/components/(playground)/connect/connect-no-code";
import CodeBlock from "@/components/common/code-block";
import { relativeTime } from "@/components/(playground)/agents/connection-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import type { ConnectStatus } from "@/lib/platform/connect/status";
import {
  AVAILABLE_RUNTIMES,
  CONNECT_RUNTIMES,
  CONNECT_TARGETS,
  connectSnippets,
  type ConnectRuntime,
  type ConnectTarget,
} from "@/lib/platform/connect/snippets";
import {
  NO_CODE_DOCS_URL,
  noCodeChecks,
  noCodeIssue,
} from "@/lib/platform/connect/no-code";
import { isValidAppName } from "@/lib/security/app-identity";
import { cn } from "@/lib/utils";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";

// SHIELD: Connect an app — name the app, pick its runtime and where it runs,
// create a key bound to this project's environment, paste the configuration,
// and watch the live check turn green. The key is shown once, here, inside the
// configuration; it is never stored by the page.

const SIGNALS = ["traces", "logs", "heartbeat", "rasp"] as const;
const POLL_WAITING_MS = 5_000;
const POLL_CONNECTED_MS = 30_000;
/** How long the live check waits before it lists what to check. */
const CHECKS_AFTER_MS = 60_000;
const MODES = ["no-code", "sdk"] as const;
type ConnectMode = (typeof MODES)[number];

function Step({
  n,
  title,
  children,
}: {
  n: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="rounded-lg border border-stone-200 p-4 dark:border-stone-800"
      aria-labelledby={`connect-step-${n}`}
    >
      <h2
        id={`connect-step-${n}`}
        className="mb-3 flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100"
      >
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-stone-900 text-[11px] text-white dark:bg-stone-100 dark:text-stone-900">
          {n}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Choice({
  selected,
  disabled,
  onClick,
  children,
  title,
}: {
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
        selected
          ? "border-primary bg-primary/10 text-primary"
          : "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800",
        disabled && "cursor-not-allowed opacity-60 hover:bg-transparent",
      )}
    >
      {children}
    </button>
  );
}

/** Polls the live check while the page is open: every 5 seconds until something arrives, then every 30. */
function useLiveCheck(app: string | null) {
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const connected = !!status && SIGNALS.some((s) => status[s]);
  useEffect(() => {
    setStatus(null);
    setFailed(false);
  }, [app]);
  useEffect(() => {
    if (!app) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let next = POLL_WAITING_MS;
      try {
        const response = await fetch("/api/connect/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ app }),
        });
        const body = (await response.json().catch(() => ({}))) as {
          data?: ConnectStatus;
        };
        if (cancelled) return;
        if (!response.ok || !body.data) {
          setFailed(true);
        } else {
          setFailed(false);
          setStatus(body.data);
          if (SIGNALS.some((s) => body.data![s])) next = POLL_CONNECTED_MS;
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
      if (!cancelled) timer = setTimeout(poll, next);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [app]);
  return { status, failed, connected };
}

export default function ConnectApp() {
  const m = getMessage();
  // SHIELD: workspace detail drawers — Security opens this in a panel (workspaces/drawers/connect-app-sheet.tsx): its links stay in the workspace.
  const inWorkspace = useWorkspaceHref();
  const environment =
    useRootStore(getCurrentProjectEnvironment) || "production";
  const [name, setName] = useState("");
  const [runtime, setRuntime] = useState<ConnectRuntime>("node");
  const [target, setTarget] = useState<ConnectTarget>("kubernetes");
  const [rasp, setRasp] = useState(true);
  const [logs, setLogs] = useState(true);
  const [bundled, setBundled] = useState(false);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  // SHIELD: no code change first — the easiest way in; the SDK tab keeps the in-app set-up.
  const [mode, setMode] = useState<ConnectMode>("no-code");
  const [noCode, setNoCode] = useState<NoCodeChoices>({
    runtime: "node",
    target: "server",
    rasp: "monitor",
    namespace: "",
  });
  const [waitedLong, setWaitedLong] = useState(false);

  useEffect(() => setUrl(window.location.origin), []);

  const app = name.trim();
  const validApp = isValidAppName(app) ? app : null;
  const live = useLiveCheck(validApp);

  // After a minute with nothing, list what to check instead of a spinner alone.
  useEffect(() => {
    setWaitedLong(false);
    if (!validApp || live.connected) return;
    const t = setTimeout(() => setWaitedLong(true), CHECKS_AFTER_MS);
    return () => clearTimeout(t);
  }, [validApp, live.connected, mode, noCode.runtime, noCode.target]);

  // A key belongs to the app it was created for: renaming the app asks for a new one.
  const [keyFor, setKeyFor] = useState<string | null>(null);
  useEffect(() => {
    if (keyFor !== null && keyFor !== validApp) {
      setApiKey(null);
      setKeyFor(null);
    }
  }, [validApp, keyFor]);

  const snippets = useMemo(
    () =>
      connectSnippets(runtime, target, {
        app: validApp || "my-app",
        environment,
        url,
        apiKey,
        rasp,
        logs,
        bundled,
      }),
    [runtime, target, validApp, environment, url, apiKey, rasp, logs, bundled],
  );

  const createKey = useCallback(async () => {
    if (!validApp) return;
    setCreating(true);
    setKeyError(null);
    try {
      const response = await fetch("/api/api-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: m.CONNECT_KEY_NAME(validApp, environment),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        apiKey?: string;
        error?: string;
        err?: string;
      };
      if (!response.ok || !body.apiKey)
        throw new Error(body.error || body.err || m.CONNECT_KEY_FAILED);
      setApiKey(body.apiKey);
      setKeyFor(validApp);
    } catch (err) {
      setKeyError(
        err instanceof Error && err.message
          ? err.message
          : m.CONNECT_KEY_FAILED,
      );
    } finally {
      setCreating(false);
    }
  }, [validApp, environment, m]);

  const available = AVAILABLE_RUNTIMES.has(runtime);
  const issue =
    mode === "no-code" ? noCodeIssue(live.status, noCode.rasp) : null;
  const checks =
    mode === "no-code" && waitedLong && !live.connected
      ? noCodeChecks(noCode.runtime, noCode.target)
      : [];

  const keyControls = (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          disabled={!validApp || creating || !!apiKey}
          onClick={() => void createKey()}
        >
          {creating ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <KeyRound className="mr-1.5 h-3.5 w-3.5" />
          )}
          {creating ? m.CONNECT_KEY_CREATING : m.CONNECT_KEY_CREATE}
        </Button>
        <span
          className={cn(
            "text-xs",
            apiKey
              ? "text-emerald-700 dark:text-emerald-300"
              : "text-stone-500 dark:text-stone-400",
          )}
        >
          {apiKey
            ? m.CONNECT_KEY_CREATED(environment)
            : m.CONNECT_KEY_HINT(environment)}
        </span>
      </div>
      {keyError ? (
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {keyError}
        </p>
      ) : null}
    </>
  );
  const n0 = 3;

  return (
    <div className="flex flex-col gap-4" data-testid="connect-app">
      <Step n={1} title={m.CONNECT_STEP_NAME}>
        <Input
          aria-label={m.CONNECT_STEP_NAME}
          className="h-8 max-w-md text-sm"
          maxLength={128}
          placeholder="orders-api"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p
          className={cn(
            "mt-1 text-xs",
            app && !validApp
              ? "text-red-600 dark:text-red-400"
              : "text-stone-500 dark:text-stone-400",
          )}
        >
          {app && !validApp ? m.CONNECT_APP_NAME_INVALID : m.CONNECT_NAME_HINT}
        </p>
      </Step>

      <Step n={2} title={m.CONNECT_MODE_LABEL}>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={m.CONNECT_MODE_LABEL}
        >
          {MODES.map((mo) => (
            <Choice key={mo} selected={mode === mo} onClick={() => setMode(mo)}>
              {m.CONNECT_MODE_LABELS[mo]}
            </Choice>
          ))}
        </div>
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          {m.CONNECT_MODE_HINTS[mode]}{" "}
          {mode === "no-code" ? (
            <a
              href={NO_CODE_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-primary hover:underline"
            >
              {m.CONNECT_NO_CODE_DOCS}
            </a>
          ) : null}
        </p>
      </Step>

      {mode === "no-code" ? (
        <ConnectNoCode
          {...noCode}
          onChange={(next) => setNoCode((cur) => ({ ...cur, ...next }))}
          app={validApp || "my-app"}
          environment={environment}
          url={url}
          apiKey={apiKey}
          keyControls={keyControls}
          Step={Step}
          Choice={Choice}
          first={n0}
        />
      ) : (
        <>
          <Step n={n0} title={m.CONNECT_STEP_RUNTIME}>
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label={m.CONNECT_STEP_RUNTIME}
            >
              {CONNECT_RUNTIMES.map((r) => {
                const ready = AVAILABLE_RUNTIMES.has(r);
                return (
                  <Choice
                    key={r}
                    selected={runtime === r}
                    disabled={!ready}
                    title={ready ? undefined : m.CONNECT_RUNTIME_SOON_HINT}
                    onClick={() => setRuntime(r)}
                  >
                    {m.CONNECT_RUNTIME_LABELS[r]}
                    {ready ? null : (
                      <span className="ml-1 text-[10px] uppercase text-stone-400">
                        {m.CONNECT_RUNTIME_SOON}
                      </span>
                    )}
                  </Choice>
                );
              })}
            </div>
          </Step>

          <Step n={n0 + 1} title={m.CONNECT_STEP_TARGET}>
            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label={m.CONNECT_STEP_TARGET}
            >
              {CONNECT_TARGETS.map((t) => (
                <Choice
                  key={t}
                  selected={target === t}
                  onClick={() => setTarget(t)}
                >
                  {m.CONNECT_TARGET_LABELS[t]}
                </Choice>
              ))}
            </div>
            <div className="mt-3 flex flex-col gap-1.5 text-xs text-stone-700 dark:text-stone-300">
              {(
                [
                  [rasp, setRasp, m.CONNECT_OPTION_RASP],
                  [logs, setLogs, m.CONNECT_OPTION_LOGS],
                  [bundled, setBundled, m.CONNECT_OPTION_BUNDLED],
                ] as const
              ).map(([checked, set, label]) => (
                <label key={label} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => set(e.target.checked)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </Step>

          <Step n={n0 + 2} title={m.CONNECT_STEP_KEY}>
            {available ? (
              <div className="flex flex-col gap-3">
                {keyControls}
                {snippets.map((snippet) => (
                  <div key={snippet.id} className="flex flex-col gap-1">
                    <p className="text-xs font-medium text-stone-700 dark:text-stone-300">
                      {m.CONNECT_SNIPPET_TITLES[snippet.id]}
                    </p>
                    <CodeBlock
                      className="text-xs"
                      code={snippet.code}
                      language={snippet.language}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-stone-500 dark:text-stone-400">
                {m.CONNECT_RUNTIME_SOON_HINT}
              </p>
            )}
          </Step>
        </>
      )}

      <Step n={n0 + 3} title={m.CONNECT_STEP_CHECK}>
        {!validApp ? (
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {m.CONNECT_CHECK_NEEDS_NAME}
          </p>
        ) : (
          <div className="flex flex-col gap-2" data-testid="connect-live-check">
            <p
              className={cn(
                "flex items-center gap-2 text-sm",
                live.connected
                  ? "text-emerald-700 dark:text-emerald-300"
                  : "text-stone-700 dark:text-stone-300",
              )}
            >
              {live.connected ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              {live.connected
                ? m.CONNECT_CHECK_CONNECTED(validApp)
                : m.CONNECT_CHECK_WAITING(validApp)}
            </p>
            <ul className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
              {SIGNALS.map((signal) => {
                const seen = live.status?.[signal] ?? null;
                return (
                  <li
                    key={signal}
                    className="flex items-center gap-1.5"
                    data-signal={signal}
                    data-seen={seen ? "true" : "false"}
                  >
                    {seen ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Circle className="h-3.5 w-3.5 text-stone-400" />
                    )}
                    <span className="font-medium text-stone-800 dark:text-stone-200">
                      {m.CONNECT_CHECK_SIGNALS[signal]}
                    </span>
                    <span className="text-stone-500 dark:text-stone-400">
                      {seen
                        ? m.CONNECT_CHECK_SEEN(relativeTime(seen))
                        : m.CONNECT_CHECK_NOT_YET}
                    </span>
                  </li>
                );
              })}
            </ul>
            {live.failed ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {m.CONNECT_CHECK_FAILED}
              </p>
            ) : null}
            {issue ? (
              <p
                className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-300"
                role="status"
                data-testid="connect-issue"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {m.CONNECT_NO_CODE_ISSUES[issue]}
              </p>
            ) : null}
            {checks.length > 0 ? (
              <div
                className="text-xs text-stone-700 dark:text-stone-300"
                data-testid="connect-checks"
              >
                <p className="font-medium">{m.CONNECT_NO_CODE_CHECKS_TITLE}</p>
                <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                  {checks.map((c) => (
                    <li key={c}>{m.CONNECT_NO_CODE_CHECKS[c]}</li>
                  ))}
                </ol>
              </div>
            ) : null}
            {live.connected && inWorkspace("/telemetry/services") ? (
              <Button size="sm" variant="outline" className="w-fit" asChild>
                {/* SHIELD: workspace isolation — /setup is Engineering's: a connected app opens its Services; in Security's panel the app list shows it. */}
                <Link href={inWorkspace("/telemetry/services")!}>
                  {m.CONNECT_OPEN_SERVICES}
                </Link>
              </Button>
            ) : null}
          </div>
        )}
      </Step>
      {inWorkspace(setupTabLink(SETUP_TABS.guides)) ? (
        <Link
          href={inWorkspace(setupTabLink(SETUP_TABS.guides))!}
          className="w-fit text-xs font-medium text-primary hover:underline"
        >
          {m.CONNECT_OTHER_WAYS}
        </Link>
      ) : null}
    </div>
  );
}
