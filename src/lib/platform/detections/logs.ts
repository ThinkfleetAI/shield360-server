import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { BODY_SCAN_CHARS, logTemplateSql } from "@/lib/behavior/templates";
import { LOG_ENTITY } from "@/lib/platform/logs/entity";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { SENSITIVE_PAIRS, SENSITIVE_WORDS } from "@/lib/platform/masking/contract";

// SHIELD: detections from logs — the expressions the `logs` signal reads.
//
// Application logs (SDK capture, SHIELD360_CAPTURE_LOGS) and system logs
// (container, journal, files, syslog, Event Log, cluster events) land in the
// tenant's own otel_logs table. A rule filters on what these expressions
// make of a record; none of them is ever selected except as a dimension, and
// no dimension is the body. The body is only ever read as:
//
// - its masked template (log_template): the behavior engine's normaliser in
//   SQL (logTemplateSql), so a filter tests "login failed for user <email>
//   from <ip>" and never the values;
// - fixed yes/no tests written here (auth_failure, access_denied, …) over its
//   first BODY_SCAN_CHARS characters, lower-cased.
//
// Dimensions that come from attributes (the user, the host, the client
// address) are dropped in the query when they look like an opaque secret (a
// run of 32 or more base64 or hex characters, or anything over 128
// characters), and every match is then held to the masking contract itself
// (sdk/rasp/README.md "Masking (normative)", evaluate.ts contractSafe): a
// value it would mask never becomes a match. A record without one is simply
// not grouped.

/** An attribute of the record, else of its resource. */
export const logAttr = (key: string) => `coalesce(nullIf(LogAttributes['${key}'], ''), ResourceAttributes['${key}'])`;
const firstAttr = (...keys: string[]) => `coalesce(${keys.map((k) => `nullIf(LogAttributes['${k}'], '')`).join(", ")}, ${keys.map((k) => `nullIf(ResourceAttributes['${k}'], '')`).join(", ")}, '')`;

/** A dimension value that passes the masking contract, else ''. */
const safeDimension = (expr: string) => `if(length(${expr}) > 128 OR match(${expr}, '[A-Za-z0-9+/=]{32,}'), '', ${expr})`;

const EVENT = `lower(${logAttr("event.name")})`;

export const LOG_SOURCE_SQL = `if(ResourceAttributes['log.source'] = '', 'application', ResourceAttributes['log.source'])`;
export const LOG_HOST_SQL = `ResourceAttributes['host.name']`;
export const LOG_USER_SQL = firstAttr("user.id", "enduser.id");
export const LOG_ADDRESS_SQL = firstAttr("client.address");
export const LOG_STATUS_SQL = `toUInt16OrZero(${firstAttr("http.response.status_code", "http.status_code")})`;
export const LOG_TEMPLATE_SQL = logTemplateSql("Body");
export const LOG_ERROR_SQL = `(${LOG_LEVEL_SQL}) IN ('error', 'fatal')`;

const phrases = (list: string[]) => `multiSearchAnyCaseInsensitive(substring(Body, 1, ${BODY_SCAN_CHARS}), [${list.map((p) => `'${esc(p)}'`).join(", ")}])`;

/** Failed sign-ins: an event name, an HTTP 401, or the words of one. */
export const AUTH_FAILURE_PHRASES = [
	"login failed",
	"failed login",
	"login failure",
	"log in failed",
	"logon failure",
	"sign-in failed",
	"sign in failed",
	"signin failed",
	"authentication failed",
	"authentication failure",
	"failed authentication",
	"invalid password",
	"invalid credentials",
	"invalid username or password",
	"incorrect password",
	"wrong password",
	"bad credentials",
	"failed password for",
	"unauthorized",
];
export const LOG_AUTH_FAILURE_SQL = `(${LOG_STATUS_SQL} = 401 OR match(${EVENT}, '(login|logon|signin|sign_in|sign-in|auth|authn|authentication)[._-]?(fail|failed|failure|denied|rejected|invalid)') OR ${phrases(AUTH_FAILURE_PHRASES)})`;

/** Refused access: an HTTP 403, an event name, or the words of one. */
export const ACCESS_DENIED_PHRASES = [
	"permission denied",
	"access denied",
	"access is denied",
	"forbidden",
	"not authorized",
	"not authorised",
	"insufficient permission",
	"insufficient privilege",
	"insufficient scope",
	"operation not permitted",
];
export const LOG_ACCESS_DENIED_SQL = `(${LOG_STATUS_SQL} = 403 OR match(${EVENT}, '(access|authz|authorization|permission)[._-]?(denied|failed|failure|rejected|forbidden)') OR ${phrases(ACCESS_DENIED_PHRASES)})`;

