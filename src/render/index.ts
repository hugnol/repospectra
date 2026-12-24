import type { Manifest } from "../manifest/schema.ts";
import { chunksRenderer } from "./chunks.ts";
import { jsonRenderer } from "./json.ts";
import { markdownRenderer } from "./markdown.ts";

export interface Renderer {
	format: string;
	extension: string;
	render(manifest: Manifest): string;
}

const renderers = new Map<string, Renderer>();

export function registerRenderer(renderer: Renderer): void {
	if (renderers.has(renderer.format)) {
		throw new Error(`Renderer "${renderer.format}" is already registered`);
	}
	renderers.set(renderer.format, renderer);
}

export function getRenderer(format: string): Renderer | undefined {
	return renderers.get(format);
}

export function listFormats(): string[] {
	return [...renderers.keys()].sort((left, right) => {
		if (left < right) {
			return -1;
		}
		if (left > right) {
			return 1;
		}
		return 0;
	});
}

registerRenderer(jsonRenderer);
registerRenderer(markdownRenderer);
registerRenderer(chunksRenderer);
