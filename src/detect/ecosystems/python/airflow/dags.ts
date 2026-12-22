import type {
	AirflowConsumedAsset,
	AirflowDag,
	AirflowProducedAsset,
	AirflowTask,
} from "../../../../manifest/schema.ts";
import { AssetResolver, type StaticAsset } from "./assets.ts";
import type { ImportResolver } from "./imports.ts";
import {
	type CallInfo,
	findBlockEnd,
	findHeaderColon,
	keywordArgument,
	listItems,
	type PythonToken,
	parseCall,
	parseQualifiedName,
	positionalArguments,
	type Segment,
	sourceFor,
} from "./syntax.ts";

interface Decorator {
	name: string;
	index: number;
	call: CallInfo | null;
}

interface FunctionDefinition {
	name: string;
	index: number;
	bodyStart: number;
	bodyEnd: number;
	decorators: Decorator[];
}

interface DagBuilder {
	id: string;
	source: string;
	schedule: string | null;
	bodyStart: number;
	bodyEnd: number;
	variables: Set<string>;
	tasks: AirflowTask[];
	taskIndexes: Map<string, number>;
	taskGroups: string[];
	dependencies: AirflowDag["dependencies"];
	producedAssets: AirflowProducedAsset[];
	consumedAssets: AirflowConsumedAsset[];
}

interface TaskDefinition {
	functionName: string;
	task: AirflowTask;
	index: number;
	bodyStart: number;
	bodyEnd: number;
	produced: StaticAsset[];
	consumed: StaticAsset[];
	implicitAsset: StaticAsset | null;
}

interface GroupDefinition {
	functionName: string;
	id: string;
	bodyStart: number;
	bodyEnd: number;
}

interface ContextGroup {
	id: string;
	variable: string | null;
	callIndex: number;
	bodyStart: number;
	bodyEnd: number;
}

type Redactor = (value: string) => string;

function finalName(name: string): string {
	return name.split(".").at(-1) ?? name;
}

function isAirflowImport(imports: ImportResolver, rawName: string): boolean {
	const resolved = imports.resolve(rawName);
	return (
		resolved.startsWith("airflow.") ||
		(resolved === rawName && imports.hasAirflowImport)
	);
}

function isAirflowSymbol(
	imports: ImportResolver,
	rawName: string,
	expected: string,
): boolean {
	const resolved = imports.resolve(rawName);
	if (finalName(resolved) === expected && isAirflowImport(imports, rawName)) {
		return true;
	}
	if (expected !== "task") {
		return false;
	}
	const parts = rawName.split(".");
	if (parts.length < 2) {
		return false;
	}
	const base = parts[0];
	if (base === undefined) {
		return false;
	}
	const baseResolved = imports.resolve(base);
	return finalName(baseResolved) === expected && isAirflowImport(imports, base);
}

function taskForCall(
	call: CallInfo,
	taskDefinitions: ReadonlyMap<string, TaskDefinition>,
): TaskDefinition | null {
	const direct = taskDefinitions.get(finalName(call.name));
	if (direct !== undefined) {
		return direct;
	}
	const parts = call.name.split(".");
	const method = parts.at(-1);
	if (method !== "expand" && method !== "map") {
		return null;
	}
	const base = parts.at(-2);
	return base === undefined ? null : (taskDefinitions.get(base) ?? null);
}

