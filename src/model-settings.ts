export interface ModelSettings {
	modelId?: string;
	reasoningEffort?: string;
	contextTier?: 'default' | 'long_context';
	contextTokenLimit?: number;
	autoTier?: string;
	pendingAutoTier?: string | null;
	activatingAutoTier?: string | null;
}

export interface ModelOptions {
	reasoningEffort?: string | null;
	contextTier?: 'default' | 'long_context';
	autoTier?: string | null;
}

export interface ModelChoice {
	id: string;
	name: string;
	contextWindow?: number;
	vision?: boolean;
	reasoning?: boolean;
	premium?: boolean;
	multiplier?: number;
	priceCategory?: string | null;
	supportedReasoningEfforts?: string[];
	defaultReasoningEffort?: string;
	supportsLongContext?: boolean;
	contextWindows?: Partial<Record<'default' | 'long_context', number>>;
}

export interface AutoRouting {
	defaultTier?: string;
	documentedFallback?: boolean;
	tiers: Array<{ id: string; name: string; enabled: boolean; reason?: string }>;
}

interface ContextCatalogEntry {
	capabilities?: { limits?: { max_output_tokens?: number } };
	billing?: { tokenPrices?: {
		maxPromptTokens?: number;
		contextMax?: number;
		longContext?: { maxPromptTokens?: number; contextMax?: number };
	} };
}

export function modelContextWindows(model: ContextCatalogEntry): ModelChoice['contextWindows'] {
	const prices = model.billing?.tokenPrices;
	const output = model.capabilities?.limits?.max_output_tokens;
	const windows: NonNullable<ModelChoice['contextWindows']> = {};
	if (output === undefined || !Number.isFinite(output) || output < 0) return windows;
	for (const tier of ['default', 'long_context'] as const) {
		const price = tier === 'default' ? prices : prices?.longContext;
		const prompt = price?.maxPromptTokens ?? price?.contextMax;
		if (prompt !== undefined && Number.isFinite(prompt) && prompt > 0) windows[tier] = prompt + output;
	}
	return windows;
}

export function formatContextWindow(tokens: number): string {
	return tokens >= 1_000_000
		? `${(tokens / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`
		: `${(tokens / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })}K`;
}

export function reasoningEffortLabel(settings: ModelSettings | null, model?: ModelChoice): string {
	if (!settings) return 'Loading';
	const effort = settings.reasoningEffort ?? model?.defaultReasoningEffort;
	return effort ? `${effort[0].toUpperCase()}${effort.slice(1)}${settings.reasoningEffort ? '' : ' (default)'}` : 'Default';
}

export function contextWindowLabel(settings: ModelSettings | null, model?: ModelChoice): string {
	if (!settings) return 'Loading';
	const tier = settings.contextTier ?? 'default';
	const total = model?.contextWindows?.[tier];
	if (total) return formatContextWindow(total);
	const input = settings.contextTokenLimit;
	if (input && Number.isFinite(input) && input > 0) return `${formatContextWindow(input)} input`;
	return tier === 'long_context' ? 'Long' : 'Default';
}

export function parseModelOptions(value: unknown): ModelOptions {
	if (value === undefined) return {};
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid model settings');
	const input = value as Record<string, unknown>;
	for (const key of Object.keys(input)) {
		if (key !== 'reasoningEffort' && key !== 'contextTier' && key !== 'autoTier') throw new Error(`Unknown model setting: ${key}`);
	}
	const result: ModelOptions = {};
	if ('reasoningEffort' in input) {
		if (input.reasoningEffort !== null && (typeof input.reasoningEffort !== 'string' || !input.reasoningEffort)) throw new Error('Invalid effort');
		result.reasoningEffort = input.reasoningEffort;
	}
	if ('contextTier' in input) {
		if (input.contextTier !== 'default' && input.contextTier !== 'long_context') throw new Error('Invalid context tier');
		result.contextTier = input.contextTier;
	}
	if ('autoTier' in input) {
		if (input.autoTier !== null && (typeof input.autoTier !== 'string' || !input.autoTier)) throw new Error('Invalid Auto preference');
		result.autoTier = input.autoTier;
	}
	return result;
}
