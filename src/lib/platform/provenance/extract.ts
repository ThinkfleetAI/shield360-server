// SHIELD: activity provenance — what an action was, what it touched and with
// how much privilege, read from the action itself.
//
// Everything here works on tokenized text (tokenize.ts): a credential is a
// token by the time it gets here, and the target is reduced further — a URL to
// its host, a file to its name and a category — so a target never carries a
// path's directories, a query string or a password.
//
// Commands are read the way a shell would split them (quotes respected; `&&`,
// `||`, `;` and `|` separate commands) and the most significant command in a
// compound one decides the type and target: `cd infra && terraform apply`
// is infrastructure, not a change of directory.

export const ACTION_TYPES = [
	"shell",
	"file_read",
	"file_write",
	"file_edit",
	"http",
	"db_query",
	"mcp_tool",
	"cloud_cli",
	"k8s",
	"iac",
	"git",
	"package",
	"search",
	"web_fetch",
	"subagent",
	"model_call",
	"ai_request",
	"tool",
	/** The session itself: its outcome and totals (not an action; used for roll-ups). */
	"session",
	/** A person's answer to a permission prompt (joined to the action by tool-call id). */
	"approval",
	// SHIELD: NVIDIA OpenShell sandboxes — a connection or request the
	// sandbox's policy decided, a process it started, a policy it loaded.
	// Their own types, so a sandbox's traffic is not counted as an agent's
	// network requests (ROI, adoption).
	"network",
	"process",
	"policy",
	"other",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const PRIVILEGE_LEVELS = ["standard", "elevated", "admin", "root"] as const;
export type PrivilegeLevel = (typeof PRIVILEGE_LEVELS)[number];

export type Target = {
	/** host | url | database | k8s | cloud | git | file | mcp | model | "" */
	kind: string;
	host: string;
	resource: string;
	database: string;
	cloudProvider: string;
	cloudAccount: string;
	cloudRegion: string;
	cloudService: string;
	k8sContext: string;
	k8sNamespace: string;
	gitRemote: string;
	pathCategory: string;
};

export const emptyTarget = (): Target => ({
	kind: "",
	host: "",
	resource: "",
	database: "",
	cloudProvider: "",
	cloudAccount: "",
	cloudRegion: "",
	cloudService: "",
	k8sContext: "",
	k8sNamespace: "",
	gitRemote: "",
	pathCategory: "",
});

export type Privilege = { level: PrivilegeLevel; reasons: string[]; assumedRole: string; cloudIdentity: string };

// ---------------------------------------------------------------------------
// Splitting commands

type Command = { words: string[]; text: string };

/** Splits a command line into commands and their words, respecting quotes. Bounded. */
export function splitCommands(line: string): Command[] {
	const out: Command[] = [];
	let words: string[] = [];
	let word = "";
	let quote: string | null = null;
	let start = 0;
	let hasWord = false;
	const text = line.slice(0, 8192);
	const flushWord = () => {
		if (hasWord) words.push(word);
		word = "";
		hasWord = false;
	};
	const flushCommand = (end: number) => {
		flushWord();
		if (words.length) out.push({ words, text: text.slice(start, end).trim() });
		words = [];
	};
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i];
		if (quote) {
			if (c === quote) quote = null;
			else word += c;
			continue;
		}
		if (c === "'" || c === '"') {
			quote = c;
			hasWord = true;
			continue;
		}
		if (c === "&" && text[i + 1] === "&") {
			flushCommand(i);
			i += 1;
			start = i + 1;
			continue;
		}
		if (c === "|" || c === ";" || c === "\n") {
			flushCommand(i);
			if (c === "|" && text[i + 1] === "|") i += 1;
			start = i + 1;
			continue;
		}
		if (c === " " || c === "\t") {
			flushWord();
			continue;
		}
		word += c;
		hasWord = true;
	}
	flushCommand(text.length);
	return out;
}

const WRAPPERS = new Set(["sudo", "doas", "env", "time", "nohup", "exec", "command", "gsudo", "runas", "nice", "xargs", "watch"]);

