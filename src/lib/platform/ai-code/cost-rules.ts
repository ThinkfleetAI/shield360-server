import type { PatchHunk } from "./patch";

// Patterns in added code that cost more to run on a cloud bill than they
// need to. Every rule is a checkable shape in the text, not a guess about
// runtime: a query call inside a loop, a whole file read into memory, a list
// call with no pagination. None of them produces a dollar figure, because a
// static pattern cannot know how often the code runs. What they give the
// report is the cost driver, so a reviewer knows which line of the bill the
// pattern lands on.

export type CostDriver = "db_iops" | "memory" | "compute" | "egress" | "log_ingest" | "storage";
export type CostSeverity = "high" | "medium" | "low";

export type CostRule = {
	id: string;
	driver: CostDriver;
	severity: CostSeverity;
	title: string;
	/** `before` is the hunk lines above the added line, nearest last. `after` the lines below, nearest first. */
	test: (line: string, context: { before: string[]; after: string[]; path: string }) => boolean;
};

export type CostFinding = {
	ruleId: string;
	driver: CostDriver;
	severity: CostSeverity;
	title: string;
	line: number;
	excerpt: string;
};

const LOOP_START = /\b(for|while)\b\s*\(|^\s*for\s+\w.*\bin\b|^\s*while\b|\.(forEach|map|flatMap|filter|reduce|each)\s*\(|\bfor\s+await\b/;
const QUERY_CALL =
	/\b(await\s+)?[\w.$]*\.(find|findOne|findMany|findAll|findFirst|findUnique|findById|query|execute|exec|get|fetch|select|aggregate|count|load|scan|getItem|batchGet|send)\s*\(|\.objects\.(get|filter|all|first)\s*\(|\b(SELECT|INSERT|UPDATE|DELETE)\b\s+[\w*]/i;
const CLIENT_CTOR =
	/\bnew\s+(S3Client|S3|DynamoDBClient|DynamoDB|DocumentClient|SecretsManagerClient|SQSClient|SNSClient|LambdaClient|KinesisClient|BigQuery|Storage|PubSub|Firestore|BlobServiceClient|CosmosClient|ServiceBusClient|PrismaClient|Pool|Client|MongoClient|Redis|Cluster|Kafka|Producer)\s*\(|\bboto3\.(client|resource)\s*\(|\bpsycopg2\.connect\(|\bcreate_engine\(|\bmysql\.connector\.connect\(/;
const FUNCTION_START = /\b(function|def|async|export|=>|handler|lambda_handler|public|private|protected|static)\b/;
const LIST_CALL = /\b(list_objects_v2|listObjectsV2|listObjects|list_objects|list_blobs|listBlobs|list_tables|listTables|scan|list_secrets|listQueues|list_queues|list_functions)\s*\(/;
const PAGINATED = /\b(ContinuationToken|NextToken|paginator|Paginator|MaxKeys|MaxItems|page_size|pageSize|Marker|nextToken|StartAfter|ExclusiveStartKey|max_keys|limit)\b/i;
const WHOLE_FILE = /\b(readFileSync|readFile)\s*\(|\.read\(\)\s*$|\.read_text\(\)|\.read_bytes\(\)|\.readlines\(\)|json\.load\(\s*open\(|\bopen\([^)]*\)\.read\(\)|\.toBuffer\(\)|\.arrayBuffer\(\)/;
const LOG_CALL = /\b(console\.(log|info|debug|warn)|logger\.(info|debug|warn)|logging\.(info|debug|warning)|log\.(Printf|Println|Info|Debug)|print)\s*\(/;
const RETRY_LOOP = /\b(for|while)\b.*\b(retry|retries|attempt|attempts)\b|\bfor\s+\w+\s+in\s+range\(\s*\w*(retries|attempts|max_retries|MAX_RETRIES)\w*\s*\)/i;
const BACKOFF = /\b(sleep|backoff|setTimeout|delay|wait|jitter|Backoff|exponential)\b/i;
const UNBOUNDED_CACHE = /\b\w*(cache|memo|buffer|store)\w*\s*(:\s*[\w<>[\], ]+)?\s*=\s*(new\s+(Map|Set|Array)\s*\(\s*\)|\{\s*\}|\[\s*\]|dict\(\s*\)|set\(\s*\)|list\(\s*\))/i;
const SELECT_STAR = /\bSELECT\s+\*\s+FROM\b/i;
const UNBOUNDED_QUERY = /\.(findAll|findMany|find)\s*\(\s*\)|\.objects\.all\(\)\s*$|\.find\(\s*\{\s*\}\s*\)|\.scan\(\s*\)|\bSELECT\b(?![^;]*\bLIMIT\b)[^;]*\bFROM\b[^;]*$/i;
const LEADING_WILDCARD = /\bLIKE\s+['"]%/i;
const BLOCKING_SLEEP = /\btime\.sleep\(|\bThread\.sleep\(|\bAtomics\.wait\(|\bsleep\s+\d|\bexecSync\(/;
const SYNC_IN_HANDLER = /\b(readFileSync|writeFileSync|execSync|spawnSync|readdirSync|existsSync)\s*\(/;

function nearbyHas(pattern: RegExp, lines: string[], depth: number): boolean {
	return lines.slice(0, depth).some((line) => pattern.test(line));
}

export const COST_RULES: CostRule[] = [
	{
		id: "query.in_loop",
		driver: "db_iops",
		severity: "high",
		title: "Query inside a loop (N+1)",
		test: (line, { before }) => QUERY_CALL.test(line) && !/\bcache|memo\b/i.test(line) && nearbyHas(LOOP_START, before, 8),
	},
	{
		id: "sql.select_star",
		driver: "db_iops",
		severity: "medium",
		title: "SELECT * pulls every column",
		test: (line) => SELECT_STAR.test(line),
	},
	{
		id: "query.unbounded",
		driver: "db_iops",
		severity: "medium",
		title: "Query with no limit or filter",
		test: (line) => UNBOUNDED_QUERY.test(line) && !/\b(limit|take|first|top|count)\b/i.test(line),
	},
	{
		id: "sql.leading_wildcard",
		driver: "db_iops",
		severity: "low",
		title: "Leading-wildcard LIKE cannot use an index",
		test: (line) => LEADING_WILDCARD.test(line),
	},
	{
		id: "io.whole_file_in_memory",
		driver: "memory",
		severity: "medium",
		title: "Whole file read into memory",
		test: (line) => WHOLE_FILE.test(line) && !/\b(package\.json|\.env|config|schema|yaml|yml|toml)\b/i.test(line),
	},
	{
		id: "mem.unbounded_cache",
		driver: "memory",
		severity: "low",
		title: "Cache or buffer with no bound",
		test: (line, { before }) => UNBOUNDED_CACHE.test(line) && !nearbyHas(/\b(LRU|lru|maxSize|max_size|ttl|TTL|maxAge|max_age)\b/, [line, ...before], 4),
	},
	{
		id: "net.client_per_call",
		driver: "compute",
		severity: "low",
		title: "Cloud client constructed inside a function",
		test: (line, { before }) => CLIENT_CTOR.test(line) && /^\s{2,}|\t/.test(line) && nearbyHas(FUNCTION_START, before, 12),
	},
	{
		id: "net.list_without_pagination",
		driver: "egress",
		severity: "medium",
		title: "List call without pagination",
		test: (line, { before, after }) => LIST_CALL.test(line) && !PAGINATED.test(line) && !nearbyHas(PAGINATED, before, 6) && !nearbyHas(PAGINATED, after, 6),
	},
	{
		id: "retry.no_backoff",
		driver: "compute",
		severity: "medium",
		title: "Retry loop without backoff",
		test: (line, { after, before }) => RETRY_LOOP.test(line) && !nearbyHas(BACKOFF, after, 10) && !nearbyHas(BACKOFF, before, 3),
	},
	{
		id: "log.in_loop",
		driver: "log_ingest",
		severity: "low",
		title: "Logging inside a loop",
		test: (line, { before }) => LOG_CALL.test(line) && nearbyHas(LOOP_START, before, 5),
	},
	{
		id: "compute.blocking_sleep",
		driver: "compute",
		severity: "low",
		title: "Blocking sleep holds compute",
		test: (line) => BLOCKING_SLEEP.test(line),
	},
	{
		id: "compute.sync_io_in_handler",
		driver: "compute",
		severity: "low",
		title: "Synchronous I/O in request path",
		test: (line, { before, path }) => SYNC_IN_HANDLER.test(line) && /\b(route|handler|api|controller|server|lambda|function)\b/i.test(path) && nearbyHas(/\b(async|=>|function|handler|export)\b/, before, 12),
	},
];

const SKIP_PATHS = /(^|\/)(node_modules|vendor|dist|build|\.next|__tests__|__mocks__|__snapshots__|testdata|fixtures|migrations)\/|\.(test|spec|stories)\.[jt]sx?$|_test\.(go|py)$|\.(md|mdx|txt|json|lock|ya?ml|toml|csv|svg|png|jpg|snap)$/i;

/** Whether the rules apply to this file at all. */
export function isRuleTarget(path: string): boolean {
	return !SKIP_PATHS.test(path);
}

/** Runs every rule over the added lines of the hunks, with the surrounding lines as context. */
export function findCostPatterns(path: string, hunks: PatchHunk[]): CostFinding[] {
	if (!isRuleTarget(path)) return [];
	const findings: CostFinding[] = [];
	for (const hunk of hunks) {
		const texts = hunk.lines.map((line) => line.text);
		hunk.lines.forEach((line, index) => {
			if (line.kind !== "add" || line.newLine === undefined) return;
			const trimmed = line.text.trim();
			if (!trimmed || /^(\/\/|#|\*|\/\*)/.test(trimmed)) return;
			const before = texts.slice(0, index).reverse();
			const after = texts.slice(index + 1);
			for (const rule of COST_RULES) {
				if (!rule.test(line.text, { before, after, path })) continue;
				findings.push({
					ruleId: rule.id,
					driver: rule.driver,
					severity: rule.severity,
					title: rule.title,
					line: line.newLine,
					excerpt: trimmed.length > 200 ? `${trimmed.slice(0, 199)}…` : trimmed,
				});
			}
		});
	}
	return findings;
}
