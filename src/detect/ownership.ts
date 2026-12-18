import path from "node:path";

/**
 * Component ownership for files.
 *
 * Every file belongs to the deepest component directory that contains it
 * (`"."` is always the root component). This prevents root-level detectors
 * from double-counting files that belong to nested workspace components.
 */
export function createOwnership(
	componentPaths: readonly string[],
): (relativePath: string) => string | null {
	const directories = new Set(componentPaths);
	return (relativePath: string): string | null => {
		let candidate = path.posix.dirname(relativePath.replace(/\\/g, "/"));
		while (true) {
			if (directories.has(candidate)) {
				return candidate;
			}
			if (candidate === "." || candidate === "" || candidate === "/") {
				break;
			}
			candidate = path.posix.dirname(candidate);
		}
		return directories.has(".") ? "." : null;
	};
}

export function isUnderPath(relativePath: string, directory: string): boolean {
	if (directory === ".") {
		return true;
	}
	return relativePath === directory || relativePath.startsWith(`${directory}/`);
}

export function joinPath(directory: string, relativePath: string): string {
	return directory === "." ? relativePath : `${directory}/${relativePath}`;
}

export function compareStrings(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}
