/** @jest-environment node */
import fs from "fs";
import path from "path";
import { parseAllDocuments } from "yaml";

// SHIELD: every probe of the app asks /api/health, never a rendered page.
// /login server-renders on each probe and answers 307 in the cloud edition,
// which timed probes out on busy nodes and left every ALB target "unhealthy"
// (prod, 2026-10-03).

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const ENVIRONMENTS = ["shield360-prod", "shield360-qa"];

type Probe = {
	httpGet?: { path?: string; port?: string | number };
	periodSeconds?: number;
	timeoutSeconds?: number;
	failureThreshold?: number;
};

function documents(env: string) {
	const file = path.join(REPO, "deploy", "k8s", env, "app.yaml");
	return parseAllDocuments(fs.readFileSync(file, "utf8"))
		.map((d) => d.toJS())
		.filter(Boolean);
}

function appContainer(env: string) {
	const deployment = documents(env).find(
		(d: any) => d.kind === "Deployment" && d.metadata?.name === "shield360"
	);
	expect(deployment).toBeDefined();
	const container = deployment.spec.template.spec.containers.find((c: any) => c.name === "shield360");
	expect(container).toBeDefined();
	return { deployment, container };
}

describe.each(ENVIRONMENTS)("%s app.yaml", (env) => {
	it("probes /api/health with the agreed timings", () => {
		const { container } = appContainer(env);
		const startup: Probe = container.startupProbe;
		const readiness: Probe = container.readinessProbe;
		const liveness: Probe = container.livenessProbe;

		expect(startup.httpGet?.path).toBe("/api/health");
		expect(startup.timeoutSeconds).toBe(3);
		expect(startup.periodSeconds).toBe(5);
		// At least four minutes for a slow node before the kubelet gives up.
		expect((startup.periodSeconds ?? 0) * (startup.failureThreshold ?? 0)).toBeGreaterThanOrEqual(240);

		expect(readiness.httpGet?.path).toBe("/api/health?ready=1");
		expect(readiness.timeoutSeconds).toBe(3);

		// Liveness never checks a dependency.
		expect(liveness.httpGet?.path).toBe("/api/health");
		expect(liveness.timeoutSeconds).toBe(5);
		expect(liveness.failureThreshold).toBe(6);
	});

	it("never probes a rendered page", () => {
		const { container } = appContainer(env);
		for (const probe of [container.startupProbe, container.readinessProbe, container.livenessProbe]) {
			expect(probe.httpGet.path).not.toMatch(/^\/login/);
		}
	});

	it("gives the ALB a health check that answers 200", () => {
		const ingress = documents(env).find((d: any) => d.kind === "Ingress");
		const annotations = ingress.metadata.annotations;
		expect(annotations["alb.ingress.kubernetes.io/healthcheck-path"]).toBe("/api/health");
		expect(annotations["alb.ingress.kubernetes.io/success-codes"]).toBe("200");
	});

	it("runs only on Shield360's own nodes and spreads replicas by node, softly", () => {
		const { deployment } = appContainer(env);
		const spec = deployment.spec.template.spec;
		// The dedicated NodePool (deploy/k8s/cluster/) keeps other projects'
		// workloads off these nodes, so no anti-affinity is needed for that.
		expect(spec.nodeSelector).toEqual({ "shield360.ai/pool": "shield360" });
		expect(spec.tolerations).toEqual(
			expect.arrayContaining([expect.objectContaining({ key: "dedicated", value: "shield360", effect: "NoSchedule" })])
		);
		const byHost = spec.topologySpreadConstraints.find(
			(c: any) => c.topologyKey === "kubernetes.io/hostname"
		);
		expect(byHost).toBeDefined();
		// Soft: a constraint that cannot be met must never leave a pod pending.
		for (const c of spec.topologySpreadConstraints) {
			expect(c.whenUnsatisfiable).toBe("ScheduleAnyway");
		}
		expect(spec.affinity?.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution).toBeUndefined();
	});

	it("leaves migrations to the migrate Job", () => {
		const config = documents(env).find((d: any) => d.kind === "ConfigMap" && d.metadata.name === `${env}-config`);
		expect(config.data.SHIELD360_RUN_MIGRATIONS).toBe("false");
	});
});

