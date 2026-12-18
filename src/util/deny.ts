/**
 * Deny list for files whose contents must never be read.
 *
 * Matching is basename-based and case-insensitive:
 * - `.env` and `.env.*`, except the allow-listed `.env.schema` / `.env.example`
 *   (those are readable for key-name extraction only; values are never emitted)
 * - `.npmrc`, `.pypirc`
 * - extensions `.pem`, `.key`, `.p12`, `.jks`, `.keystore`
 * - basenames starting with `id_rsa`, `credentials`, or `secrets`
 *
 * `FileIndex.readText` / `readJson` throw `DeniedFileError` for denied paths so
 * a detector bug can never leak secret values into the manifest.
 */

const ALLOWED_ENV_FILES = new Set([".env.schema", ".env.example"]);

const DENIED_BASENAMES = new Set([".npmrc", ".pypirc"]);

const DENIED_BASENAME_PREFIXES = ["id_rsa", "credentials", "secrets"];

const DENIED_EXTENSIONS = [".pem", ".key", ".p12", ".jks", ".keystore"];

export function isDeniedPath(relativePath: string): boolean {
	const segments = relativePath.replace(/\\/g, "/").split("/");
	const basename = (segments[segments.length - 1] ?? "").toLowerCase();

	if (basename === ".env" || basename.startsWith(".env.")) {
		return !ALLOWED_ENV_FILES.has(basename);
	}
	if (DENIED_BASENAMES.has(basename)) {
		return true;
	}
	if (DENIED_EXTENSIONS.some((extension) => basename.endsWith(extension))) {
		return true;
	}
	return DENIED_BASENAME_PREFIXES.some((prefix) => basename.startsWith(prefix));
}

/** `.env.schema` / `.env.example` are the only env files readable for keys. */
export function isEnvKeySource(relativePath: string): boolean {
	const segments = relativePath.replace(/\\/g, "/").split("/");
	const basename = (segments[segments.length - 1] ?? "").toLowerCase();
	return ALLOWED_ENV_FILES.has(basename);
}
