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
}

export interface AutoRouting {
	defaultTier: string;
	tiers: Array<{ id: string; name: string; enabled: boolean; reason?: string }>;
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

export function modelSettingsLabel(settings: ModelSettings | null, model?: ModelChoice): string {
	if (!settings) return 'Settings loading';
	const effortLevel = settings.reasoningEffort ?? (settings.modelId === 'auto' ? undefined : model?.defaultReasoningEffort);
	const effort = effortLevel
		? `${effortLevel[0].toUpperCase()}${effortLevel.slice(1)}${settings.reasoningEffort ? '' : ' (default)'}`
		: settings.modelId === 'auto' ? 'Auto effort'
		: model && model.supportedReasoningEfforts?.length === 0 ? 'No effort control' : 'Server effort';
	const limit = settings.contextTokenLimit;
	const context = limit && Number.isFinite(limit) && limit > 0
		? `${(limit / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })}K context`
		: 'Context pending';
	return `${effort} · ${context}`;
}
