/**
 * Deterministic leak audit for validated manifests.
 *
 * The audit reuses the redactor's token patterns so findings and redaction
 * cannot drift. It reports only JSON paths and stable rule IDs — never the
 * suspected value. Findings are deduped and sorted by path, then rule.
 *
 * This is best-effort signature detection, not a general secret scanner:
 * there is no entropy heuristic and no free-text interpretation.
 */

import {
	AWS_ACCESS_KEY,
	containsPemPrivateKey,
	EMAIL_ADDRESS,
	GITHUB_TOKEN,
	HOME_PATH,
	isSensitiveName,
	JWT_TOKEN,
	REDACTED_TOKEN,
	SENSITIVE_ASSIGNMENT,
	SLACK_TOKEN,
	URL_CREDENTIALS,
	WINDOWS_HOME_PATH,
} from "../util/redact.ts";
import type { Manifest } from "./schema.ts";

export type AuditRule =
	| "pem-private-key"
	| "aws-access-key"
	| "github-token"
	| "slack-token"
	| "jwt"
	| "url-userinfo"
	| "sensitive-assignment"
	| "home-path"
	| "email";

export interface AuditFinding {
	/** JSON path of the offending string, e.g. `components[0].scripts.build`. */
	path: string;
	rule: AuditRule;
}

/** Hard cap so huge manifests cannot produce unbounded output. */
export const MAX_AUDIT_FINDINGS = 200;

/**
 * Values that are safe placeholders, not leaks: the fixed redaction tokens,
 * empty/quoted-empty values, and explicit null-ish literals.
 */
const PLACEHOLDER_VALUES = new Set([
	REDACTED_TOKEN,
	"<email>",
	"~",
	"",
	'""',
	"''",
	"null",
	"None",
]);

function isPlaceholder(value: string): boolean {
	const stripped = value.replace(/^["']|["']$/g, "");
	if (stripped.includes(REDACTED_TOKEN) || stripped === "[REDACTED") {
		return true;
	}
	return PLACEHOLDER_VALUES.has(stripped);
}

/** Reset shared global-regex state before each use; patterns are module-level. */
function test(pattern: RegExp, value: string): boolean {
	pattern.lastIndex = 0;
	return pattern.test(value);
}

function hasUrlUserinfo(value: string): boolean {
	URL_CREDENTIALS.lastIndex = 0;
	for (const match of value.matchAll(URL_CREDENTIALS)) {
		const password = match[3] ?? "";
		if (!isPlaceholder(password)) {
			return true;
		}
	}
	return false;
}

function hasSensitiveAssignment(value: string): boolean {
	const assignment = SENSITIVE_ASSIGNMENT;
	assignment.lastIndex = 0;
	for (const match of value.matchAll(assignment)) {
		const key = (match.groups?.key ?? "").replace(/^"|"$/g, "");
		const secretValue = match.groups?.value ?? "";
		if (isPlaceholder(secretValue)) {
			continue;
		}
		if (isSensitiveName(key)) {
			return true;
		}
	}
	return false;
}

/** All leak rules for one free-text string value. */
export function auditString(value: string): AuditRule[] {
	const rules: AuditRule[] = [];
	if (containsPemPrivateKey(value)) {
		rules.push("pem-private-key");
	}
	if (test(AWS_ACCESS_KEY, value)) {
		rules.push("aws-access-key");
	}
	if (test(GITHUB_TOKEN, value)) {
		rules.push("github-token");
	}
	if (test(SLACK_TOKEN, value)) {
		rules.push("slack-token");
	}
	if (test(JWT_TOKEN, value)) {
		rules.push("jwt");
	}
	const urlUserinfo = hasUrlUserinfo(value);
	if (urlUserinfo) {
		rules.push("url-userinfo");
	}
	if (hasSensitiveAssignment(value)) {
		rules.push("sensitive-assignment");
	}
	if (test(HOME_PATH, value) || test(WINDOWS_HOME_PATH, value)) {
		rules.push("home-path");
	}
	// Mask URL userinfo spans so `scheme://user:pass@host` is not also
	// reported as an email address. `String.replace` with a /g regex resets
	// lastIndex, but reset explicitly so future refactors cannot inherit
	// state from the matchAll above.
	URL_CREDENTIALS.lastIndex = 0;
	const emailSource = urlUserinfo
		? value.replace(URL_CREDENTIALS, (_match, scheme: string) => `${scheme}//`)
		: value;
	if (test(EMAIL_ADDRESS, emailSource)) {
		rules.push("email");
	}
	return rules;
}

function appendStrings(
	value: unknown,
	prefix: string,
	findings: Map<string, Set<AuditRule>>,
): void {
	if (typeof value === "string") {
		if (value.length === 0) {
			return;
		}
		for (const rule of auditString(value)) {
			const existing = findings.get(prefix) ?? new Set<AuditRule>();
			existing.add(rule);
			findings.set(prefix, existing);
		}
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			appendStrings(item, `${prefix}[${index}]`, findings);
		});
		return;
	}
	if (value !== null && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) {
			const childPrefix = prefix.length === 0 ? key : `${prefix}.${key}`;
			appendStrings(child, childPrefix, findings);
		}
	}
}

/**
 * Audit a validated manifest. Returns deterministic findings sorted by JSON
 * path, then rule, capped at `MAX_AUDIT_FINDINGS`. Suspected values are
 * never included in the result.
 */
export function auditManifest(manifest: Manifest): AuditFinding[] {
	const findings = new Map<string, Set<AuditRule>>();
	appendStrings(manifest, "", findings);
	const sorted = [...findings.entries()]
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.flatMap(([path, rules]) =>
			[...rules].sort().map((rule) => ({ path, rule })),
		);
	return sorted.slice(0, MAX_AUDIT_FINDINGS);
}
