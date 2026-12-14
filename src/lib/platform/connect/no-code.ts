/**
 * SHIELD: Connect an app with no code change — the exact commands that start
 * an app under Shield360 without touching its code or rebuilding it:
 * `shield360 run -- <start command>` on a machine, the operator's annotation
 * on Kubernetes. Runtime protection is on in monitor mode unless the person
 * picks block or off.
 *
 * Runtimes the CLI and operator cannot wrap (compiled Go and Rust, Ruby with
 * no SDK yet) get a blocker instead of commands that would fail. Pure and
 * client-safe: the page renders what this returns and the tests hold it.
 */
import {
  KUBERNETES_CHART,
  KUBERNETES_CHART_VERSION,
  KUBERNETES_RELEASE_NAMESPACE,
  kubernetesName,
} from "@/lib/platform/connect/kubernetes-install";
import {
  KEY_PLACEHOLDER,
  KUBERNETES_SECRET,
  shellQuote,
} from "@/lib/platform/connect/snippets";

export const NO_CODE_RUNTIMES = [
  "node",
  "python",
  "java",
  "dotnet",
  "php",
  "go",
  "rust",
  "ruby",
] as const;
export type NoCodeRuntime = (typeof NO_CODE_RUNTIMES)[number];

export const NO_CODE_TARGETS = ["server", "kubernetes", "docker"] as const;
export type NoCodeTarget = (typeof NO_CODE_TARGETS)[number];

export const RASP_MODES = ["monitor", "block", "off"] as const;
export type RaspMode = (typeof RASP_MODES)[number];

/** Where the docs explain no-code-change setup. */
export const NO_CODE_DOCS_URL =
  "https://docs.shield360.ai/latest/sdk/zero-code-setup";

/** The chart version that has namespace-wide auto injection (shield360.ai/inject) and RASP on by default. */
export const NO_CODE_CHART_VERSION = KUBERNETES_CHART_VERSION;

export type NoCodeOptions = {
  app: string;
  environment: string;
  /** This deployment's own origin: where the CLI is downloaded from and the app sends to. */
  url: string;
  apiKey: string | null;
  rasp: RaspMode;
  /** The Kubernetes namespace the app runs in. */
  namespace: string;
};

export type NoCodeSnippetId =
  | "cli-install"
  | "account"
  | "prereq"
  | "run"
  | "k8s-secret"
  | "k8s-namespace"
  | "k8s-deployment";
export type NoCodeSnippet = {
  id: NoCodeSnippetId;
  language: string;
  code: string;
};

/** Why a runtime and target cannot be wrapped, or null when they can. */
export type NoCodeBlocker = "compiled" | "ruby" | "php-kubernetes" | "docker";

/** The start command shown for each runtime, as the person would type it today. */
export const NO_CODE_EXAMPLE_COMMANDS: Record<
  "node" | "python" | "java" | "dotnet" | "php",
  string
> = {
  node: "node server.js",
  python: "uvicorn main:app --host 0.0.0.0",
  java: "java -jar app.jar",
  dotnet: "dotnet App.dll",
  php: "php -S 0.0.0.0:8080 -t public",
};

/** The operator's language annotation for each runtime it can inject. */
const OPERATOR_LANGUAGE: Partial<Record<NoCodeRuntime, string>> = {
  node: "nodejs",
  python: "python",
  java: "java",
  dotnet: "dotnet",
};

/** Runtime-specific set-up, done once, that `shield360 run` needs on the machine. */
const PREREQ: Partial<Record<NoCodeRuntime, string>> = {
  python:
    "pip install shield360          # in the app's own virtualenv or image",
  dotnet:
    "dotnet publish src/Shield360.StartupHook/Shield360.StartupHook.csproj -c Release -o ~/.shield360/sdk/dotnet   # from the Shield360 .NET SDK, once",
  php: "composer require shield360/sdk",
};

export function noCodeBlocker(
  runtime: NoCodeRuntime,
  target: NoCodeTarget,
): NoCodeBlocker | null {
  if (runtime === "go" || runtime === "rust") return "compiled";
  if (runtime === "ruby") return "ruby";
  if (target === "docker") return "docker";
  if (target === "kubernetes" && runtime === "php") return "php-kubernetes";
  return null;
}

const trimUrl = (url: string) => url.replace(/\/+$/, "");

