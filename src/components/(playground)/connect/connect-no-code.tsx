"use client";

import { AlertTriangle } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import getMessage from "@/constants/messages";
import { kubernetesName } from "@/lib/platform/connect/kubernetes-install";
import {
  NO_CODE_RUNTIMES,
  NO_CODE_TARGETS,
  RASP_MODES,
  noCodeBlocker,
  noCodeSnippets,
  type NoCodeRuntime,
  type NoCodeTarget,
  type RaspMode,
} from "@/lib/platform/connect/no-code";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// SHIELD: Connect an app with no code change — the runtime, where it runs and
// the protection mode, then the exact commands (shield360 run, or the
// operator's namespace annotation), or a clear "cannot be wrapped" with what
// to do instead. The key step's button and messages come from the parent.

export type NoCodeChoices = {
  runtime: NoCodeRuntime;
  target: NoCodeTarget;
  rasp: RaspMode;
  namespace: string;
};

type Props = NoCodeChoices & {
  onChange: (next: Partial<NoCodeChoices>) => void;
  app: string;
  environment: string;
  url: string;
  apiKey: string | null;
  /** The key button and its messages, rendered above the commands. */
  keyControls: React.ReactNode;
  Step: (props: {
    n: number;
    title: string;
    children: React.ReactNode;
  }) => React.ReactElement;
  Choice: (props: {
    selected: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: React.ReactNode;
    title?: string;
  }) => React.ReactElement;
  first: number;
};

export default function ConnectNoCode({
  runtime,
  target,
  rasp,
  namespace,
  onChange,
  app,
  environment,
  url,
  apiKey,
  keyControls,
  Step,
  Choice,
  first,
}: Props) {
  const m = getMessage();
  const blocker = noCodeBlocker(runtime, target);
  const snippets = noCodeSnippets(runtime, target, {
    app,
    environment,
    url,
    apiKey,
    rasp,
    namespace,
  });
  const nsInvalid =
    target === "kubernetes" &&
    namespace.trim() !== "" &&
    !kubernetesName(namespace);

  return (
    <>
      <Step n={first} title={m.CONNECT_STEP_RUNTIME}>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={m.CONNECT_STEP_RUNTIME}
        >
          {NO_CODE_RUNTIMES.map((r) => {
            const compiled = noCodeBlocker(r, "server") !== null;
            return (
              <Choice
                key={r}
                selected={runtime === r}
                onClick={() => onChange({ runtime: r })}
              >
                {m.CONNECT_NO_CODE_RUNTIME_LABELS[r]}
                {compiled ? (
                  <span className="ml-1 text-[10px] uppercase text-stone-400">
                    {m.CONNECT_NO_CODE_CANNOT_WRAP}
                  </span>
                ) : null}
              </Choice>
            );
          })}
        </div>
      </Step>

      <Step n={first + 1} title={m.CONNECT_STEP_TARGET}>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={m.CONNECT_STEP_TARGET}
        >
          {NO_CODE_TARGETS.map((t) => (
            <Choice
              key={t}
              selected={target === t}
              onClick={() => onChange({ target: t })}
            >
              {m.CONNECT_TARGET_LABELS[t]}
            </Choice>
          ))}
        </div>
        {target === "kubernetes" ? (
          <div className="mt-3">
            <Input
              aria-label={m.CONNECT_NAMESPACE_LABEL}
              className="h-8 max-w-xs text-sm"
              maxLength={63}
              placeholder="default"
              value={namespace}
              onChange={(e) => onChange({ namespace: e.target.value })}
            />
            <p
              className={cn(
                "mt-1 text-xs",
                nsInvalid
                  ? "text-red-600 dark:text-red-400"
                  : "text-stone-500 dark:text-stone-400",
              )}
            >
              {nsInvalid
                ? m.CONNECT_NAMESPACE_INVALID
                : m.CONNECT_NAMESPACE_HINT}
            </p>
          </div>
        ) : null}
        <p className="mb-1.5 mt-3 text-xs font-medium text-stone-700 dark:text-stone-300">
          {m.CONNECT_RASP_MODE_LABEL}
        </p>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={m.CONNECT_RASP_MODE_LABEL}
        >
          {RASP_MODES.map((mode) => (
            <Choice
              key={mode}
              selected={rasp === mode}
              onClick={() => onChange({ rasp: mode })}
            >
              {m.CONNECT_RASP_MODE_LABELS[mode]}
            </Choice>
          ))}
        </div>
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          {m.CONNECT_RASP_MODE_HINTS[rasp]}
        </p>
      </Step>

      <Step n={first + 2} title={m.CONNECT_STEP_KEY}>
        {blocker ? (
          <div
            className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            role="status"
            data-testid="no-code-blocker"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">
                {m.CONNECT_NO_CODE_BLOCKERS[blocker].title}
              </p>
              <p className="mt-1">{m.CONNECT_NO_CODE_BLOCKERS[blocker].body}</p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {keyControls}
            {snippets.map((snippet) => (
              <div key={snippet.id} className="flex flex-col gap-1">
                <p className="text-xs font-medium text-stone-700 dark:text-stone-300">
                  {m.CONNECT_NO_CODE_SNIPPET_TITLES[snippet.id]}
                </p>
                <CodeBlock
                  className="text-xs"
                  code={snippet.code}
                  language={snippet.language}
                />
                {snippet.id === "run" ? (
                  <p className="text-xs text-stone-500 dark:text-stone-400">
                    {m.CONNECT_NO_CODE_RUN_NOTE}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Step>
    </>
  );
}
