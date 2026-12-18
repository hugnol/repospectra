/**
 * YAML key flattening helpers shared by config-style extractors.
 * Only key names are collected; values are never retained.
 */

export function collectYamlKeys(
	value: unknown,
	prefix: string,
	keys: Set<string>,
): void {
	if (Array.isArray(value)) {
		if (prefix.length > 0) {
			keys.add(prefix);
		}
		return;
	}
	if (typeof value !== "object" || value === null) {
		if (prefix.length > 0) {
			keys.add(prefix);
		}
		return;
	}
	const entries = Object.entries(value);
	if (entries.length === 0) {
		if (prefix.length > 0) {
			keys.add(prefix);
		}
		return;
	}
	for (const [key, child] of entries) {
		const childKey = prefix.length === 0 ? key : `${prefix}.${key}`;
		if (child !== null && typeof child === "object" && !Array.isArray(child)) {
			collectYamlKeys(child, childKey, keys);
		} else {
			keys.add(childKey);
		}
	}
}