/** Privileged actions, by event name: admin work, role and permission changes, impersonation, elevation. */
export const LOG_ADMIN_ACTION_SQL = `match(${EVENT}, '(^|[._:-])(admin|administrator|sudo|superuser|root|role|roles|privilege|privileges|permission|permissions|grant|granted|revoke|revoked|impersonate|impersonation|elevate|elevation|escalate|escalation)([._:-]|$)')`;

// The masking contract's credential names (rule 1) and bearer rule (rule 2).
const KEY = "(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth(?:orization)?|bearer|cookie|session(?:[_-]?id)?|credentials?)";
/** A credential pair whose value masking replaced with ***, or a bearer credential masked. */
const MASKED_PAIR = `(?i)(?:${KEY}["']?[ \\t]*[=:][ \\t]*(?:"\\*\\*\\*"|'\\*\\*\\*'|\\*\\*\\*)|bearer[ \\t]+\\*\\*\\*)`;
/**
 * A credential stored as written (masking off): the value of a name that is
 * only ever a secret, six or more characters and not ***, or a bearer
 * token. Names that are as often ordinary words ("auth: ok", "session:
 * started", "token count") are left out here, so this does not fire on them.
 */
const EXPOSED_KEY = "(?:pass(?:word|wd|phrase)|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization)";
const EXPOSED_PAIR = `(?i)(?:${EXPOSED_KEY}["']?[ \\t]*[=:][ \\t]*["']?(?:(?:bearer|basic|digest|negotiate|token)[ \\t]+)?[^*\\s"'&;,]{6,}|bearer[ \\t]+[A-Za-z0-9._~+/=-]{16,})`;
/**
 * Whether an attribute name is one the contract masks whole: split into words
 * as the contract splits it (at every non-alphanumeric character, between a
 * lower-case letter or digit and a capital, and before the last capital of a
 * run a lower-case letter follows), then one sensitive word or two adjacent
 * ones. So `password`, `x-api-key` and `sessionId` are, `total_tokens` is not.
 */
const NAME_WORDS = (k: string) =>
	`splitByRegexp('[^a-z0-9]+', lower(replaceRegexpAll(replaceRegexpAll(${k}, '([A-Z]+)([A-Z][a-z])', '\\\\1_\\\\2'), '([a-z0-9])([A-Z])', '\\\\1_\\\\2')))`;
const SENSITIVE_NAME_SQL = (k: string) =>
	`(hasAny(${NAME_WORDS(k)}, [${Array.from(SENSITIVE_WORDS).map((w) => `'${esc(w)}'`).join(", ")}]) OR arrayExists((x, y) -> concat(x, ' ', y) IN (${Array.from(SENSITIVE_PAIRS).map((w) => `'${esc(w)}'`).join(", ")}), arrayPopBack(${NAME_WORDS(k)}), arrayPopFront(${NAME_WORDS(k)})))`;
/** A value under a sensitive name that is not a mask or a flag: six or more characters. */
const RAW_VALUE_SQL = (v: string) => `(length(${v}) >= 6 AND NOT match(${v}, '(?i)^(\\\\*+|true|false|null|none|redacted|\\\\[redacted\\\\])$'))`;

const sql = (pattern: string) => `'${esc(pattern)}'`;

/**
 * Whether a credential reached the log: "masked" when masking replaced it
 * (the body's pair, or an attribute under a sensitive name, became ***),
 * "exposed" when it was stored as written (in the body, or as the value of a
 * sensitive attribute: system logs with masking off), else "".
 */
export const LOG_CREDENTIAL_SQL = `multiIf(
	match(substring(Body, 1, ${BODY_SCAN_CHARS}), ${sql(MASKED_PAIR)}), 'masked',
	arrayExists((k, v) -> v = '***' AND ${SENSITIVE_NAME_SQL("k")}, mapKeys(LogAttributes), mapValues(LogAttributes)), 'masked',
	match(substring(Body, 1, ${BODY_SCAN_CHARS}), ${sql(EXPOSED_PAIR)}), 'exposed',
	arrayExists((k, v) -> v != '***' AND ${RAW_VALUE_SQL("v")} AND ${SENSITIVE_NAME_SQL("k")}, mapKeys(LogAttributes), mapValues(LogAttributes)), 'exposed',
	'')`;

/** The fixed patterns, for tests that check them against the contract's own cases. */
export const CREDENTIAL_PATTERNS = { MASKED_PAIR, EXPOSED_PAIR } as const;

export const LOG_DIMENSIONS = {
	person: safeDimension(LOG_USER_SQL),
	machine: safeDimension(LOG_HOST_SQL),
	app: LOG_ENTITY,
	address: safeDimension(LOG_ADDRESS_SQL),
} as const;
