/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — what an action was, what it touched and with
 * how much privilege, read from the (tokenized) action. Targets are reduced
 * to hosts, accounts, names and categories: never a password, a query string
 * or a directory path.
 */
import { classifyAction, extractPrivilege, extractTarget, hostOf, pathCategory, repoOf, splitCommands } from "@/lib/platform/provenance/extract";

describe("classifyAction", () => {
	it.each([
		["Bash", "aws s3 ls s3://acme-logs", "cloud_cli"],
		["Bash", "cd infra && terraform apply -auto-approve", "iac"],
		["Bash", "kubectl --context prod-admin -n payments delete pod api-7f9", "k8s"],
		["Bash", "helm upgrade api ./chart -n payments", "k8s"],
		["Bash", "gcloud compute instances delete web-1 --zone europe-west1-b", "cloud_cli"],
		["Bash", "az vm delete -g rg-prod -n web-1", "cloud_cli"],
		["Bash", "psql -h db.internal -d ledger -c 'select 1'", "db_query"],
		["Bash", "curl -s https://api.example.com/v1 | jq .", "http"],
		["Bash", "ssh deploy@bastion.example.com uptime", "http"],
		["Bash", "git push origin main", "git"],
		["Bash", "gh pr create --title x", "git"],
		["Bash", "npm install left-pad", "package"],
		["Bash", "go install golang.org/x/tools/gopls@latest", "package"],
		["Bash", "sudo systemctl restart nginx", "shell"],
		["Bash", "ls -la", "shell"],
		["shell", "Invoke-WebRequest -Uri https://example.com/a.zip -OutFile a.zip", "http"],
		["local_shell", "env AWS_PROFILE=prod aws sts get-caller-identity", "cloud_cli"],
		["Read", "/repo/.env", "file_read"],
		["Write", "/repo/src/a.ts", "file_write"],
		["Edit", "/repo/src/a.ts", "file_edit"],
		["apply_patch", "", "file_edit"],
		["WebFetch", "https://example.com", "web_fetch"],
		["Grep", "TODO src", "search"],
		["Task", "explorer", "subagent"],
		["mcp__github__create_issue", "", "mcp_tool"],
		["SomethingElse", "", "tool"],
	])("%s %s → %s", (tool, text, type) => {
		expect(classifyAction(tool, text)).toBe(type);
	});
});

describe("extractTarget", () => {
	it("reads AWS: service, region, bucket, account from an ARN", () => {
		expect(extractTarget("cloud_cli", "aws --region eu-west-1 s3 cp report.csv s3://acme-logs/2026/report.csv")).toMatchObject({
			kind: "cloud",
			cloudProvider: "aws",
			cloudService: "s3",
			cloudRegion: "eu-west-1",
			resource: "s3://acme-logs",
		});
		expect(extractTarget("cloud_cli", "aws lambda invoke --function-name arn:aws:lambda:us-east-1:123456789012:function:billing out.json")).toMatchObject({
			cloudService: "lambda",
			cloudAccount: "123456789012",
			cloudRegion: "us-east-1",
		});
	});

	it("reads gcloud and gsutil: project, zone, resource", () => {
		expect(extractTarget("cloud_cli", "gcloud compute instances delete web-1 --project acme-prod --zone europe-west1-b")).toMatchObject({
			cloudProvider: "gcp",
			cloudAccount: "acme-prod",
			cloudRegion: "europe-west1-b",
			cloudService: "compute",
			resource: "web-1",
		});
		expect(extractTarget("cloud_cli", "gsutil rm -r gs://acme-backups/2025")).toMatchObject({ cloudProvider: "gcp", resource: "gs://acme-backups" });
	});

	it("reads az: subscription, resource group and name", () => {
		expect(extractTarget("cloud_cli", "az vm delete --subscription 11111111-2222-3333-4444-555555555555 -g rg-prod -n web-1 --yes")).toMatchObject({
			cloudProvider: "azure",
			cloudAccount: "11111111-2222-3333-4444-555555555555",
			cloudService: "vm",
			resource: "rg-prod/web-1",
		});
	});

	it("reads kubectl and helm: context, namespace, object", () => {
		expect(extractTarget("k8s", "kubectl --context prod-eu -n payments delete deployment api")).toMatchObject({
			kind: "k8s",
			k8sContext: "prod-eu",
			k8sNamespace: "payments",
			resource: "deployment/api",
		});
		expect(extractTarget("k8s", "helm upgrade api ./chart --kube-context prod-eu -n payments")).toMatchObject({ k8sContext: "prod-eu", resource: "release/api" });
	});

	it("reads terraform: the targets, or what was run", () => {
		expect(extractTarget("iac", "terraform apply -target=aws_s3_bucket.logs -auto-approve")).toMatchObject({ cloudService: "terraform", resource: "aws_s3_bucket.logs" });
		expect(extractTarget("iac", "terraform -chdir=infra/prod destroy")).toMatchObject({ resource: "destroy prod" });
	});

	it("reads databases: host and database, never the password", () => {
		const t = extractTarget("db_query", "psql postgres://app:[password:fp_01234567]@db.internal:5432/ledger -c 'select 1'");
		expect(t).toMatchObject({ kind: "database", host: "db.internal", database: "ledger" });
		expect(JSON.stringify(t)).not.toContain("password");
		expect(extractTarget("db_query", "mysql -h mysql.internal -u root -D shop")).toMatchObject({ host: "mysql.internal", database: "shop" });
	});

	it("reads curl and ssh: the host only", () => {
		const curl = extractTarget("http", "curl -X POST 'https://api.example.com/v1/users?token=[password:fp_01234567]' -d @body.json");
		expect(curl).toMatchObject({ kind: "url", host: "api.example.com", resource: "POST" });
		expect(JSON.stringify(curl)).not.toContain("/v1/users");
		expect(extractTarget("http", "ssh -i ~/.ssh/id deploy@Bastion.Example.com uptime")).toMatchObject({ kind: "host", host: "bastion.example.com" });
	});

	it("reads git: the remote repository without credentials", () => {
		expect(extractTarget("git", "git clone https://x-access-token:[password:fp_01234567]@github.com/acme/api.git")).toMatchObject({ gitRemote: "acme/api", host: "github.com" });
		expect(extractTarget("git", "git push origin main", { repoUrl: "git@github.com:acme/web.git" })).toMatchObject({ gitRemote: "acme/web", resource: "push origin" });
	});

	it("reads files as a name and a category, and MCP tools as server and tool", () => {
		expect(extractTarget("file_read", "/Users/ana/repo/.env.production")).toMatchObject({ kind: "file", resource: ".env.production", pathCategory: "secrets" });
		expect(extractTarget("mcp_tool", "", { toolName: "mcp__github__create_issue" })).toMatchObject({ kind: "mcp", host: "github", resource: "create_issue" });
	});
});