function decoratedFunctions(
	tokens: readonly PythonToken[],
): FunctionDefinition[] {
	const functions: FunctionDefinition[] = [];
	let pending: Decorator[] = [];
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (token === undefined) {
			continue;
		}
		if (token.value === "@" && token.lineStart) {
			const qualified = parseQualifiedName(tokens, index + 1);
			if (qualified === null) {
				continue;
			}
			const call =
				tokens[qualified.end]?.value === "("
					? parseCall(tokens, index + 1)
					: null;
			const end = call === null ? qualified.end : call.close + 1;
			pending.push({ name: qualified.name, index, call });
			index = end - 1;
			continue;
		}
		const async = token.value === "async" && tokens[index + 1]?.value === "def";
		if (token.value === "def" || async) {
			const defIndex = async ? index + 1 : index;
			const name = tokens[defIndex + 1];
			if (name?.kind !== "identifier") {
				pending = [];
				continue;
			}
			const colon = findHeaderColon(tokens, defIndex + 2);
			if (colon === null) {
				pending = [];
				continue;
			}
			functions.push({
				name: name.value,
				index: defIndex,
				bodyStart: colon + 1,
				bodyEnd: findBlockEnd(tokens, colon, token.column),
				decorators: pending,
			});
			pending = [];
			continue;
		}
		if (token.lineStart && pending.length > 0) {
			pending = [];
		}
	}
	return functions;
}

function decoratorFor(
	imports: ImportResolver,
	definition: FunctionDefinition,
	name: string,
): Decorator | null {
	return (
		definition.decorators.find((decorator) =>
			isAirflowSymbol(imports, decorator.name, name),
		) ?? null
	);
}

function containingDag(
	dags: readonly DagBuilder[],
	index: number,
): DagBuilder | null {
	let match: DagBuilder | null = null;
	for (const dag of dags) {
		if (index < dag.bodyStart || index >= dag.bodyEnd) {
			continue;
		}
		if (
			match === null ||
			dag.bodyEnd - dag.bodyStart < match.bodyEnd - match.bodyStart
		) {
			match = dag;
		}
	}
	return match;
}

function assignmentVariable(
	tokens: readonly PythonToken[],
	call: CallInfo,
): string | null {
	return tokens[call.start - 1]?.value === "=" &&
		tokens[call.start - 2]?.kind === "identifier"
		? (tokens[call.start - 2]?.value ?? null)
		: null;
}

function scheduleFor(
	tokens: readonly PythonToken[],
	assets: AssetResolver,
	call: CallInfo | null,
	redact: Redactor,
): { schedule: string | null; consumed: StaticAsset[] } {
	if (call === null) {
		return { schedule: null, consumed: [] };
	}
	const segment =
		keywordArgument(tokens, call, "schedule") ??
		keywordArgument(tokens, call, "schedule_interval");
	if (segment === null) {
		return { schedule: null, consumed: [] };
	}
	const value = assets.string(segment);
	return {
		schedule: typeof value === "string" ? redact(value) : null,
		consumed: typeof value === "string" ? [] : assets.resolveMany(segment),
	};
}

function withBlock(
	tokens: readonly PythonToken[],
	call: CallInfo,
): { bodyStart: number; bodyEnd: number; variable: string | null } {
	let statementStart = call.start - 1;
	while (
		statementStart >= 0 &&
		tokens[statementStart]?.line === tokens[call.start]?.line
	) {
		if (tokens[statementStart]?.lineStart) {
			break;
		}
		statementStart -= 1;
	}
	if (tokens[statementStart]?.value !== "with") {
		return { bodyStart: -1, bodyEnd: -1, variable: null };
	}
	let variable: string | null = null;
	if (
		tokens[call.close + 1]?.value === "as" &&
		tokens[call.close + 2]?.kind === "identifier"
	) {
		variable = tokens[call.close + 2]?.value ?? null;
	}
	const colon = findHeaderColon(tokens, call.close + 1);
	return colon === null
		? { bodyStart: -1, bodyEnd: -1, variable }
		: {
				bodyStart: colon + 1,
				bodyEnd: findBlockEnd(
					tokens,
					colon,
					tokens[statementStart]?.column ?? 0,
				),
				variable,
			};
}

function dagId(
	tokens: readonly PythonToken[],
	assets: AssetResolver,
	call: CallInfo,
): string | null {
	const keyword = keywordArgument(tokens, call, "dag_id");
	const positional = positionalArguments(tokens, call)[0];
	const segment = keyword ?? positional;
	if (segment === undefined) {
		return null;
	}
	const value = assets.string(segment);
	return typeof value === "string" && value.length > 0 ? value : null;
}

