import { z } from "zod";

/**
 * Manifest schema v1.
 *
 * Every object is strict: unknown keys are rejected so schema drift fails
 * loudly. Arrays are emitted pre-sorted by the builder; the schema does not
 * enforce ordering (validation should not depend on presentation).
 */

export const SCHEMA_VERSION = 1 as const;

export const BasisSchema = z.enum([
	"declared",
	"resolved",
	"heuristic",
	"config",
]);

export const ConfidenceSchema = z.enum(["high", "medium", "low"]);

export const ComponentKindSchema = z.enum([
	"application",
	"service",
	"library",
	"tool",
	"workspace-root",
	"unknown",
]);

export const DependencySchema = z
	.object({
		name: z.string().min(1),
		specifier: z.string().nullable().optional(),
		resolved: z.string().nullable().optional(),
		scope: z.string().nullable().optional(),
		managed: z.boolean().optional(),
		basis: BasisSchema,
	})
	.strict();

export const FrameworkSchema = z
	.object({
		name: z.string().min(1),
		version: z.string().nullable().optional(),
		basis: BasisSchema,
	})
	.strict();

/**
 * Language runtime version derived from build configuration (e.g. Java
 * compiler/toolchain target, Kotlin version). Additive optional field used by
 * the Java/Kotlin detector; other ecosystems omit it.
 */
export const RuntimeSchema = z
	.object({
		name: z.string().min(1),
		version: z.string().nullable(),
		basis: BasisSchema,
	})
	.strict();

export const EnvVarSchema = z
	.object({
		name: z.string().min(1),
		source: z.string(),
		sensitive: z.boolean(),
		basis: BasisSchema,
		confidence: ConfidenceSchema.optional(),
	})
	.strict()
	.superRefine((value, context) => {
		if (value.basis === "heuristic" && value.confidence === undefined) {
			context.addIssue({
				code: "custom",
				path: ["confidence"],
				message: "heuristic env findings require a confidence",
			});
		}
	});

export const RouteSchema = z
	.object({
		method: z.string().min(1),
		path: z.string(),
		source: z.string(),
		framework: z.string(),
		confidence: ConfidenceSchema,
		basis: BasisSchema,
	})
	.strict();

export const TableSchema = z
	.object({
		name: z.string().min(1),
		source: z.string().nullable().optional(),
		basis: BasisSchema,
	})
	.strict();

export const DatabaseInfoSchema = z
	.object({
		engine: z.string().nullable(),
		orm: z.string().nullable(),
		migrations: z.string().nullable(),
		tables: z.array(TableSchema),
	})
	.strict();

export const ConfigInfoSchema = z
	.object({
		keys: z.array(z.string()),
		profiles: z.array(z.string()),
		basePath: z.string().nullable(),
	})
	.strict();

export const DocsInfoSchema = z
	.object({
		readme: z.string().nullable(),
		files: z.array(z.string()),
	})
	.strict();

const AirflowFactFields = {
	source: z.string(),
	basis: z.literal("heuristic"),
	confidence: z.literal("medium"),
};

export const AirflowTaskSchema = z
	.object({
		id: z.string().min(1),
		operator: z.string().min(1),
		source: z.string(),
	})
	.strict();

export const AirflowDependencySchema = z
	.object({
		from: z.string().min(1),
		to: z.string().min(1),
		source: z.string(),
	})
	.strict();

export const AirflowProducedAssetSchema = z
	.object({
		name: z.string().nullable(),
		uri: z.string().nullable(),
		group: z.string().nullable(),
		tasks: z.array(z.string().min(1)),
		...AirflowFactFields,
	})
	.strict();

export const AirflowConsumedAssetSchema = z
	.object({
		name: z.string().nullable(),
		uri: z.string().nullable(),
		group: z.string().nullable(),
		via: z.enum(["schedule", "inlet"]),
		...AirflowFactFields,
	})
	.strict();

export const AirflowDagSchema = z
	.object({
		id: z.string().min(1),
		source: z.string(),
		schedule: z.string().nullable(),
		tasks: z.array(AirflowTaskSchema),
		taskGroups: z.array(z.string().min(1)),
		dependencies: z.array(AirflowDependencySchema),
		producedAssets: z.array(AirflowProducedAssetSchema),
		consumedAssets: z.array(AirflowConsumedAssetSchema),
		basis: z.literal("heuristic"),
		confidence: z.literal("medium"),
	})
	.strict();

export const AirflowPluginSchema = z
	.object({
		name: z.string().min(1),
		...AirflowFactFields,
	})
	.strict();

export const AirflowConnectionSchema = z
	.object({
		id: z.string().min(1),
		...AirflowFactFields,
	})
	.strict();

export const AirflowInfoSchema = z
	.object({
		dags: z.array(AirflowDagSchema),
		plugins: z.array(AirflowPluginSchema),
		connections: z.array(AirflowConnectionSchema),
	})
	.strict();

