/** @jest-environment node */
import fs from "fs";
import path from "path";
import { parseAllDocuments } from "yaml";

// SHIELD: the public demo's deployment wiring. The nightly reset must run the
// release the app runs, never overlap itself, and seed the ids the app is
// configured with.

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const ENVIRONMENTS = ["shield360-prod", "shield360-qa"];

const { demoIds } = require(path.join(REPO, "src", "client", "scripts", "demo", "seed.js"));

function documents(env: string, file: string) {
	return parseAllDocuments(fs.readFileSync(path.join(REPO, "deploy", "k8s", env, file), "utf8"))
		.map((d) => d.toJS())
		.filter(Boolean);
}

function app(env: string) {
	const docs = documents(env, "app.yaml");
	const config = docs.find((d: any) => d.kind === "ConfigMap" && d.metadata.name === `${env}-config`);
	const deployment = docs.find((d: any) => d.kind === "Deployment" && d.metadata.name === "shield360");
	return { config, deployment, pod: deployment.spec.template.spec };
}

function cronJob(env: string) {
	const job = documents(env, "demo-reset.yaml").find((d: any) => d.kind === "CronJob");
	expect(job).toBeDefined();
	return job;
}

describe.each(ENVIRONMENTS)("%s public demo", (env) => {
	it("turns the demo on with the seeder's default ids, as admin", () => {
		const { config } = app(env);
		const defaults = demoIds({});
		expect(config.data.SHIELD360_EDITION).toBe("cloud");
		expect(config.data.SHIELD360_DEMO_ORGANISATION_ID).toBe(defaults.organisationId);
		expect(config.data.SHIELD360_DEMO_USER_ID).toBe(defaults.userId);
		expect(config.data.SHIELD360_DEMO_ROLE).toBe("admin");
		expect(demoIds({ SHIELD360_DEMO_ROLE: config.data.SHIELD360_DEMO_ROLE }).role).toBe("admin");
		expect(config.data.SHIELD360_TRUSTED_PROXY_HOPS).toBe("1");
	});

	it("resets nightly, one run at a time, with bounded retries and resources", () => {
		const job = cronJob(env);
		expect(job.metadata.namespace).toBe(env);
		expect(job.metadata.name).toBe("shield360-demo-reset");
		// Daily: the seeder writes 28 days and traces keep 30.
		expect(job.spec.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
		expect(job.spec.concurrencyPolicy).toBe("Forbid");
		expect(job.spec.jobTemplate.spec.backoffLimit).toBeLessThanOrEqual(3);
		expect(job.spec.jobTemplate.spec.activeDeadlineSeconds).toBeGreaterThan(0);
		const pod = job.spec.jobTemplate.spec.template.spec;
		expect(pod.restartPolicy).toBe("Never");
		const container = pod.containers[0];
		expect(container.resources.requests).toBeDefined();
		expect(container.resources.limits.memory).toBeDefined();
		expect(container.resources.limits.cpu).toBeDefined();
	});

	it("runs the app's image, config and secret on the app's nodes", () => {
		const { pod: appPod } = app(env);
		const appContainer = appPod.containers.find((c: any) => c.name === "shield360");
		const pod = cronJob(env).spec.jobTemplate.spec.template.spec;
		const container = pod.containers[0];
		// The same placeholder, so the deploy's "Apply manifests" step pins both
		// to the running digest.
		expect(container.image).toBe(appContainer.image);
		expect(container.envFrom).toEqual(appContainer.envFrom);
		expect(pod.nodeSelector).toEqual(appPod.nodeSelector);
		expect(pod.tolerations).toEqual(appPod.tolerations);
		expect(container.env).toEqual([
			{ name: "API_URL", value: `http://shield360-service.${env}.svc.cluster.local` },
		]);
	});

	it("does nothing while the demo ids are unset, and runs the seeder otherwise", () => {
		const script = cronJob(env).spec.jobTemplate.spec.template.spec.containers[0].command.join(" ");
		expect(script).toContain('[ -z "${SHIELD360_DEMO_ORGANISATION_ID:-}" ]');
		expect(script).toContain('[ -z "${SHIELD360_DEMO_USER_ID:-}" ]');
		expect(script).toContain("exec node --max-old-space-size=768 scripts/demo/seed.js");
	});
});

describe("deploy rollout", () => {
	const action = fs.readFileSync(path.join(REPO, ".github", "actions", "shield360-rollout", "action.yml"), "utf8");

	it("moves the demo reset to the released image after the app's rollout", () => {
		const rollout = action.indexOf("- name: Roll out\n");
		const pin = action.indexOf("- name: Point the demo reset at this release");
		expect(rollout).toBeGreaterThan(0);
		expect(pin).toBeGreaterThan(rollout);
		expect(action).toContain('set image cronjob/shield360-demo-reset seed="${IMAGE}"');
	});

	it("starts the first reset once, only when the demo is configured and has never succeeded", () => {
		expect(action).toContain("SHIELD360_DEMO_ORGANISATION_ID");
		expect(action).toContain("lastSuccessfulTime");
		expect(action).toContain("create job shield360-demo-reset-first --from=cronjob/shield360-demo-reset");
	});
});