/** The program a command runs, past `sudo`, `env`, `VAR=value` and the like. */
function program(words: string[]): { name: string; args: string[]; wrappers: string[] } {
	const wrappers: string[] = [];
	let i = 0;
	while (i < words.length) {
		const w = words[i];
		const base = basename(w).toLowerCase();
		if (WRAPPERS.has(base)) {
			wrappers.push(base);
			i += 1;
			// sudo -u user / sudo -E: skip its own flags.
			while (i < words.length && words[i].startsWith("-")) {
				if (/^-(?:u|g|U|C|h|p)$/.test(words[i])) i += 1;
				i += 1;
			}
			continue;
		}
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
			i += 1;
			continue;
		}
		break;
	}
	const name = i < words.length ? basename(words[i]).toLowerCase().replace(/\.exe$/, "") : "";
	return { name, args: words.slice(i + 1), wrappers };
}

function basename(path: string): string {
	const parts = path.split(/[\\/]/);
	return parts[parts.length - 1] || path;
}

// ---------------------------------------------------------------------------
// Classifying

const PROGRAM_TYPES: [ActionType, Set<string>][] = [
	["cloud_cli", new Set(["aws", "gcloud", "gsutil", "bq", "az", "doctl", "oci", "aliyun", "ibmcloud", "flyctl", "heroku", "vercel", "netlify", "wrangler"])],
	["k8s", new Set(["kubectl", "helm", "oc", "k9s", "kustomize", "kubectx", "kubens", "eksctl", "minikube", "kind"])],
	["iac", new Set(["terraform", "tofu", "terragrunt", "pulumi", "cdk", "cdktf", "ansible-playbook", "ansible", "packer"])],
	["db_query", new Set(["psql", "mysql", "mysqldump", "mysqladmin", "sqlite3", "mongosh", "mongo", "redis-cli", "clickhouse-client", "clickhouse", "sqlcmd", "pg_dump", "pg_restore", "cqlsh", "snowsql", "duckdb", "invoke-sqlcmd"])],
	["http", new Set(["curl", "wget", "http", "https", "httpie", "xh", "ssh", "scp", "sftp", "rsync", "nc", "telnet", "ftp", "invoke-webrequest", "invoke-restmethod", "iwr", "irm", "grpcurl"])],
	["git", new Set(["git", "gh", "glab", "hub"])],
	["package", new Set(["npm", "pnpm", "yarn", "npx", "pip", "pip3", "uv", "poetry", "pipx", "cargo", "brew", "apt", "apt-get", "yum", "dnf", "apk", "gem", "bundle", "composer", "choco", "winget", "conda"])],
];

const TYPE_RANK: ActionType[] = ["cloud_cli", "k8s", "iac", "db_query", "http", "git", "package", "shell"];

function programType(name: string, args: string[]): ActionType {
	if (name === "go" && /^(?:get|install)$/.test(args[0] || "")) return "package";
	if (name === "rsync" && !args.some((a) => /^[^\s/]+:/.test(a) || a.includes("::"))) return "shell";
	for (const [type, names] of PROGRAM_TYPES) if (names.has(name)) return type;
	return "shell";
}

/** The most significant command in a line, with its type. */
function significant(line: string): { type: ActionType; name: string; args: string[]; wrappers: string[]; all: Command[] } {
	const all = splitCommands(line);
	let best: { type: ActionType; name: string; args: string[]; wrappers: string[] } = { type: "shell", name: "", args: [], wrappers: [] };
	let bestRank = TYPE_RANK.length;
	for (const command of all) {
		const p = program(command.words);
		const type = programType(p.name, p.args);
		const rank = TYPE_RANK.indexOf(type);
		if (rank < bestRank || (rank === bestRank && !best.name)) {
			best = { type, ...p };
			bestRank = rank;
		}
	}
	return { ...best, all };
}

const SHELL_TOOLS = /^(?:bash|shell|local_shell|run_shell_command|run_terminal_cmd|terminal|exec|exec_command|command|powershell|cmd)$/i;
const READ_TOOLS = /^(?:read|read_file|view|cat|open_file|notebookread|ls|list_dir|list_files)$/i;
const WRITE_TOOLS = /^(?:write|write_file|create_file|create|save_file)$/i;
const EDIT_TOOLS = /^(?:edit|multiedit|notebookedit|apply_patch|str_replace|str_replace_editor|edit_file|replace|patch|search_replace)$/i;
const SEARCH_TOOLS = /^(?:grep|glob|search|codebase_search|file_search|grep_search|find|websearch|web_search|ripgrep)$/i;
const FETCH_TOOLS = /^(?:webfetch|web_fetch|fetch|browse|open_url|http_request)$/i;
const SUBAGENT_TOOLS = /^(?:task|agent|subagent|spawn_agent|delegate)$/i;

/**
 * The kind of action: from the tool's name where that says it, from the
 * command where the tool runs commands.
 */
