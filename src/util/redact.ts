/**
 * Deterministic text redaction for free-text fields emitted from scanned files
 * (README summaries, script command values, docs-derived text).
 *
 * Replacement tokens are fixed:
 * - secrets/tokens/credentials -> `[REDACTED]`
 * - email addresses            -> `<email>`
 * - home directory prefixes    -> `~`
 *
 * The patterns are deliberately simple and bounded (no nested quantifiers) so
 * adversarial input cannot trigger catastrophic backtracking. Input is capped
 * at `MAX_REDACT_LENGTH` characters before redaction; callers that need more
 * (none in v1) should redact in chunks.
 */

export const REDACTED_TOKEN = "[REDACTED]";
export const EMAIL_TOKEN = "<email>";
export const HOME_TOKEN = "~";
export const MAX_REDACT_LENGTH = 100_000;

/**
 * Name tokens that mark an env var / config key as sensitive. Matching is
 * case-insensitive and tokenizes on non-alphanumeric characters, so
 * `JWT_SECRET`, `DB_PASSWORD`, `api-key`, and `spring.datasource.password` all
 * match, while `MONKEY` does not.
 *
 * `DATABASE_URL` and `*_URL` names whose tokens include a database-ish word are
 * also sensitive even though `URL` alone is not.
 */
const SENSITIVE_NAME_TOKENS = new Set([
	"SECRET",
	"SECRETS",
	"TOKEN",
	"PASSWORD",
	"PASSWD",
	"PWD",
	"KEY",
	"APIKEY",
	"CREDENTIAL",
	"CREDENTIALS",
	"PRIVATE",
	"AUTH",
	"AUTHORIZATION",
	"DSN",
]);

const DATABASE_URL_TOKENS = new Set([
	"DATABASE",
	"DB",
	"MONGO",
	"MONGODB",
	"POSTGRES",
	"POSTGRESQL",
	"MYSQL",
	"SQLITE",
	"MSSQL",
	"REDIS",
]);

export function isSensitiveName(name: string): boolean {
	const upper = name.toUpperCase();
	if (upper === "DATABASE_URL" || upper === "CONNECTION_STRING") {
		return true;
	}
	const tokens = upper.split(/[^A-Z0-9]+/).filter((token) => token.length > 0);
	if (tokens.some((token) => SENSITIVE_NAME_TOKENS.has(token))) {
		return true;
	}
	return (
		upper.endsWith("_URL") &&
		tokens.some((token) => DATABASE_URL_TOKENS.has(token))
	);
}

/**
 * Linear scan for `-----BEGIN ... PRIVATE KEY----- ... -----END ...-----`
 * blocks. A regex with a lazy body is avoidable here, so we avoid it.
 */
const PEM_BEGIN_MARKER = "-----BEGIN ";
const PEM_END_PREFIX = "-----END ";

function pemBlockAt(
	text: string,
	index: number,
): { end: number; private: boolean } | null {
	const begin = text.indexOf(PEM_BEGIN_MARKER, index);
	if (begin === -1) {
		return null;
	}
	const labelEnd = text.indexOf("-----", begin + PEM_BEGIN_MARKER.length);
	if (labelEnd === -1) {
		return { end: text.length, private: false };
	}
	const label = text.slice(begin + PEM_BEGIN_MARKER.length, labelEnd);
	const endMarker = `${PEM_END_PREFIX}${label}-----`;
	const end = text.indexOf(endMarker, labelEnd + "-----".length);
	return {
		end: end === -1 ? text.length : end + endMarker.length,
		private: label.includes("PRIVATE KEY"),
	};
}

/** True when a PEM private-key block starts at or after `index`. */
export function containsPemPrivateKey(text: string, index = 0): boolean {
	let cursor = Math.max(0, index);
	while (cursor < text.length) {
		const block = pemBlockAt(text, cursor);
		if (block === null) {
			return false;
		}
		if (block.private) {
			return true;
		}
		cursor = block.end;
	}
	return false;
}

function redactPemBlocks(text: string): string {
	let result = "";
	let index = 0;

	while (index < text.length) {
		const begin = text.indexOf(PEM_BEGIN_MARKER, index);
		if (begin === -1) {
			result += text.slice(index);
			break;
		}
		const block = pemBlockAt(text, begin);
		if (block === null) {
			result += text.slice(index);
			break;
		}
		if (block.private) {
			result += text.slice(index, begin);
			result += REDACTED_TOKEN;
		} else {
			result += text.slice(index, block.end);
		}
		index = block.end;
	}
	return result;
}

export const AWS_ACCESS_KEY = /\bAKIA[0-9A-Z]{16}\b/g;
export const GITHUB_TOKEN =
	/\b(?:gh[pousr]_[A-Za-z0-9]{20,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g;
export const SLACK_TOKEN = /\bxox[abposr]-[A-Za-z0-9-]{10,200}\b/g;
export const JWT_TOKEN =
	/\beyJ[A-Za-z0-9_-]{5,4096}\.[A-Za-z0-9_-]{5,4096}\.[A-Za-z0-9_-]{5,4096}\b/g;
export const URL_CREDENTIALS =
	/([A-Za-z][A-Za-z0-9+.-]{0,15}:\/\/)([^/\s:@]{1,256}):([^/\s@]{1,256})@/g;
// A colon separator must be followed by whitespace or a quote so command
// names like `pnpm run auth:generate` are not mistaken for assignments.
export const SENSITIVE_ASSIGNMENT =
	/(^|[\s,;{(])(?<key>"[^"\n]{1,64}"|[A-Za-z_][\w.-]{0,64})(\s*(?:=\s*|:\s+(?=\S)|:\s*(?=["'])))(?<value>"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s,;)}\]]+)/g;
export const HOME_PATH = /(?:\/home\/|\/Users\/)[^/\s"'`]+/g;
export const WINDOWS_HOME_PATH = /[A-Za-z]:\\Users\\[^\\\s"'`]+/g;
export const EMAIL_ADDRESS =
	/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g;

export function redact(value: string): string {
	const capped =
		value.length > MAX_REDACT_LENGTH
			? value.slice(0, MAX_REDACT_LENGTH)
			: value;

	let text = redactPemBlocks(capped);
	// Assignments first so a redacted token value is not matched a second time
	// by the token patterns below (which would leave a stray `]`).
	text = text.replace(SENSITIVE_ASSIGNMENT, (match, lead, key, separator) => {
		const name = String(key).replace(/^"|"$/g, "");
		if (!isSensitiveName(name)) {
			return match;
		}
		return `${lead}${key}${separator}${REDACTED_TOKEN}`;
	});
	text = text.replace(
		URL_CREDENTIALS,
		(_match, scheme: string) => `${scheme}${REDACTED_TOKEN}@`,
	);
	text = text.replace(AWS_ACCESS_KEY, REDACTED_TOKEN);
	text = text.replace(GITHUB_TOKEN, REDACTED_TOKEN);
	text = text.replace(SLACK_TOKEN, REDACTED_TOKEN);
	text = text.replace(JWT_TOKEN, REDACTED_TOKEN);
	text = text.replace(HOME_PATH, HOME_TOKEN);
	text = text.replace(WINDOWS_HOME_PATH, HOME_TOKEN);
	text = text.replace(EMAIL_ADDRESS, EMAIL_TOKEN);
	return text;
}