function newDag(
	id: string,
	source: string,
	schedule: string | null,
	bodyStart = -1,
	bodyEnd = -1,
): DagBuilder {
	return {
		id,
		source,
		schedule,
		bodyStart,
		bodyEnd,
		variables: new Set<string>(),
		tasks: [],
		taskIndexes: new Map<string, number>(),
		taskGroups: [],
		dependencies: [],
		producedAssets: [],
		consumedAssets: [],
	};
}

function addScheduledAssets(
	dag: DagBuilder,
	assets: readonly StaticAsset[],
): void {
	for (const asset of assets) {
		dag.consumedAssets.push({
			...asset,
			via: "schedule",
			basis: "heuristic",
			confidence: "medium",
		});
	}
}

function referenceCall(
	tokens: readonly PythonToken[],
	segment: Segment,
): CallInfo | null {
	const call = parseCall(tokens, segment.start);
	return call !== null && call.close === segment.end - 1 ? call : null;
}

function expressionStart(
	tokens: readonly PythonToken[],
	operator: number,
): number {
	let start = operator - 1;
	const token = tokens[start];
	if (token?.pair !== null && token?.pair !== undefined && token.pair < start) {
		start = token.pair;
		if (token.value === ")") {
			let cursor = start - 1;
			while (cursor >= 0) {
				if (tokens[cursor]?.kind === "identifier") {
					cursor -= 1;
					continue;
				}
				if (tokens[cursor]?.value === ".") {
					cursor -= 1;
					continue;
				}
				break;
			}
			start = cursor + 1;
		}
	}
	return start;
}

function expressionEnd(
	tokens: readonly PythonToken[],
	operator: number,
): number {
	const start = operator + 1;
	const call = parseCall(tokens, start);
	if (call !== null) {
		return call.close + 1;
	}
	const token = tokens[start];
	if (token?.pair !== null && token?.pair !== undefined && token.pair > start) {
		return token.pair + 1;
	}
	return start + 1;
}