export function classifyAction(toolName: string | undefined, text: string | undefined): ActionType {
	const tool = (toolName || "").trim();
	if (/^mcp__|^mcp[._:]/i.test(tool)) return "mcp_tool";
	if (READ_TOOLS.test(tool)) return "file_read";
	if (WRITE_TOOLS.test(tool)) return "file_write";
	if (EDIT_TOOLS.test(tool)) return "file_edit";
	if (FETCH_TOOLS.test(tool)) return "web_fetch";
	if (SEARCH_TOOLS.test(tool)) return "search";
	if (SUBAGENT_TOOLS.test(tool)) return "subagent";
	if (SHELL_TOOLS.test(tool) || (!tool && text)) return text ? significant(text).type : "shell";
	return tool ? "tool" : "other";
}

// ---------------------------------------------------------------------------
// Targets

function flagValue(args: string[], ...names: string[]): string {
	for (let i = 0; i < args.length; i += 1) {
		const a = args[i];
		for (const name of names) {
			if (a === name && i + 1 < args.length) return args[i + 1];
			if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
			// -nfoo for short flags
			if (name.length === 2 && name.startsWith("-") && !name.startsWith("--") && a.startsWith(name) && a.length > 2 && !a.startsWith("--")) return a.slice(2);
		}
	}
	return "";
}

/** Positional words (flags and their values skipped, roughly). */
function positionals(args: string[], valued: Set<string>): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const a = args[i];
		if (a.startsWith("-")) {
			if (!a.includes("=") && valued.has(a)) i += 1;
			continue;
		}
		out.push(a);
	}
	return out;
}

/** A URL's host, nothing else; "" when it is not a URL. */
export function hostOf(value: string): string {
	const m = /^[a-z][a-z0-9+.-]{1,20}:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)/i.exec(value.trim());
	if (!m) return "";
	return m[1].toLowerCase().slice(0, 253);
}

function arnParts(arn: string): { service: string; region: string; account: string; resource: string } | null {
	const m = /^arn:aws[a-z-]*:([a-z0-9-]+):([a-z0-9-]*):(\d{12})?:(.+)$/.exec(arn);
	if (!m) return null;
	return { service: m[1], region: m[2], account: m[3] || "", resource: m[4].slice(0, 256) };
}

function firstArn(args: string[]): string {
	return args.find((a) => a.startsWith("arn:aws")) || "";
}

const AWS_VALUED = new Set(["--profile", "--region", "--output", "--query", "--endpoint-url", "--cli-input-json", "--color"]);
const AWS_RESOURCE_FLAGS = [
	"--bucket",
	"--function-name",
	"--instance-ids",
	"--instance-id",
	"--cluster",
	"--cluster-name",
	"--name",
	"--table-name",
	"--stack-name",
	"--db-instance-identifier",
	"--repository-name",
	"--queue-url",
	"--topic-arn",
	"--secret-id",
	"--role-name",
	"--user-name",
	"--policy-arn",
	"--key-id",
	"--log-group-name",
	"--role-arn",
	"--resource-arn",
];