/** The commands, in order, or [] when noCodeBlocker says the app cannot be wrapped there. */
export function noCodeSnippets(
  runtime: NoCodeRuntime,
  target: NoCodeTarget,
  o: NoCodeOptions,
): NoCodeSnippet[] {
  if (noCodeBlocker(runtime, target)) return [];
  const url = trimUrl(o.url);
  const key = o.apiKey || KEY_PLACEHOLDER;

  if (target === "kubernetes") {
    const ns = kubernetesName(o.namespace) ?? "<namespace>";
    const deployment = kubernetesName(o.app.toLowerCase()) ?? "<deployment>";
    const lang = OPERATOR_LANGUAGE[runtime]!;
    const sets = [
      `--set shield360.endpoint=${shellQuote(url)}`,
      `--set shield360.environment=${shellQuote(o.environment)}`,
      ...(o.rasp !== "monitor" ? [`--set shield360.raspMode=${o.rasp}`] : []),
      `--set apiKey.existingSecret=${KUBERNETES_SECRET}`,
      `--set injectNamespaces.${ns}=auto`,
    ];
    const install = [
      `helm upgrade --install shield360 ${KUBERNETES_CHART} \\`,
      `  --version ${NO_CODE_CHART_VERSION} --namespace ${KUBERNETES_RELEASE_NAMESPACE} --create-namespace \\`,
      ...sets.map((s, i) => `  ${s}${i < sets.length - 1 ? " \\" : ""}`),
      `kubectl -n ${ns} rollout restart deployment`,
    ].join("\n");
    const patch = JSON.stringify({
      spec: {
        template: {
          metadata: {
            annotations: { [`shield360.ai/inject-${lang}`]: "true" },
          },
        },
      },
    });
    return [
      {
        id: "k8s-secret",
        language: "bash",
        code: [
          `export SHIELD360_API_KEY=${shellQuote(key)}`,
          `kubectl -n ${ns} create secret generic ${KUBERNETES_SECRET} --from-literal=api-key="$SHIELD360_API_KEY" --dry-run=client -o yaml | kubectl apply -f -`,
        ].join("\n"),
      },
      { id: "k8s-namespace", language: "bash", code: install },
      {
        id: "k8s-deployment",
        language: "bash",
        code: `kubectl -n ${ns} patch deployment ${deployment} -p ${shellQuote(patch)}`,
      },
    ];
  }

  const command =
    NO_CODE_EXAMPLE_COMMANDS[runtime as keyof typeof NO_CODE_EXAMPLE_COMMANDS];
  const flags = [
    `--app ${shellQuote(o.app)}`,
    `--env ${shellQuote(o.environment)}`,
    ...(o.rasp !== "monitor" ? [`--rasp ${o.rasp}`] : []),
  ];
  const out: NoCodeSnippet[] = [
    {
      id: "cli-install",
      language: "bash",
      code: `curl -fsSL ${url}/api/cli/install-cli.sh | sh`,
    },
    {
      id: "account",
      language: "bash",
      code: [
        `export SHIELD360_URL=${shellQuote(url)}`,
        `export SHIELD360_API_KEY=${shellQuote(key)}`,
      ].join("\n"),
    },
  ];
  const prereq = PREREQ[runtime];
  if (prereq) out.push({ id: "prereq", language: "bash", code: prereq });
  out.push({
    id: "run",
    language: "bash",
    code: `shield360 run ${flags.join(" ")} -- ${command}`,
  });
  return out;
}

/** What to check, in order, when the live check stays empty: the likely causes for this runtime and target. */
export type NoCodeCheck =
  | "restart"
  | "key"
  | "network"
  | "python-sdk"
  | "dotnet-hook"
  | "dotnet-single-file"
  | "php-fpm-env"
  | "java-build-tool"
  | "node-bundled"
  | "k8s-chart"
  | "k8s-event"
  | "k8s-envfrom";

export function noCodeChecks(
  runtime: NoCodeRuntime,
  target: NoCodeTarget,
): NoCodeCheck[] {
  if (noCodeBlocker(runtime, target)) return [];
  const checks: NoCodeCheck[] = ["restart", "key", "network"];
  if (target === "kubernetes") {
    checks.push("k8s-chart", "k8s-event", "k8s-envfrom");
    return checks;
  }
  if (runtime === "python") checks.push("python-sdk");
  if (runtime === "dotnet") checks.push("dotnet-hook", "dotnet-single-file");
  if (runtime === "php") checks.push("php-fpm-env");
  if (runtime === "java") checks.push("java-build-tool");
  if (runtime === "node") checks.push("node-bundled");
  return checks;
}

/**
 * A problem the live check can name from what has arrived so far, or null:
 * telemetry without a runtime protection report means RASP is off or the SDK
 * is older than the release that turns it on.
 */
export function noCodeIssue(
  status: {
    traces: string | null;
    logs: string | null;
    heartbeat: string | null;
    rasp: string | null;
  } | null,
  rasp: RaspMode,
): "no-rasp" | null {
  if (!status || rasp === "off") return null;
  const telemetry = !!(status.traces || status.logs || status.heartbeat);
  return telemetry && !status.rasp ? "no-rasp" : null;
}