export const DependenciesSchema = z
	.object({
		runtime: z.array(DependencySchema),
		dev: z.array(DependencySchema),
		internal: z.array(DependencySchema),
	})
	.strict();

export const ComponentSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		path: z.string().min(1),
		kind: ComponentKindSchema,
		ecosystem: z.string().min(1),
		language: z.string().nullable(),
		runtime: RuntimeSchema.nullable().optional(),
		entrypoints: z.array(z.string()),
		scripts: z.record(z.string(), z.string()),
		dependencies: DependenciesSchema,
		frameworks: z.array(FrameworkSchema),
		env: z.array(EnvVarSchema),
		config: ConfigInfoSchema,
		routes: z.array(RouteSchema),
		database: DatabaseInfoSchema.nullable(),
		docs: DocsInfoSchema,
		airflow: AirflowInfoSchema.optional(),
	})
	.strict();

export const LanguageStatSchema = z
	.object({
		name: z.string().min(1),
		files: z.number().int().nonnegative(),
	})
	.strict();

export const SystemDatabaseSchema = z
	.object({
		engine: z.string().nullable(),
		orm: z.string().nullable(),
	})
	.strict();

export const SystemInfoSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		description: z.string().nullable(),
		languages: z.array(LanguageStatSchema),
		runtimes: z.array(RuntimeSchema).optional(),
		packageManagers: z.array(z.string()),
		buildSystems: z.array(z.string()),
		frameworks: z.array(FrameworkSchema),
		databases: z.array(SystemDatabaseSchema),
	})
	.strict();

export const VcsSchema = z
	.object({
		type: z.literal("git"),
		remote: z.string().nullable(),
		head: z.string(),
		branch: z.string().nullable(),
	})
	.strict();

export const RepositorySchema = z
	.object({
		name: z.string().min(1),
		root: z.literal("."),
		vcs: VcsSchema.nullable(),
	})
	.strict();

export const GraphEdgeSchema = z
	.object({
		from: z.string().min(1),
		to: z.string().min(1),
		type: z.string().min(1),
	})
	.strict();

export const GraphSchema = z
	.object({
		edges: z.array(GraphEdgeSchema),
	})
	.strict();

export const GeneratorSchema = z
	.object({
		name: z.string().min(1),
		version: z.string().min(1),
	})
	.strict();

export const ManifestSchema = z
	.object({
		schemaVersion: z.literal(SCHEMA_VERSION),
		generator: GeneratorSchema,
		generatedAt: z.iso.datetime().optional(),
		repository: RepositorySchema,
		system: SystemInfoSchema,
		components: z.array(ComponentSchema),
		graph: GraphSchema,
	})
	.strict();

export type Basis = z.infer<typeof BasisSchema>;
export type Confidence = z.infer<typeof ConfidenceSchema>;
export type ComponentKind = z.infer<typeof ComponentKindSchema>;
export type Dependency = z.infer<typeof DependencySchema>;
export type Framework = z.infer<typeof FrameworkSchema>;
export type RuntimeInfo = z.infer<typeof RuntimeSchema>;
export type EnvVar = z.infer<typeof EnvVarSchema>;
export type Route = z.infer<typeof RouteSchema>;
export type Table = z.infer<typeof TableSchema>;
export type DatabaseInfo = z.infer<typeof DatabaseInfoSchema>;
export type ConfigInfo = z.infer<typeof ConfigInfoSchema>;
export type DocsInfo = z.infer<typeof DocsInfoSchema>;
export type AirflowTask = z.infer<typeof AirflowTaskSchema>;
export type AirflowDependency = z.infer<typeof AirflowDependencySchema>;
export type AirflowProducedAsset = z.infer<typeof AirflowProducedAssetSchema>;
export type AirflowConsumedAsset = z.infer<typeof AirflowConsumedAssetSchema>;
export type AirflowDag = z.infer<typeof AirflowDagSchema>;
export type AirflowPlugin = z.infer<typeof AirflowPluginSchema>;
export type AirflowConnection = z.infer<typeof AirflowConnectionSchema>;
export type AirflowInfo = z.infer<typeof AirflowInfoSchema>;
export type Dependencies = z.infer<typeof DependenciesSchema>;
export type Component = z.infer<typeof ComponentSchema>;
export type LanguageStat = z.infer<typeof LanguageStatSchema>;
export type SystemDatabase = z.infer<typeof SystemDatabaseSchema>;
export type SystemInfo = z.infer<typeof SystemInfoSchema>;
export type VcsInfo = z.infer<typeof VcsSchema>;
export type Repository = z.infer<typeof RepositorySchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type Graph = z.infer<typeof GraphSchema>;
export type Generator = z.infer<typeof GeneratorSchema>;
export type Manifest = z.infer<typeof ManifestSchema>;