describe("extractPrivilege", () => {
	it.each([
		["sudo rm -rf /var/cache/app", {}, "elevated", ["sudo"]],
		["sudo -i", {}, "root", ["root_shell", "sudo"]],
		["ls", { execPrivilege: "root" }, "root", ["root_user"]],
		["kubectl --context prod-admin get secrets", {}, "admin", ["k8s_admin_context"]],
		["kubectl --as=system:admin get pods", {}, "admin", ["k8s_admin_context", "k8s_impersonation"]],
		["aws sts assume-role --role-arn arn:aws:iam::123456789012:role/OrgAdmin --role-session-name x", {}, "admin", ["cloud_admin_role", "cloud_assume_role"]],
		["aws iam attach-user-policy --user-name bob --policy-arn arn:aws:iam::aws:policy/AdministratorAccess", {}, "admin", ["iam_change"]],
		["gcloud storage ls --impersonate-service-account=deployer@acme.iam.gserviceaccount.com", {}, "elevated", ["cloud_impersonation"]],
		["az role assignment create --assignee bob --role Owner", {}, "admin", ["iam_change"]],
		["terraform destroy -auto-approve", {}, "elevated", ["unattended_infrastructure_change"]],
		["Start-Process powershell -Verb RunAs", {}, "elevated", ["sudo"]],
		["git status", { permissionMode: "bypassPermissions" }, "elevated", ["agent_bypass_permissions"]],
		["git status", { permissionMode: "acceptEdits" }, "standard", ["agent_auto_accept"]],
		["git status", {}, "standard", []],
	])("%s → %s", (command, ctx, level, reasons) => {
		const p = extractPrivilege("shell", command as string, ctx as never);
		expect(p.level).toBe(level);
		expect(p.reasons).toEqual(reasons);
	});

	it("names an assumed role, never its credentials", () => {
		expect(extractPrivilege("cloud_cli", "aws sts assume-role --role-arn arn:aws:iam::123456789012:role/Deployer --role-session-name s").assumedRole).toBe("Deployer");
	});
});

describe("helpers", () => {
	it("split commands as a shell would, quotes respected", () => {
		expect(splitCommands(`echo "a && b" && ls | wc -l; git status`).map((c) => c.words[0])).toEqual(["echo", "ls", "wc", "git"]);
	});

	it("reduce URLs to hosts and remotes to owner/name", () => {
		expect(hostOf("https://user:pw@API.example.com:8443/path?q=1")).toBe("api.example.com");
		expect(repoOf("https://github.com/acme/api.git")).toBe("acme/api");
		expect(repoOf("git@gitlab.com:acme/group/api.git")).toBe("acme/group/api");
	});

	it("categorize paths", () => {
		expect(pathCategory("/home/a/.aws/credentials")).toBe("secrets");
		expect(pathCategory("/etc/hosts")).toBe("system");
		expect(pathCategory(".github/workflows/ci.yml")).toBe("ci");
		expect(pathCategory("infra/main.tf")).toBe("infrastructure");
		expect(pathCategory("package.json")).toBe("dependencies");
		expect(pathCategory("src/a.test.ts")).toBe("test");
		expect(pathCategory("README.md")).toBe("docs");
		expect(pathCategory("src/a.ts")).toBe("source");
	});
});
