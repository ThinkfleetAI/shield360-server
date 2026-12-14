// SHIELD: Connect an app with no code change — the commands for every runtime
// and target, blockers where nothing can be wrapped, and what to check.
import {
  NO_CODE_RUNTIMES,
  NO_CODE_TARGETS,
  noCodeBlocker,
  noCodeChecks,
  noCodeIssue,
  noCodeSnippets,
  type NoCodeOptions,
} from "@/lib/platform/connect/no-code";
import { KUBERNETES_CHART_VERSION } from "@/lib/platform/connect/kubernetes-install";

const o: NoCodeOptions = {
  app: "orders-api",
  environment: "production",
  url: "https://app.example.com/",
  apiKey: null,
  rasp: "monitor",
  namespace: "shop",
};
const code = (snippets: { code: string }[]) =>
  snippets.map((s) => s.code).join("\n");

describe("noCodeSnippets", () => {
  it("starts each wrappable runtime with shield360 run, monitor mode needing no flag", () => {
    const cases = {
      node: "node server.js",
      python: "uvicorn main:app",
      java: "java -jar app.jar",
      dotnet: "dotnet App.dll",
      php: "php -S 0.0.0.0:8080",
    } as const;
    for (const [rt, cmd] of Object.entries(cases)) {
      const out = code(noCodeSnippets(rt as keyof typeof cases, "server", o));
      expect(out).toContain(
        `shield360 run --app orders-api --env production -- ${cmd}`,
      );
      expect(out).toContain(
        "curl -fsSL https://app.example.com/api/cli/install-cli.sh | sh",
      );
      expect(out).toContain("export SHIELD360_API_KEY='<your API key>'");
      expect(out).not.toContain("--rasp");
    }
    expect(code(noCodeSnippets("python", "server", o))).toContain(
      "pip install shield360",
    );
    expect(code(noCodeSnippets("php", "server", o))).toContain(
      "composer require shield360/sdk",
    );
    expect(code(noCodeSnippets("dotnet", "server", o))).toContain(
      "Shield360.StartupHook",
    );
  });

  it("passes block or off, and quotes what the shell would split", () => {
    expect(
      code(
        noCodeSnippets("node", "server", {
          ...o,
          rasp: "off",
          app: "orders api",
        }),
      ),
    ).toContain(
      "shield360 run --app 'orders api' --env production --rasp off --",
    );
  });

  it("covers Kubernetes with the namespace-wide annotation and a single-deployment patch, the key never on the kubectl line", () => {
    const s = noCodeSnippets("java", "kubernetes", { ...o, apiKey: "k3y" });
    const out = code(s);
    expect(out).toContain("injectNamespaces.shop=auto");
    expect(out).toContain(`--version ${KUBERNETES_CHART_VERSION}`);
    expect(out).toContain("kubectl -n shop rollout restart deployment");
    expect(out).toContain(
      `kubectl -n shop patch deployment orders-api -p '{"spec":{"template":{"metadata":{"annotations":{"shield360.ai/inject-java":"true"}}}}}'`,
    );
    const secret = s.find((x) => x.id === "k8s-secret")!.code;
    expect(secret.split("\n")[1]).not.toContain("k3y");
    expect(out).not.toContain("raspMode");
    expect(
      code(
        noCodeSnippets("node", "kubernetes", {
          ...o,
          rasp: "block",
          namespace: "Not Valid",
        }),
      ),
    ).toContain("kubectl -n <namespace>");
  });

  it("gives no commands where nothing can be wrapped", () => {
    for (const rt of NO_CODE_RUNTIMES) {
      for (const t of NO_CODE_TARGETS) {
        const blocked = noCodeBlocker(rt, t);
        expect(noCodeSnippets(rt, t, o).length === 0).toBe(blocked !== null);
        expect(noCodeChecks(rt, t).length === 0).toBe(blocked !== null);
      }
    }
    expect(noCodeBlocker("go", "server")).toBe("compiled");
    expect(noCodeBlocker("rust", "kubernetes")).toBe("compiled");
    expect(noCodeBlocker("ruby", "server")).toBe("ruby");
    expect(noCodeBlocker("php", "kubernetes")).toBe("php-kubernetes");
    expect(noCodeBlocker("node", "docker")).toBe("docker");
    expect(noCodeBlocker("node", "server")).toBeNull();
  });
});

describe("noCodeChecks and noCodeIssue", () => {
  it("lists the runtime's likely causes after the common ones", () => {
    expect(noCodeChecks("dotnet", "server")).toEqual([
      "restart",
      "key",
      "network",
      "dotnet-hook",
      "dotnet-single-file",
    ]);
    expect(noCodeChecks("node", "kubernetes")).toEqual([
      "restart",
      "key",
      "network",
      "k8s-chart",
      "k8s-event",
      "k8s-envfrom",
    ]);
  });

  it("names telemetry without a runtime protection report, unless protection is off", () => {
    const now = new Date().toISOString();
    expect(
      noCodeIssue(
        { traces: now, logs: null, heartbeat: null, rasp: null },
        "monitor",
      ),
    ).toBe("no-rasp");
    expect(
      noCodeIssue(
        { traces: now, logs: null, heartbeat: null, rasp: now },
        "monitor",
      ),
    ).toBeNull();
    expect(
      noCodeIssue(
        { traces: now, logs: null, heartbeat: null, rasp: null },
        "off",
      ),
    ).toBeNull();
    expect(
      noCodeIssue(
        { traces: null, logs: null, heartbeat: null, rasp: null },
        "block",
      ),
    ).toBeNull();
    expect(noCodeIssue(null, "monitor")).toBeNull();
  });
});