/** Static DAG, TaskFlow, task-group, dependency, and asset relationship extraction. */
export function extractAirflowDags(
	relativePath: string,
	tokens: readonly PythonToken[],
	imports: ImportResolver,
	redact: Redactor,
): AirflowDag[] {
	if (!imports.hasAirflowImport) {
		return [];
	}
	const assets = new AssetResolver(relativePath, tokens, imports, redact);
	const functions = decoratedFunctions(tokens);
	const dags: DagBuilder[] = [];
	const taskDefinitions = new Map<string, TaskDefinition>();
	const groupDefinitions = new Map<string, GroupDefinition>();
	const contextGroups: ContextGroup[] = [];
	const dagVariableDeclarations: Array<{
		name: string;
		dag: DagBuilder;
		index: number;
	}> = [];
	const pendingOperatorDependencies: Array<{
		call: CallInfo;
		owner: DagBuilder;
		id: string;
	}> = [];
	const taskOwners = new Map<string, Set<DagBuilder>>();
	const variableTasks = new Map<
		string,
		{ owner: DagBuilder | null; tasks: Set<string> }
	>();

	const rememberVariable = (
		name: string,
		owner: DagBuilder | null,
		taskIds: readonly string[],
	): void => {
		if (taskIds.length === 0) {
			return;
		}
		const existing = variableTasks.get(name) ?? {
			owner,
			tasks: new Set<string>(),
		};
		for (const id of taskIds) {
			existing.tasks.add(id);
		}
		variableTasks.set(name, existing);
	};
	const addTask = (owner: DagBuilder, definition: TaskDefinition): void => {
		owner.tasks.push({ ...definition.task });
		if (definition.index >= 0) {
			const existing = owner.taskIndexes.get(definition.task.id);
			if (existing === undefined || definition.index < existing) {
				owner.taskIndexes.set(definition.task.id, definition.index);
			}
		}
		let owners = taskOwners.get(definition.task.id);
		if (owners === undefined) {
			owners = new Set<DagBuilder>();
			taskOwners.set(definition.task.id, owners);
		}
		owners.add(owner);
		const produced = [...definition.produced];
		if (definition.implicitAsset !== null) {
			produced.push(definition.implicitAsset);
		}
		for (const asset of produced) {
			owner.producedAssets.push({
				...asset,
				tasks: [definition.task.id],
				basis: "heuristic",
				confidence: "medium",
			});
		}
		for (const asset of definition.consumed) {
			owner.consumedAssets.push({
				...asset,
				via: "inlet",
				basis: "heuristic",
				confidence: "medium",
			});
		}
	};

	const collectTaskReferences = (
		segment: Segment,
		owner: DagBuilder | null,
	): string[] => {
		const refs = new Set<string>();
		for (let index = segment.start; index < segment.end; index += 1) {
			const token = tokens[index];
			if (token?.kind !== "identifier") {
				continue;
			}
			if (tokens[index - 1]?.value === ".") {
				continue;
			}
			if (tokens[index + 1]?.value === "=") {
				continue;
			}
			const variable = variableTasks.get(token.value);
			if (
				variable !== undefined &&
				(owner === null || variable.owner === null || variable.owner === owner)
			) {
				for (const id of variable.tasks) {
					refs.add(id);
				}
			}
			const next = tokens[index + 1]?.value;
			if (next === "(" || next === ".") {
				const nested = parseCall(tokens, index);
				const nestedTask =
					nested === null ? null : taskForCall(nested, taskDefinitions);
				if (nestedTask !== null) {
					refs.add(nestedTask.task.id);
					if (nested !== null) {
						index = nested.close;
					}
				}
			}
		}
		return [...refs];
	};

	const addImplicitDependencies = (
		call: CallInfo,
		owner: DagBuilder,
		targetId: string,
	): void => {
		const sourceToken = tokens[call.start];
		if (sourceToken === undefined) {
			return;
		}
		const source = sourceFor(relativePath, sourceToken);
		const seen = new Set<string>();
		const argumentSegments: Segment[] = [...call.args];
		let cursor = call.close + 1;
		while (
			tokens[cursor]?.value === "." &&
			tokens[cursor + 1]?.kind === "identifier" &&
			tokens[cursor + 2]?.value === "("
		) {
			const chained = parseCall(tokens, cursor + 1);
			if (chained === null) {
				break;
			}
			argumentSegments.push(...chained.args);
			cursor = chained.close + 1;
		}
		for (const argument of argumentSegments) {
			for (const fromId of collectTaskReferences(argument, owner)) {
				if (fromId === targetId || seen.has(fromId)) {
					continue;
				}
				seen.add(fromId);
				owner.dependencies.push({ from: fromId, to: targetId, source });
			}
		}
	};

	// Register same-file @asset functions before resolving schedules that use them.
	for (const definition of functions) {
		const decorator = decoratorFor(imports, definition, "asset");
		if (decorator === null) {
			continue;
		}
		const sourceToken = tokens[decorator.index];
		if (sourceToken === undefined) {
			continue;
		}
		const implicit =
			decorator.call === null
				? {
						name: definition.name,
						uri: null,
						group: null,
						source: sourceFor(relativePath, sourceToken),
					}
				: assets.fromCall(decorator.call, definition.name);
		if (implicit !== null) {
			assets.registerFunction(definition.name, implicit);
		}
	}

	for (let index = 0; index < tokens.length; index += 1) {
		if (
			tokens[index - 1]?.value === "." ||
			tokens[index]?.kind !== "identifier"
		) {
			continue;
		}
		const call = parseCall(tokens, index);
		if (call === null || !isAirflowSymbol(imports, call.name, "DAG")) {
			continue;
		}
		const id = dagId(tokens, assets, call);
		const sourceToken = tokens[call.start];
		if (id === null || sourceToken === undefined) {
			continue;
		}
		const scheduled = scheduleFor(tokens, assets, call, redact);
		const block = withBlock(tokens, call);
		const dag = newDag(
			id,
			sourceFor(relativePath, sourceToken),
			scheduled.schedule,
			block.bodyStart,
			block.bodyEnd,
		);
		const variable = assignmentVariable(tokens, call) ?? block.variable;
		if (variable !== null) {
			dag.variables.add(variable);
			dagVariableDeclarations.push({
				name: variable,
				dag,
				index: call.start,
			});
		}
		addScheduledAssets(dag, scheduled.consumed);
		dags.push(dag);
	}

	for (const definition of functions) {
		const decorator = decoratorFor(imports, definition, "dag");
		if (decorator === null) {
			continue;
		}
		const explicitId =
			decorator.call === null
				? undefined
				: (keywordArgument(tokens, decorator.call, "dag_id") ??
					positionalArguments(tokens, decorator.call)[0]);
		const idValue =
			explicitId === undefined ? definition.name : assets.string(explicitId);
		const sourceToken = tokens[decorator.index];
		if (
			typeof idValue !== "string" ||
			idValue.length === 0 ||
			sourceToken === undefined
		) {
			continue;
		}
		const scheduled = scheduleFor(tokens, assets, decorator.call, redact);
		const dag = newDag(
			idValue,
			sourceFor(relativePath, sourceToken),
			scheduled.schedule,
			definition.bodyStart,
			definition.bodyEnd,
		);
		addScheduledAssets(dag, scheduled.consumed);
		dags.push(dag);
	}

	for (let index = 0; index < tokens.length; index += 1) {
		if (tokens[index]?.value !== "with" || !tokens[index]?.lineStart) {
			continue;
		}
		const variable = tokens[index + 1];
		if (variable?.kind !== "identifier" || tokens[index + 2]?.value !== ":") {
			continue;
		}
		const declaration = dagVariableDeclarations
			.filter(
				(candidate) =>
					candidate.name === variable.value &&
					candidate.index < index &&
					candidate.dag.bodyStart < 0,
			)
			.sort((left, right) => right.index - left.index)[0];
		if (declaration === undefined) {
			continue;
		}
		declaration.dag.bodyStart = index + 3;
		declaration.dag.bodyEnd = findBlockEnd(
			tokens,
			index + 2,
			tokens[index]?.column ?? 0,
		);
	}

	for (let index = 0; index < tokens.length; index += 1) {
		if (
			tokens[index - 1]?.value === "." ||
			tokens[index]?.kind !== "identifier"
		) {
			continue;
		}
		const call = parseCall(tokens, index);
		if (call === null || !isAirflowSymbol(imports, call.name, "TaskGroup")) {
			continue;
		}
		const block = withBlock(tokens, call);
		if (block.bodyStart < 0) {
			continue;
		}
		const idSegment =
			keywordArgument(tokens, call, "group_id") ??
			positionalArguments(tokens, call)[0];
		const idValue =
			idSegment === undefined ? undefined : assets.string(idSegment);
		if (typeof idValue !== "string" || idValue.length === 0) {
			continue;
		}
		contextGroups.push({
			id: idValue,
			variable: block.variable,
			callIndex: index,
			bodyStart: block.bodyStart,
			bodyEnd: block.bodyEnd,
		});
	}

	for (const definition of functions) {
		const taskDecorator = decoratorFor(imports, definition, "task");
		const assetDecorator = decoratorFor(imports, definition, "asset");
		const decorator = taskDecorator ?? assetDecorator;
		if (decorator !== null) {
			const idSegment =
				decorator.call === null
					? null
					: keywordArgument(tokens, decorator.call, "task_id");
			const idValue =
				idSegment === null ? definition.name : assets.string(idSegment);
			const sourceToken = tokens[decorator.index];
			if (
				typeof idValue === "string" &&
				idValue.length > 0 &&
				sourceToken !== undefined
			) {
				const outlets =
					decorator.call === null
						? null
						: keywordArgument(tokens, decorator.call, "outlets");
				const inlets =
					decorator.call === null
						? null
						: keywordArgument(tokens, decorator.call, "inlets");
				let implicitAsset: StaticAsset | null = null;
				if (assetDecorator !== null) {
					implicitAsset =
						decorator.call === null
							? {
									name: definition.name,
									uri: null,
									group: null,
									source: sourceFor(relativePath, sourceToken),
								}
							: assets.fromCall(decorator.call, definition.name);
				}
				taskDefinitions.set(definition.name, {
					functionName: definition.name,
					task: {
						id: idValue,
						operator: assetDecorator === null ? "@task" : "@asset",
						source: sourceFor(relativePath, sourceToken),
					},
					index: definition.index,
					bodyStart: definition.bodyStart,
					bodyEnd: definition.bodyEnd,
					produced: outlets === null ? [] : assets.resolveMany(outlets),
					consumed: inlets === null ? [] : assets.resolveMany(inlets),
					implicitAsset,
				});
			}
		}
		const groupDecorator = decoratorFor(imports, definition, "task_group");
		if (groupDecorator !== null) {
			const idSegment =
				groupDecorator.call === null
					? null
					: keywordArgument(tokens, groupDecorator.call, "group_id");
			const idValue =
				idSegment === null ? definition.name : assets.string(idSegment);
			if (typeof idValue === "string" && idValue.length > 0) {
				groupDefinitions.set(definition.name, {
					functionName: definition.name,
					id: idValue,
					bodyStart: definition.bodyStart,
					bodyEnd: definition.bodyEnd,
				});
			}
		}
	}

	// Standalone @asset functions become asset-backed DAGs; nested ones belong to
	// their lexically containing @dag instead.
	for (const definition of functions) {
		const decorator = decoratorFor(imports, definition, "asset");
		if (decorator === null || containingDag(dags, definition.index) !== null) {
			continue;
		}
		const sourceToken = tokens[decorator.index];
		const task = taskDefinitions.get(definition.name);
		if (sourceToken === undefined || task === undefined) {
			continue;
		}
		const scheduled = scheduleFor(tokens, assets, decorator.call, redact);
		const dag = newDag(
			definition.name,
			sourceFor(relativePath, sourceToken),
			scheduled.schedule,
		);
		addScheduledAssets(dag, scheduled.consumed);
		dags.push(dag);
		addTask(dag, task);
	}

	for (const definition of taskDefinitions.values()) {
		const owner = containingDag(dags, definition.index);
		if (owner !== null) {
			addTask(owner, definition);
		}
	}

	for (let index = 0; index < tokens.length; index += 1) {
		if (
			tokens[index - 1]?.value === "." ||
			tokens[index]?.kind !== "identifier"
		) {
			continue;
		}
		const call = parseCall(tokens, index);
		if (call === null) {
			continue;
		}
		let operator = finalName(imports.resolve(call.name));
		if (!(operator.endsWith("Operator") || operator.endsWith("Sensor"))) {
			const parts = call.name.split(".");
			const method = parts.at(-1);
			if (
				parts.length >= 2 &&
				(method === "partial" ||
					method === "expand" ||
					method === "expand_kwargs" ||
					method === "map")
			) {
				operator = finalName(imports.resolve(parts.slice(0, -1).join(".")));
			}
		}
		if (!(operator.endsWith("Operator") || operator.endsWith("Sensor"))) {
			continue;
		}
		const idSegment = keywordArgument(tokens, call, "task_id");
		const id = idSegment === null ? null : assets.string(idSegment);
		if (typeof id !== "string" || id.length === 0) {
			continue;
		}
		let owner = containingDag(dags, call.start);
		if (owner === null) {
			const dagSegment = keywordArgument(tokens, call, "dag");
			const variable =
				dagSegment !== null && dagSegment.end === dagSegment.start + 1
					? tokens[dagSegment.start]?.value
					: undefined;
			owner =
				dags.find(
					(dag) => variable !== undefined && dag.variables.has(variable),
				) ?? null;
		}
		const sourceToken = tokens[call.start];
		if (owner === null || sourceToken === undefined) {
			continue;
		}
		const outlets = keywordArgument(tokens, call, "outlets");
		const inlets = keywordArgument(tokens, call, "inlets");
		const definition: TaskDefinition = {
			functionName: "",
			task: { id, operator, source: sourceFor(relativePath, sourceToken) },
			index: call.start,
			bodyStart: -1,
			bodyEnd: -1,
			produced: outlets === null ? [] : assets.resolveMany(outlets),
			consumed: inlets === null ? [] : assets.resolveMany(inlets),
			implicitAsset: null,
		};
		addTask(owner, definition);
		pendingOperatorDependencies.push({ call, owner, id });
		const variable = assignmentVariable(tokens, call);
		if (variable !== null) {
			rememberVariable(variable, owner, [id]);
		}
	}

	const includeCall = (
		call: CallInfo,
		owner: DagBuilder,
		seenGroups = new Set<string>(),
	): string[] => {
		const localName = finalName(call.name);
		const task = taskForCall(call, taskDefinitions);
		if (task !== null) {
			addTask(owner, task);
			return [task.task.id];
		}
		const group = groupDefinitions.get(localName);
		if (group === undefined) {
			return [];
		}
		const visitKey = `${owner.id}\u0000${group.functionName}`;
		if (seenGroups.has(visitKey)) {
			return [];
		}
		seenGroups.add(visitKey);
		owner.taskGroups.push(group.id);
		const included: string[] = [];
		for (const definition of taskDefinitions.values()) {
			if (
				definition.index >= group.bodyStart &&
				definition.index < group.bodyEnd
			) {
				addTask(owner, definition);
				included.push(definition.task.id);
			}
		}
		for (let index = group.bodyStart; index < group.bodyEnd; index += 1) {
			if (tokens[index - 1]?.value === ".") {
				continue;
			}
			const nested = parseCall(tokens, index);
			if (nested === null) {
				continue;
			}
			const ids = includeCall(nested, owner, seenGroups);
			included.push(...ids);
			const nestedTask = taskForCall(nested, taskDefinitions);
			if (nestedTask !== null) {
				addImplicitDependencies(nested, owner, nestedTask.task.id);
			}
			const variable = assignmentVariable(tokens, nested);
			if (variable !== null) {
				rememberVariable(variable, owner, ids);
			}
		}
		return [...new Set(included)];
	};

	for (const dag of dags) {
		if (dag.bodyStart < 0) {
			continue;
		}
		for (const group of groupDefinitions.values()) {
			if (
				group.bodyStart >= dag.bodyStart &&
				group.bodyStart < dag.bodyEnd &&
				!ownerHasGroup(dag, group.id)
			) {
				dag.taskGroups.push(group.id);
			}
		}
		for (const group of contextGroups) {
			if (
				group.callIndex >= dag.bodyStart &&
				group.callIndex < dag.bodyEnd &&
				!ownerHasGroup(dag, group.id)
			) {
				dag.taskGroups.push(group.id);
			}
		}
		for (let index = dag.bodyStart; index < dag.bodyEnd; index += 1) {
			if (tokens[index - 1]?.value === ".") {
				continue;
			}
			const call = parseCall(tokens, index);
			if (call === null) {
				continue;
			}
			const ids = includeCall(call, dag);
			const callTask = taskForCall(call, taskDefinitions);
			if (callTask !== null) {
				addImplicitDependencies(call, dag, callTask.task.id);
			}
			const variable = assignmentVariable(tokens, call);
			if (variable !== null) {
				rememberVariable(variable, dag, ids);
			}
		}
	}

	for (const pending of pendingOperatorDependencies) {
		addImplicitDependencies(pending.call, pending.owner, pending.id);
	}

	const resolveReference = (
		segment: Segment,
		contextOwner: DagBuilder | null,
	): string[] => {
		const items = listItems(tokens, segment);
		if (items !== null) {
			return [
				...new Set(
					items.flatMap((item) => resolveReference(item, contextOwner)),
				),
			];
		}
		const call = referenceCall(tokens, segment);
		if (call !== null) {
			if (contextOwner !== null) {
				return includeCall(call, contextOwner);
			}
			const task = taskForCall(call, taskDefinitions);
			const group = groupDefinitions.get(finalName(call.name));
			if (task !== null) {
				return [task.task.id];
			}
			if (group !== undefined) {
				return [...taskDefinitions.values()]
					.filter(
						(definition) =>
							definition.index >= group.bodyStart &&
							definition.index < group.bodyEnd,
					)
					.map((definition) => definition.task.id);
			}
			return [];
		}
		if (segment.end !== segment.start + 1) {
			return [];
		}
		const identifier = tokens[segment.start];
		if (identifier?.kind !== "identifier") {
			return [];
		}
		const variable = variableTasks.get(identifier.value);
		if (variable !== undefined) {
			if (
				contextOwner !== null &&
				variable.owner !== null &&
				variable.owner !== contextOwner
			) {
				return [];
			}
			return [...variable.tasks];
		}
		for (const group of contextGroups) {
			if (group.variable !== identifier.value) {
				continue;
			}
			const groupOwner = containingDag(dags, group.callIndex);
			if (
				groupOwner === null ||
				(contextOwner !== null && groupOwner !== contextOwner)
			) {
				continue;
			}
			return [...groupOwner.taskIndexes.entries()]
				.filter(
					([, index]) => index >= group.bodyStart && index < group.bodyEnd,
				)
				.map(([id]) => id);
		}
		return [];
	};

	for (let operator = 0; operator < tokens.length; operator += 1) {
		const direction = tokens[operator]?.value;
		if (direction !== ">>" && direction !== "<<") {
			continue;
		}
		const leftSegment = {
			start: expressionStart(tokens, operator),
			end: operator,
		};
		const rightSegment = {
			start: operator + 1,
			end: expressionEnd(tokens, operator),
		};
		const contextOwner = containingDag(dags, operator);
		const left = resolveReference(leftSegment, contextOwner);
		const right = resolveReference(rightSegment, contextOwner);
		const from = direction === ">>" ? left : right;
		const to = direction === ">>" ? right : left;
		let owner = contextOwner;
		if (owner === null) {
			const candidates = new Set<DagBuilder>();
			for (const id of [...from, ...to]) {
				for (const candidate of taskOwners.get(id) ?? []) {
					candidates.add(candidate);
				}
			}
			if (candidates.size === 1) {
				owner = candidates.values().next().value ?? null;
			}
		}
		const sourceToken = tokens[operator];
		if (owner === null || sourceToken === undefined) {
			continue;
		}
		for (const fromId of from) {
			for (const toId of to) {
				if (fromId !== toId) {
					owner.dependencies.push({
						from: fromId,
						to: toId,
						source: sourceFor(relativePath, sourceToken),
					});
				}
			}
		}
	}

	return dags.map((dag) => ({
		id: dag.id,
		source: dag.source,
		schedule: dag.schedule,
		tasks: dag.tasks,
		taskGroups: dag.taskGroups,
		dependencies: dag.dependencies,
		producedAssets: dag.producedAssets,
		consumedAssets: dag.consumedAssets,
		basis: "heuristic",
		confidence: "medium",
	}));
}

function ownerHasGroup(dag: DagBuilder, id: string): boolean {
	return dag.taskGroups.includes(id);
}