function awsTarget(args: string[], t: Target): void {
	t.kind = "cloud";
	t.cloudProvider = "aws";
	t.cloudRegion = flagValue(args, "--region");
	const pos = positionals(args, AWS_VALUED);
	t.cloudService = pos[0] || "";
	const s3 = args.find((a) => /^s3:\/\//i.test(a));
	if (s3) t.resource = `s3://${s3.slice(5).split("/")[0]}`;
	if (!t.resource) {
		for (const flag of AWS_RESOURCE_FLAGS) {
			const v = flagValue(args, flag);
			if (v) {
				t.resource = v.slice(0, 256);
				break;
			}
		}
	}
	const arn = arnParts(firstArn(args) || t.resource);
	if (arn) {
		t.cloudAccount = arn.account;
		if (!t.cloudRegion) t.cloudRegion = arn.region;
	}
	if (t.cloudService === "eks" && !t.resource) t.resource = flagValue(args, "--name");
}

const GCLOUD_VERBS = new Set(["create", "delete", "describe", "deploy", "update", "ssh", "get-credentials", "add-iam-policy-binding", "remove-iam-policy-binding", "set-iam-policy", "start", "stop", "reset", "resize", "call", "logs", "browse", "scp", "connect"]);
const GCLOUD_VALUED = new Set(["--project", "--zone", "--region", "--account", "--format", "--filter", "--location", "--impersonate-service-account", "--configuration"]);

function gcloudTarget(name: string, args: string[], t: Target): void {
	t.kind = "cloud";
	t.cloudProvider = "gcp";
	t.cloudAccount = flagValue(args, "--project");
	t.cloudRegion = flagValue(args, "--region", "--zone", "--location");
	if (name === "gsutil") {
		t.cloudService = "storage";
		const gs = args.find((a) => /^gs:\/\//i.test(a));
		if (gs) t.resource = `gs://${gs.slice(5).split("/")[0]}`;
		return;
	}
	if (name === "bq") {
		t.cloudService = "bigquery";
		const pos = positionals(args, GCLOUD_VALUED);
		const ref = pos.slice(1).find((p) => /^[\w-]+(?::[\w-]+)?\.[\w$-]+/.test(p) || /^[\w-]+:[\w-]+/.test(p));
		if (ref) t.resource = ref.slice(0, 256);
		return;
	}
	const pos = positionals(args, GCLOUD_VALUED);
	if (pos[0] === "config" && pos[1] === "set" && pos[2] === "project" && pos[3]) t.cloudAccount = pos[3];
	t.cloudService = pos[0] === "beta" || pos[0] === "alpha" ? pos[1] || "" : pos[0] || "";
	const verb = pos.findIndex((p) => GCLOUD_VERBS.has(p));
	if (verb >= 0 && pos[verb + 1]) t.resource = pos[verb + 1].slice(0, 256);
	const gs = args.find((a) => /^gs:\/\//i.test(a));
	if (gs) t.resource = `gs://${gs.slice(5).split("/")[0]}`;
}

const AZ_VALUED = new Set(["--name", "-n", "--resource-group", "-g", "--subscription", "--location", "-l", "--output", "-o", "--query"]);

function azTarget(args: string[], t: Target): void {
	t.kind = "cloud";
	t.cloudProvider = "azure";
	t.cloudAccount = flagValue(args, "--subscription");
	t.cloudRegion = flagValue(args, "--location", "-l");
	const pos = positionals(args, AZ_VALUED);
	t.cloudService = pos[0] || "";
	const group = flagValue(args, "--resource-group", "-g");
	const name = flagValue(args, "--name", "-n");
	t.resource = [group, name].filter(Boolean).join("/").slice(0, 256);
	const scope = flagValue(args, "--scope", "--ids");
	if (!t.resource && scope) t.resource = scope.slice(0, 256);
	const sub = /\/subscriptions\/([0-9a-f-]{36})/i.exec(scope || "");
	if (sub && !t.cloudAccount) t.cloudAccount = sub[1];
}

const KUBE_VALUED = new Set(["-n", "--namespace", "--context", "--kube-context", "--kubeconfig", "-f", "--filename", "-o", "--output", "-l", "--selector", "-c", "--container", "--as", "--cluster", "--user"]);
const KUBE_VERBS = new Set(["get", "describe", "delete", "apply", "create", "edit", "patch", "exec", "logs", "scale", "rollout", "port-forward", "cp", "label", "annotate", "drain", "cordon", "uncordon", "taint", "replace", "set", "expose", "run", "debug", "attach", "top", "auth"]);

function kubeTarget(name: string, args: string[], t: Target): void {
	t.kind = "k8s";
	t.k8sContext = flagValue(args, "--context", "--kube-context");
	t.k8sNamespace = flagValue(args, "--namespace", "-n");
	t.cloudService = name;
	const pos = positionals(args, KUBE_VALUED);
	if (name === "helm") {
		// helm install|upgrade|uninstall <release> [chart]
		if (pos[1]) t.resource = `release/${pos[1]}`.slice(0, 256);
		return;
	}
	if (name === "kubectl" && pos[0] === "config" && pos[1] === "use-context" && pos[2]) {
		t.k8sContext = pos[2];
		return;
	}
	const verb = pos.findIndex((p) => KUBE_VERBS.has(p));
	if (verb >= 0) {
		const kind = pos[verb + 1] || "";
		const object = pos[verb + 2] || "";
		if (kind.includes("/")) t.resource = kind;
		else if (kind && object) t.resource = `${kind}/${object}`;
		else t.resource = kind;
		t.resource = t.resource.slice(0, 256);
	}
	const file = flagValue(args, "-f", "--filename");
	if (!t.resource && file) t.resource = basename(file);
}

function iacTarget(name: string, args: string[], t: Target): void {
	t.kind = "cloud";
	t.cloudService = name;
	const targets = args.filter((a) => a.startsWith("-target=")).map((a) => a.slice(8));
	const verb = args.find((a) => !a.startsWith("-")) || "";
	const dir = flagValue(args, "-chdir");
	t.resource = (targets.length ? targets.join(",") : [verb, dir && basename(dir)].filter(Boolean).join(" ")).slice(0, 256);
	const workspace = args[0] === "workspace" ? args[2] || "" : "";
	if (workspace) t.resource = `workspace/${workspace}`;
}

const DB_PROGRAMS_HOST_FLAGS: Record<string, { host: string[]; db: string[] }> = {
	psql: { host: ["-h", "--host"], db: ["-d", "--dbname"] },
	pg_dump: { host: ["-h", "--host"], db: ["-d", "--dbname"] },
	pg_restore: { host: ["-h", "--host"], db: ["-d", "--dbname"] },
	mysql: { host: ["-h", "--host"], db: ["-D", "--database"] },
	mysqldump: { host: ["-h", "--host"], db: [] },
	mysqladmin: { host: ["-h", "--host"], db: [] },
	"redis-cli": { host: ["-h"], db: ["-n"] },
	"clickhouse-client": { host: ["--host", "-h"], db: ["--database", "-d"] },
	clickhouse: { host: ["--host", "-h"], db: ["--database", "-d"] },
	sqlcmd: { host: ["-S"], db: ["-d"] },
	"invoke-sqlcmd": { host: ["-ServerInstance"], db: ["-Database"] },
	cqlsh: { host: [], db: ["-k", "--keyspace"] },
	mongosh: { host: ["--host"], db: [] },
	mongo: { host: ["--host"], db: [] },
};

function dbTarget(name: string, args: string[], t: Target): void {
	t.kind = "database";
	t.cloudService = name;
	const url = args.find((a) => /^[a-z][a-z0-9+.-]{1,20}:\/\//i.test(a));
	if (url) {
		t.host = hostOf(url);
		const path = /^[a-z][a-z0-9+.-]{1,20}:\/\/[^/]+\/([^?#\s]+)/i.exec(url);
		if (path) t.database = decodeSafe(path[1].split("/")[0]);
	}
	const flags = DB_PROGRAMS_HOST_FLAGS[name];
	if (flags) {
		if (!t.host && flags.host.length) t.host = flagValue(args, ...flags.host).toLowerCase();
		if (!t.database && flags.db.length) t.database = flagValue(args, ...flags.db);
	}
	if (!t.database && (name === "sqlite3" || name === "duckdb")) {
		const file = args.find((a) => !a.startsWith("-"));
		if (file) t.database = basename(file);
	}
	if (!t.database && (name === "mysql" || name === "mysqldump" || name === "psql")) {
		const pos = positionals(args, new Set(["-h", "--host", "-u", "-U", "--user", "-p", "-P", "--port", "-e", "-c", "--command", "-f", "-d", "-D"]));
		if (pos[0] && !pos[0].includes("://")) t.database = pos[0];
	}
	if (t.host && t.host.includes(",")) t.host = t.host.split(",")[0];
	t.host = t.host.replace(/:\d+$/, "").slice(0, 253);
	t.database = t.database.slice(0, 128);
}

function decodeSafe(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

function httpTarget(name: string, args: string[], t: Target): void {
	if (/^(?:ssh|scp|sftp|rsync|telnet|nc|ftp)$/.test(name)) {
		t.kind = "host";
		const pos = positionals(args, new Set(["-i", "-p", "-P", "-l", "-o", "-F", "-J", "-L", "-R", "-D", "-e", "-c", "-m", "-b", "-W", "-w"]));
		const remote = pos.find((p) => /^[^/\s]+@[^\s]+/.test(p) || /^[^/\s]+:/.test(p)) || pos[0] || "";
		const host = remote.includes("://") ? hostOf(remote) : remote.replace(/^[^@]*@/, "").split(":")[0];
		t.host = host.toLowerCase().slice(0, 253);
		return;
	}
	t.kind = "url";
	const url = args.find((a) => /^[a-z][a-z0-9+.-]{1,20}:\/\//i.test(a)) || args.find((a) => /^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(a)) || "";
	t.host = url.includes("://") ? hostOf(url) : url.split("/")[0].split(":")[0].toLowerCase();
	const method = flagValue(args, "-X", "--request", "-Method");
	if (method) t.resource = method.toUpperCase().slice(0, 16);
}

function gitTarget(name: string, args: string[], t: Target, ctx: TargetContext): void {
	t.kind = "git";
	t.cloudService = name;
	const pos = positionals(args, new Set(["-C", "-c", "--repo", "-R", "-b", "-m", "--branch", "--message", "--title", "--body", "-t"]));
	if (name === "gh" || name === "glab") {
		const repo = flagValue(args, "--repo", "-R");
		t.resource = [pos[0], pos[1]].filter(Boolean).join(" ").slice(0, 128);
		t.gitRemote = repo || repoOf(ctx.repoUrl);
		t.host = name === "gh" ? "github.com" : "gitlab.com";
		return;
	}
	const verb = pos[0] || "";
	t.resource = verb;
	const url = args.find((a) => /^(?:[a-z][a-z0-9+.-]{1,20}:\/\/|[\w.-]+@[\w.-]+:)/i.test(a));
	if (url) {
		t.gitRemote = repoOf(url);
		t.host = url.includes("://") ? hostOf(url) : url.replace(/^[^@]*@/, "").split(":")[0].toLowerCase();
	} else {
		t.gitRemote = repoOf(ctx.repoUrl);
		t.host = ctx.repoUrl ? (ctx.repoUrl.includes("://") ? hostOf(ctx.repoUrl) : ctx.repoUrl.replace(/^[^@]*@/, "").split(":")[0].toLowerCase()) : "";
		if ((verb === "push" || verb === "fetch" || verb === "pull") && pos[1]) t.resource = `${verb} ${pos[1]}`;
	}
}

/** owner/name of a git remote, without credentials or scheme. */
export function repoOf(url: string | undefined): string {
	if (!url) return "";
	const m = /^(?:[a-z][a-z0-9+.-]{1,20}:\/\/(?:[^@/]*@)?[^/]+\/|[\w.-]+@[\w.-]+:)([^?#\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
	return m ? m[1].slice(0, 200) : "";
}

const SECRET_FILES = /(?:^|[\\/])(?:\.env(?:\.[\w.-]+)?|[^\\/]*\.pem|[^\\/]*\.key|[^\\/]*\.p12|[^\\/]*\.pfx|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|\.npmrc|\.pypirc|\.netrc|\.pgpass|credentials(?:\.json)?|secrets?\.(?:ya?ml|json|toml)|\.git-credentials|kubeconfig)$|[\\/]\.(?:aws|ssh|kube|gnupg|docker)[\\/]/i;
const CI_FILES = /(?:^|[\\/])(?:\.github[\\/]workflows|\.gitlab-ci\.yml|\.circleci|Jenkinsfile|azure-pipelines\.yml|\.buildkite)/i;
const INFRA_FILES = /\.(?:tf|tfvars|hcl)$|(?:^|[\\/])(?:Dockerfile|docker-compose\.ya?ml|Chart\.yaml|values\.ya?ml|kustomization\.ya?ml|serverless\.ya?ml|template\.ya?ml|cdk\.json|Pulumi\.ya?ml)$|[\\/](?:k8s|kubernetes|helm|manifests|deploy|terraform|infra)[\\/]/i;
const DEPENDENCY_FILES = /(?:^|[\\/])(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|go\.(?:mod|sum)|requirements[\w.-]*\.txt|Pipfile(?:\.lock)?|pyproject\.toml|poetry\.lock|Cargo\.(?:toml|lock)|Gemfile(?:\.lock)?|composer\.(?:json|lock)|pom\.xml|build\.gradle(?:\.kts)?)$/i;
const SYSTEM_PATHS = /^(?:\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/var\/|\/boot\/|\/sys\/|\/proc\/|\/root\/|[A-Za-z]:\\Windows\\|[A-Za-z]:\\Program Files)/i;
const TEST_FILES = /(?:^|[\\/])(?:__tests__|tests?|spec)[\\/]|[._-](?:test|spec)\.[a-z]+$/i;
const DOC_FILES = /\.(?:md|mdx|rst|txt|adoc)$/i;
const CONFIG_FILES = /\.(?:ya?ml|json|toml|ini|cfg|conf|properties|xml)$|(?:^|[\\/])\.[\w-]+rc$/i;
const SOURCE_FILES = /\.(?:[jt]sx?|mjs|cjs|go|py|rb|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|php|scala|sh|bash|zsh|ps1|sql|vue|svelte|css|scss|html|ipynb)$/i;

/** What sort of file a path names, without the path. */
export function pathCategory(path: string): string {
	const p = path.trim();
	if (!p) return "";
	if (SECRET_FILES.test(p)) return "secrets";
	if (SYSTEM_PATHS.test(p)) return "system";
	if (CI_FILES.test(p)) return "ci";
	if (INFRA_FILES.test(p)) return "infrastructure";
	if (DEPENDENCY_FILES.test(p)) return "dependencies";
	if (TEST_FILES.test(p)) return "test";
	if (DOC_FILES.test(p)) return "docs";
	if (SOURCE_FILES.test(p)) return "source";
	if (CONFIG_FILES.test(p)) return "config";
	return "other";
}

export type TargetContext = {
	toolName?: string;
	/** The span's own facts: a URL, a server address, a database, an MCP server. */
	url?: string;
	serverAddress?: string;
	dbName?: string;
	mcpServer?: string;
	repoUrl?: string;
	filePath?: string;
};

/**
 * What an action touched. `text` is the tokenized action (or "" when actions
 * are not stored: then only what the span itself says is used).
 */
export function extractTarget(type: ActionType, text: string, ctx: TargetContext = {}): Target {
	const t = emptyTarget();
	const tool = ctx.toolName || "";
	if (type === "mcp_tool") {
		t.kind = "mcp";
		const parts = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(tool);
		t.host = (ctx.mcpServer || parts?.[1] || "").slice(0, 128);
		t.resource = (parts?.[2] || tool).slice(0, 128);
		return t;
	}
	if (type === "file_read" || type === "file_write" || type === "file_edit") {
		const path = ctx.filePath || text.split(/\s+/)[0] || "";
		t.kind = path ? "file" : "";
		t.resource = path ? basename(path).slice(0, 128) : "";
		t.pathCategory = pathCategory(path);
		return t;
	}
	if (type === "web_fetch" || type === "search") {
		const url = ctx.url || (/[a-z][a-z0-9+.-]{1,20}:\/\/\S+/i.exec(text)?.[0] ?? "");
		if (url) {
			t.kind = "url";
			t.host = hostOf(url);
		}
		return t;
	}
	if (text) {
		const s = significant(text);
		switch (s.type) {
			case "cloud_cli":
				if (s.name === "aws") awsTarget(s.args, t);
				else if (s.name === "gcloud" || s.name === "gsutil" || s.name === "bq") gcloudTarget(s.name, s.args, t);
				else if (s.name === "az") azTarget(s.args, t);
				else {
					t.kind = "cloud";
					t.cloudProvider = s.name;
					t.cloudService = positionals(s.args, new Set())[0] || "";
				}
				break;
			case "k8s":
				kubeTarget(s.name, s.args, t);
				break;
			case "iac":
				iacTarget(s.name, s.args, t);
				break;
			case "db_query":
				dbTarget(s.name, s.args, t);
				break;
			case "http":
				httpTarget(s.name, s.args, t);
				break;
			case "git":
				gitTarget(s.name, s.args, t, ctx);
				break;
			default:
				break;
		}
	}
	// What the span says itself fills what the text could not.
	if (!t.host && ctx.url) t.host = hostOf(ctx.url);
	if (!t.host && ctx.serverAddress) t.host = ctx.serverAddress.toLowerCase().slice(0, 253);
	if (!t.database && ctx.dbName) t.database = ctx.dbName.slice(0, 128);
	if (!t.kind && (t.host || t.database)) t.kind = t.database ? "database" : "host";
	return t;
}

// ---------------------------------------------------------------------------
// Privilege

export type PrivilegeContext = {
	/** coding_agent.exec.privilege from the machine (root when uid 0). */
	execPrivilege?: string;
	/** The agent's permission mode: bypassPermissions, acceptEdits, … */
	permissionMode?: string;
	k8sContext?: string;
	awsRole?: string;
	awsProfile?: string;
};

const ADMIN_NAME = /(?:^|[^a-z])(?:admin|administrator|root|owner|superuser|cluster-admin|poweruser|breakglass|break-glass)(?:[^a-z]|$)/i;
/** Does a role, profile or context name read as an administrator's? CamelCase counts as words (OrgAdmin). */
const isAdminName = (name: string) => ADMIN_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1-$2"));
const IAM_CHANGE = /^(?:attach-[\w-]*policy|put-[\w-]*policy|create-(?:user|role|access-key|policy|login-profile)|add-user-to-group|update-assume-role-policy|delete-[\w-]*policy|set-iam-policy|add-iam-policy-binding|create-key)$/;

/** How much privilege an action ran with, and why we think so. */
export function extractPrivilege(type: ActionType, text: string, ctx: PrivilegeContext = {}): Privilege {
	const reasons = new Set<string>();
	let assumedRole = "";
	let cloudIdentity = "";
	if ((ctx.execPrivilege || "").toLowerCase() === "root") reasons.add("root_user");
	const mode = (ctx.permissionMode || "").toLowerCase();
	if (/bypass|yolo|danger|full-auto|full_access|dangerously/.test(mode)) reasons.add("agent_bypass_permissions");
	else if (/acceptedits|auto[-_ ]?edit|auto-approve|autoapprove/.test(mode)) reasons.add("agent_auto_accept");
	if (ctx.k8sContext && isAdminName(ctx.k8sContext)) reasons.add("k8s_admin_context");
	if (ctx.awsRole) {
		assumedRole = ctx.awsRole;
		if (isAdminName(ctx.awsRole)) reasons.add("cloud_admin_role");
	}
	if (ctx.awsProfile && isAdminName(ctx.awsProfile)) reasons.add("cloud_admin_profile");
	if (text) {
		for (const command of splitCommands(text)) {
			const p = program(command.words);
			if (p.wrappers.some((w) => w === "sudo" || w === "doas" || w === "gsudo" || w === "runas")) reasons.add("sudo");
			if ((p.name === "su" && !p.args.includes("-c")) || (p.wrappers.includes("sudo") && (p.name === "su" || p.name === "bash" || p.name === "sh"))) reasons.add("root_shell");
			if (p.wrappers.includes("sudo") && command.words.some((w) => w === "-i" || w === "-s")) reasons.add("root_shell");
			if (p.name === "start-process" && command.words.some((w) => /^runas$/i.test(w))) reasons.add("sudo");
			if (p.name === "kubectl" || p.name === "helm" || p.name === "oc") {
				const as = flagValue(p.args, "--as");
				if (as) {
					reasons.add("k8s_impersonation");
					if (isAdminName(as) || as.startsWith("system:")) reasons.add("k8s_admin_context");
				}
				const context = flagValue(p.args, "--context", "--kube-context");
				if (context && isAdminName(context)) reasons.add("k8s_admin_context");
				if (p.args.includes("clusterrolebinding") || p.args.includes("rolebinding")) reasons.add("iam_change");
			}
			if (p.name === "aws") {
				const pos = positionals(p.args, AWS_VALUED);
				const roleArn = flagValue(p.args, "--role-arn");
				if (pos[0] === "sts" && /^assume-role/.test(pos[1] || "")) {
					reasons.add("cloud_assume_role");
					assumedRole = roleArn.split("/").pop() || assumedRole;
					if (isAdminName(assumedRole)) reasons.add("cloud_admin_role");
				}
				if (pos[0] === "iam" && IAM_CHANGE.test(pos[1] || "")) reasons.add("iam_change");
				const profile = flagValue(p.args, "--profile");
				if (profile) {
					cloudIdentity = `aws:${profile}`;
					if (isAdminName(profile)) reasons.add("cloud_admin_profile");
				}
			}
			if (p.name === "gcloud") {
				const sa = flagValue(p.args, "--impersonate-service-account");
				if (sa) {
					reasons.add("cloud_impersonation");
					cloudIdentity = `gcp:${sa}`;
				}
				const pos = positionals(p.args, GCLOUD_VALUED);
				if (pos.some((x) => IAM_CHANGE.test(x))) reasons.add("iam_change");
			}
			if (p.name === "az") {
				const pos = positionals(p.args, AZ_VALUED);
				if (pos[0] === "role" && pos[1] === "assignment" && pos[2] === "create") reasons.add("iam_change");
			}
			if (p.name === "terraform" || p.name === "tofu" || p.name === "pulumi") {
				if (p.args.some((a) => a === "destroy" || a === "-auto-approve" || a === "--yes")) reasons.add("unattended_infrastructure_change");
			}
		}
	}
	let level: PrivilegeLevel = "standard";
	if (reasons.has("root_user") || reasons.has("root_shell")) level = "root";
	else if (reasons.has("k8s_admin_context") || reasons.has("cloud_admin_role") || reasons.has("cloud_admin_profile") || reasons.has("iam_change")) level = "admin";
	// Auto-accepting edits is recorded, but is not by itself more privilege.
	else if (Array.from(reasons).some((r) => r !== "agent_auto_accept")) level = "elevated";
	void type;
	return { level, reasons: Array.from(reasons).sort(), assumedRole: assumedRole.slice(0, 128), cloudIdentity: cloudIdentity.slice(0, 256) };
}
