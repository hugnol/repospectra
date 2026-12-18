/**
 * Route prefix composition shared by router-mount extractors.
 * Static mount/prefix segments are joined with POSIX-style route paths.
 */

export function combineRoutePrefixes(outer: string, inner: string): string {
	const outerClean =
		outer === "/" || outer.length === 0 ? "" : outer.replace(/\/+$/, "");
	let innerClean = inner.trim();
	if (innerClean === "/") {
		innerClean = "";
	}
	if (innerClean.length > 0) {
		if (!innerClean.startsWith("/")) {
			innerClean = `/${innerClean}`;
		}
		innerClean = innerClean.replace(/\/+$/, "");
	}
	const combined = `${outerClean}${innerClean}`;
	return combined.length === 0 ? "" : combined;
}

export function joinRoutePrefix(prefix: string, routePath: string): string {
	if (prefix.length === 0 || prefix === "/") {
		return routePath;
	}
	const cleanPrefix = prefix.replace(/\/+$/, "");
	if (routePath === "/" || routePath.length === 0) {
		return cleanPrefix.length > 0 ? cleanPrefix : "/";
	}
	const cleanPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
	return `${cleanPrefix}${cleanPath}`.replace(/\/{2,}/g, "/");
}
