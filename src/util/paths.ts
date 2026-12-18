import path from "node:path";

export class PathOutsideRootError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PathOutsideRootError";
	}
}

export function toPosixPath(value: string): string {
	return value.replace(/\\/g, "/");
}

export function isAbsolutePath(value: string): boolean {
	return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}

/**
 * Resolve one or more relative path segments against `root` and guarantee the
 * result stays inside `root`. Absolute inputs are rejected outright.
 */
export function resolveInsideRoot(root: string, ...segments: string[]): string {
	for (const segment of segments) {
		if (isAbsolutePath(segment)) {
			throw new PathOutsideRootError(
				`path "${segment}" must be relative to the scan root`,
			);
		}
	}

	const resolvedRoot = path.resolve(root);
	const candidate = path.resolve(resolvedRoot, ...segments);
	const relative = path.relative(resolvedRoot, candidate);

	if (relative === "") {
		return candidate;
	}
	if (relative.startsWith("..") || path.isAbsolute(relative)) {
		throw new PathOutsideRootError(
			`path "${segments.join("/")}" escapes the scan root`,
		);
	}
	return candidate;
}
