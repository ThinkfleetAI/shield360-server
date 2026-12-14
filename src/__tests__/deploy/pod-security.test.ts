/** @jest-environment node */
import fs from "fs";
import path from "path";
import { parseAllDocuments } from "yaml";

// SHIELD: security — the hosted deployments' pods run with no privilege
// escalation, no capabilities, the runtime's default seccomp profile and no
// Kubernetes API token; ClickHouse runs as its own uid; and only Shield360's
// own pods may open ClickHouse's ports.

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const ENVIRONMENTS = ["shield360-prod", "shield360-qa"];

function documents(env: string, file: string): any[] {
	return parseAllDocuments(fs.readFileSync(path.join(REPO, "deploy", "k8s", env, file), "utf8"))
		.map((d) => d.toJS())
		.filter(Boolean);
}

function workload(env: string, file: string, name: string) {
	const doc = documents(env, file).find((d) => (d.kind === "Deployment" || d.kind === "StatefulSet") && d.metadata?.name === name);
	expect(doc).toBeDefined();
	return doc.spec.template.spec;
}

function expectHardenedContainer(container: any) {
	expect(container.securityContext?.allowPrivilegeEscalation).toBe(false);
	expect(container.securityContext?.capabilities?.drop).toEqual(["ALL"]);
}

describe.each(ENVIRONMENTS)("%s", (env) => {
	it("hardens the app pod", () => {
		const pod = workload(env, "app.yaml", "shield360");
		expect(pod.automountServiceAccountToken).toBe(false);
		expect(pod.securityContext?.seccompProfile?.type).toBe("RuntimeDefault");
		expectHardenedContainer(pod.containers.find((c: any) => c.name === "shield360"));
	});

	it("hardens the hosted proxy pod", () => {
		const pod = workload(env, "hosted-proxy.yaml", "shield360-hosted-proxy");
		expect(pod.automountServiceAccountToken).toBe(false);
		expect(pod.securityContext).toMatchObject({ runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } });
		expectHardenedContainer(pod.containers[0]);
	});

	it.each([
		["clickhouse.yaml", "clickhouse"],
		["clickhouse-free.yaml", "clickhouse-free"],
	])("runs %s as the clickhouse user and admits only Shield360's pods", (file, name) => {
		const pod = workload(env, file, name);
		expect(pod.automountServiceAccountToken).toBe(false);
		expect(pod.securityContext).toMatchObject({
			runAsNonRoot: true,
			runAsUser: 101,
			runAsGroup: 101,
			fsGroup: 101,
			seccompProfile: { type: "RuntimeDefault" },
		});
		expectHardenedContainer(pod.containers[0]);

		const policy = documents(env, file).find((d) => d.kind === "NetworkPolicy");
		expect(policy).toBeDefined();
		expect(policy.spec.podSelector.matchLabels).toMatchObject({ app: "shield360", component: name });
		expect(policy.spec.policyTypes).toEqual(["Ingress"]);
		expect(policy.spec.ingress).toHaveLength(1);
		const [rule] = policy.spec.ingress;
		expect(rule.ports.map((p: any) => p.port).sort()).toEqual([8123, 9000]);
		const components = rule.from.map((f: any) => {
			expect(f.namespaceSelector).toBeUndefined();
			expect(f.podSelector.matchLabels.app).toBe("shield360");
			return f.podSelector.matchLabels.component;
		});
		expect(components.sort()).toEqual(["app", "clickhouse-backup", "demo-reset", "migrate"]);
	});

	it("labels the backup pods the NetworkPolicy admits", () => {
		const job = documents(env, "backup.yaml").find((d) => d.kind === "CronJob");
		expect(job.spec.jobTemplate.spec.template.metadata.labels).toMatchObject({ app: "shield360", component: "clickhouse-backup" });
	});
});