describe("the migrate Job", () => {
	it("still migrates although the config map turns start-up migrations off", () => {
		const job = fs.readFileSync(path.join(REPO, "deploy", "k8s", "shared", "migrate-job.yaml"), "utf8");
		expect(job).toMatch(/name: SHIELD360_ROLE\s+value: migrate/);
		const entrypoint = fs.readFileSync(path.join(REPO, "src", "client", "scripts", "entrypoint.sh"), "utf8");
		expect(entrypoint).toMatch(/migrate\) return 0 ;;/);
	});
});

describe("docker compose", () => {
	it("checks health on /api/health", () => {
		const compose = fs.readFileSync(path.join(REPO, "docker-compose.yml"), "utf8");
		expect(compose).toContain("http://127.0.0.1:3000/api/health?ready=1");
		expect(compose).not.toContain("3000/login");
	});
});

// SHIELD: the enterprise bundle customers copy out of the image
// (deploy/selfhost) must keep up with the root compose file it is made from.
describe("the self-hosted enterprise bundle", () => {
	const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), "utf8");
	const envKeys = (compose: string) => {
		const service = compose.slice(compose.indexOf("\n  shield360:"));
		const block = service.slice(service.indexOf("    environment:"), service.indexOf("    ports:"));
		return new Set(Array.from(block.matchAll(/^ {6}([A-Z0-9_]+):/gm), (m) => m[1]));
	};

	it("pulls the licensed image instead of building, and runs the enterprise edition under license", () => {
		const bundle = read("deploy", "selfhost", "docker-compose.yml");
		expect(bundle).toContain("123456789012.dkr.ecr.us-east-2.amazonaws.com/shield360-selfhosted}:${SHIELD360_VERSION:-stable}");
		expect(bundle).not.toMatch(/^\s+build:/m);
		expect(bundle).toContain("SHIELD360_EDITION: enterprise");
		expect(bundle).toContain("SHIELD360_DEPLOYMENT: self-hosted");
		expect(bundle).toContain("http://127.0.0.1:3000/api/health?ready=1");
	});

	it("passes the platform every setting the root compose file does", () => {
		const root = envKeys(read("docker-compose.yml"));
		const bundle = envKeys(read("deploy", "selfhost", "docker-compose.yml"));
		expect(root.size).toBeGreaterThan(10);
		const missing = Array.from(root).filter((k) => !bundle.has(k));
		expect(missing).toEqual([]);
	});

	it("ships with the image, with the files its compose file mounts", () => {
		const dockerfile = read("src", "Dockerfile");
		expect(dockerfile).toContain("COPY ./deploy/selfhost/ /app/selfhost/");
		const bundle = read("deploy", "selfhost", "docker-compose.yml");
		for (const mounted of Array.from(bundle.matchAll(/\.\/assets\/([\w.-]+):/g), (m) => m[1])) {
			expect(dockerfile).toContain(`./assets/${mounted}`);
		}
	});

	it("the all-in-one image starts its own databases and checks health the same way", () => {
		const aio = read("src", "Dockerfile.allinone");
		expect(aio).toContain('CMD ["/app/allinone/start.sh"]');
		expect(aio).toContain("http://127.0.0.1:3000/api/health?ready=1");
		const start = read("deploy", "selfhost", "allinone", "start.sh");
		// Both databases stay inside the container.
		expect(start).toContain("listen_addresses=127.0.0.1");
		expect(start).toContain("<listen_host>127.0.0.1</listen_host>");
		// PostgreSQL always gets a clean (fast) shutdown.
		expect(start).toMatch(/kill -INT "\$PG_PID"/);
	});
});

describe("the deploy's rollout check", () => {
	it("scores /api/health and renders /login once", () => {
		const action = fs.readFileSync(
			path.join(REPO, ".github", "actions", "shield360-rollout", "action.yml"),
			"utf8"
		);
		expect(action).toContain('HEALTH_URL="https://${HOST}/api/health"');
		expect(action).toContain('PAGE_URL="https://${HOST}/login"');
	});
});
