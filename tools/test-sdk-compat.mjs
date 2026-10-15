#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { build, transform } from 'esbuild';
import ts from 'typescript';

// Exercise the actual TypeScript handlers without a CLI process or real transcript.
const root = fileURLToPath(new URL('../', import.meta.url));
const compiled = await build({
	absWorkingDir: root,
	entryPoints: ['src/session.ts'],
	bundle: true,
	packages: 'external',
	platform: 'node',
	format: 'cjs',
	write: false,
});
const module = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
	createRequire(new URL('../package.json', import.meta.url)), module, module.exports,
);
const { SessionHandle, SessionPool } = module.exports;
const settingsModule = { exports: {} };
const settingsCode = await transform(await readFile(new URL('../src/model-settings.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' });
new Function('module', 'exports', settingsCode.code)(settingsModule, settingsModule.exports);
const { modelSettingsLabel, parseModelOptions } = settingsModule.exports;

assert.equal(modelSettingsLabel({ modelId: 'sonnet', reasoningEffort: 'high', contextTier: 'long_context', contextTokenLimit: 936000 }), 'High · 936K context');
assert.equal(modelSettingsLabel({ modelId: 'auto', contextTier: 'default', contextTokenLimit: 128000 }), 'Auto effort · 128K context');
assert.equal(modelSettingsLabel(null), 'Settings loading');
assert.equal(modelSettingsLabel({ modelId: 'sonnet', contextTokenLimit: 200000 }, { defaultReasoningEffort: 'medium' }), 'Medium (default) · 200K context');
assert.equal(modelSettingsLabel({ modelId: 'sonnet' }, { supportedReasoningEfforts: ['high'] }), 'Server effort · Context pending');
assert.equal(modelSettingsLabel({ modelId: 'gpt-6-astra', contextTokenLimit: 272000 }), 'Server effort · 272K context');
assert.equal(modelSettingsLabel({ modelId: 'auto' }), 'Auto effort · Context pending');
assert.equal(modelSettingsLabel({ reasoningEffort: 'high', contextTokenLimit: 1048576 }), 'High · 1,048.576K context');
assert.equal(modelSettingsLabel({ contextTokenLimit: 0 }, { supportedReasoningEfforts: [] }), 'No effort control · Context pending');
assert.equal(modelSettingsLabel({ contextTokenLimit: NaN }), 'Server effort · Context pending');
assert.deepEqual(parseModelOptions({ reasoningEffort: null, contextTier: 'default' }), { reasoningEffort: null, contextTier: 'default' });
for (const value of [null, [], { reasoningEffort: 7 }, { contextTier: 'huge' }, { autoTier: false }, { modelId: 'injected' }]) {
	assert.throws(() => parseModelOptions(value));
}

{
	const source = await readFile(new URL('../webui/src/App.tsx', import.meta.url), 'utf8');
	const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	let panel;
	let pickerButton;
	function findPanel(node) {
		if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(p =>
			ts.isJsxAttribute(p) && p.name.getText(ast) === 'className' && p.initializer &&
			ts.isStringLiteral(p.initializer) && p.initializer.text === 'border-t px-3 py-2 space-y-2 text-xs')) panel = node;
		if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'button' &&
			node.openingElement.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText(ast) === 'title' &&
				p.initializer?.getText(ast).includes('settingsLabel'))) pickerButton = node;
		ts.forEachChild(node, findPanel);
	}
	findPanel(ast);
	assert.ok(panel, 'Model settings panel must be present');
	assert.ok(pickerButton, 'Collapsed model picker must show settings');
	const buttonCode = await transform(`return (${pickerButton.getText(ast)});`, { loader: 'tsx', jsx: 'transform' });
	const renderButton = new Function('React', 'currentModelName', 'settingsLabel', `
		const contextUsage = null, draft = false, showModelPicker = false;
		${buttonCode.code}
	`);
	const requireButton = createRequire(new URL('../webui/package.json', import.meta.url));
	const buttonMarkup = requireButton('react-dom/server').renderToStaticMarkup(renderButton(
		requireButton('react'), 'Claude Sonnet', modelSettingsLabel({ reasoningEffort: 'high', contextTier: 'long_context', contextTokenLimit: 936000 }),
	));
	assert.match(buttonMarkup, /title="Claude Sonnet · High · 936K context"/);
	assert.match(buttonMarkup, /class="truncate"/);
	assert.doesNotMatch(buttonMarkup, /<br/);
	const panelCode = await transform(`return (${panel.getText(ast)});`, { loader: 'tsx', jsx: 'transform' });
	const uiRequire = createRequire(new URL('../webui/package.json', import.meta.url));
	const renderPanel = new Function('React', 'props', `
		const {draft,currentModelName,modelSettingsError,isAuto,effortOptions,modelSettings,modelSettingsPending,draftModelOptions,currentModel,currentModelId,selectedSettings,onChangeModel,autoRouting}=props;
		${panelCode.code}
	`);
	const changes = [];
	const props = {
		draft: false, currentModelName: 'Sonnet', modelSettingsError: null, isAuto: false,
		effortOptions: ['low', 'high'], modelSettings: { modelId: 'sonnet', reasoningEffort: 'high', contextTier: 'default' },
		modelSettingsPending: false, draftModelOptions: {}, currentModel: { supportsLongContext: true },
		currentModelId: 'sonnet', onChangeModel: (...args) => changes.push(args), autoRouting: null,
	};
	props.selectedSettings = props.modelSettings;
	function selects(element) {
		if (!element || typeof element !== 'object') return [];
		if (Array.isArray(element)) return element.flatMap(selects);
		return [...(element.type === 'select' ? [element] : []), ...selects(element.props?.children)];
	}
	const controls = selects(renderPanel(uiRequire('react'), props));
	assert.equal(controls[0].props.value, 'high');
	controls[0].props.onChange({ target: { value: 'low' } });
	controls[1].props.onChange({ target: { value: 'long_context' } });
	assert.deepEqual(changes, [['sonnet', { reasoningEffort: 'low' }], ['sonnet', { contextTier: 'long_context' }]]);
	assert.equal(selects(renderPanel(uiRequire('react'), { ...props, modelSettingsPending: true }))[0].props.disabled, true);
	const defaultSettings = { modelId: 'sonnet' };
	const defaultControls = selects(renderPanel(uiRequire('react'), { ...props, modelSettings: defaultSettings, selectedSettings: defaultSettings }));
	assert.equal(defaultControls[0].props.value, '');
	assert.equal(defaultControls[1].props.value, '');
	assert.equal(defaultControls[1].props.children.flat().find(child => child?.props?.value === '').props.children, 'Runtime default');
	assert.equal(selects(renderPanel(uiRequire('react'), { ...props, modelSettings: null, selectedSettings: null }))[1].props.disabled, true);
	assert.equal(selects(renderPanel(uiRequire('react'), { ...props, isAuto: true, currentModel: {} })).length, 0);
	const autoControls = selects(renderPanel(uiRequire('react'), {
		...props, isAuto: true, currentModel: {}, currentModelId: 'auto',
		autoRouting: { defaultTier: 'balance', tiers: [
			{ id: 'balance', name: 'Balanced', enabled: true },
			{ id: 'fast', name: 'Unavailable tier', enabled: false },
		] },
	}));
	const unavailable = autoControls[0].props.children.flat().find(child => child?.props?.value === 'fast');
	assert.equal(unavailable.props.disabled, true);
	autoControls[0].props.onChange({ target: { value: 'balance' } });
	assert.deepEqual(changes.at(-1), ['auto', { autoTier: 'balance' }]);
	const output = source.match(/if \(tc.type === 'tool_output'\) return \(([\s\S]*?)\n\t\);/);
	assert.ok(output, 'Streamed tool output renderer must be present');
	const render = await transform(`return (${output[1]});`, { loader: 'tsx', jsx: 'transform' });
	const requireUI = createRequire(new URL('../webui/package.json', import.meta.url));
	const { renderToStaticMarkup } = requireUI('react-dom/server');
	const element = new Function('React', 'tc', 'outputRef', 'followOutputRef', render.code)(
		requireUI('react'), { content: '\r\n  \nfirst line\nlast line' }, null, { current: true },
	);
	const markup = renderToStaticMarkup(element);
	assert.match(markup, /max-height:calc\(6lh \+ 1rem \+ 2px\)/);
	assert.match(markup, /<pre style="margin:0;font:inherit;line-height:inherit;white-space:pre-wrap;word-break:break-all">first line\nlast line<\/pre>/);
	assert.match(source, /if \(tc.type === 'tool_output' && el && followOutputRef.current\) el.scrollTop = el.scrollHeight;/);
	const completion = source.match(/else if \(event.type === 'tool_complete'\) \{\s*(setToolEvents\([^\n]+);/);
	const summary = source.slice(source.indexOf('function buildToolSummary('), source.indexOf('\ninterface ToolEvent {'));
	assert.ok(completion, 'Live tool completion updater must be present');
	const compiled = await transform(`${summary}\n${completion[1]}\nreturn buildToolSummary(getRows());`, { loader: 'ts' });
	let rows = [
		{ id: 'start', type: 'tool_start', toolCallId: 'ping', toolName: 'powershell', argsContent: '{"command":"ping -n 4 google.com"}', displayLabel: 'ping -n 4 google.com' },
		{ id: 'output', type: 'tool_output', toolCallId: 'ping', content: 'Reply from google.com' },
		{ id: 'other', type: 'tool_start', toolCallId: 'other', toolName: 'view' },
	];
	const run = new Function('event', 'setToolEvents', 'getRows', compiled.code);
	const tools = run({ toolCallId: 'ping', content: 'success' }, update => { rows = update(rows); }, () => rows);
	assert.equal(rows[1].type, 'tool_output');
	assert.equal(rows[1].content, 'Reply from google.com');
	assert.equal(rows[2].type, 'tool_start');
	assert.equal(tools.filter(tool => tool.completed).length, 1);
	assert.equal(tools[0].toolName, 'powershell');
	assert.equal(tools[0].content, '{"command":"ping -n 4 google.com"}');
}

function handle(result = {}) {
	const events = [];
	const calls = [];
	const h = Object.create(SessionHandle.prototype);
	Object.assign(h, {
		currentModel: 'old',
		modelSettings: null,
		modelSettingsPending: false,
		modelStateRead: 0,
		pendingModelConfirmation: null,
		pendingModelOptions: {},
		log() {},
		broadcast(event) { events.push(event); },
		agentTag() { return {}; },
		shellOutputs: new Map(),
		inFlightToolEvents: new Map(),
		toolsInFlight: 1,
		session: {
			rpc: {
				metadata: { async contextInfo(params) {
					assert.deepEqual(params, { promptTokenLimit: 0, outputTokenLimit: 0 });
					return { contextInfo: { limit: 272000 } };
				} },
				model: {
					async switchTo(params) { calls.push(params); return result; },
					async getCurrent() { return { modelId: result.modelId ?? 'old' }; },
				},
				history: { async compact() { calls.push('compact'); } },
			},
		},
	});
	return { h, events, calls };
}

{
	const { h, events } = handle();
	h.onToolShellOutput({ toolCallId: 'a', sequence: 0, stream: 'stdout', text: 'first\n' });
	h.onToolShellOutput({ toolCallId: 'a', sequence: 1, stream: 'stderr', text: 'second' });
	h.onToolShellOutput({ toolCallId: 'a', sequence: 1, text: 'duplicate' });
	h.onToolExecutionPartialResult({ toolCallId: 'a', partialOutput: 'duplicate legacy snapshot' });
	assert.equal(events.length, 2);
	assert.equal(events.at(-1).content, 'first\nsecond');
	assert.equal(events.at(-1).outputSnapshot, true);
	h.isTurnActive = true;
	h.wasPortalTurn = true;
	assert.equal(h.getActiveTurnEvents().find(e => e.outputSnapshot).content, 'first\nsecond');
	h.onToolShellOutput({ toolCallId: 'b', sequence: 0, text: 'x'.repeat(100_000) });
	assert.equal(events.at(-1).content.length, 64 * 1024);
	assert.equal(h.shellOutputs.get('a').text, 'first\nsecond');
	h.onToolExecutionPartialResult({ toolCallId: 'legacy', partialOutput: 'legacy text' });
	assert.equal(events.at(-1).content, 'legacy text');
	h.resolveToolImages = () => [];
	h.onToolExecutionComplete({ toolCallId: 'a', success: true });
	assert.equal(h.shellOutputs.has('a'), false);
}

{
	const { h, calls, events } = handle({ modelId: 'new', warning: 'warning', persistenceError: 'save failed', deprecationWarnings: ['deprecated'] });
	await h.setModel('new');
	assert.equal(h.currentModel, 'new');
	assert.deepEqual(calls[0], { modelId: 'new', runCompactionPreflight: true, deferIfModelChangeQueued: true });
	assert.equal(events.filter(e => e.type === 'warning').length, 3);
	assert.equal(events.at(-1).model, 'new');
}
{
	const { h, events } = handle({ deferred: true, modelId: 'old' });
	await h.setModel('new');
	assert.equal(h.currentModel, 'old');
	assert.equal(events.at(-1).model, 'old');
	assert.equal(events.at(-1).modelSettingsPending, true);
	assert.match(events[0].content, /queued/);
	h.onModelChange({ newModel: 'new' });
	assert.equal(h.currentModel, 'new');
	assert.equal(h.modelSettingsPending, false);
}
{
	const { h } = handle({ deferred: true, modelId: 'new' });
	await h.setModel('new');
	assert.equal(h.currentModel, 'new');
	assert.equal(h.modelSettingsPending, false, 'A queued switch that already applied must not stay pending');
}
{
	const { h, calls, events } = handle({ confirmation: { targetModelDisplayName: 'New', currentTokens: 200, targetLimit: 100 } });
	await h.setModel('new', false, { reasoningEffort: 'high', contextTier: 'default' });
	assert.equal(events[0].modelSwitchConfirmation.options.reasoningEffort, 'high');
	await h.setModel('new', true, { reasoningEffort: 'low', contextTier: 'long_context' });
	assert.equal(calls[1], 'compact');
	assert.equal(calls[2].reasoningEffort, 'high');
	assert.equal(calls[2].contextTier, 'default');
}
{
	const { h, events } = handle();
	h.session.rpc.model.getCurrent = async () => ({ modelId: 'auto', contextTier: 'default', autoTier: 'balance', pendingAutoTier: 'intelligence' });
	await h.setModel('auto', false, { autoTier: 'intelligence' });
	assert.equal(h.modelSettings.autoTier, 'balance');
	assert.equal(h.modelSettings.pendingAutoTier, 'intelligence');
	assert.equal(events.at(-1).model, 'auto');
	h.session.rpc.model.list = async () => ({ auto: { defaultTier: 'balance', tiers: [
		{ id: 'balance', displayName: 'Balanced', type: 'auto', status: { enabled: true } },
		{ id: 'unavailable', displayName: 'Unavailable', type: 'auto', status: { enabled: false, message: 'Not entitled' } },
		{ id: 'other', displayName: 'Other', type: 'other', status: { enabled: true } },
	] } });
	assert.deepEqual(await h.getAutoRouting(), { defaultTier: 'balance', tiers: [
		{ id: 'balance', name: 'Balanced', enabled: true, reason: undefined },
		{ id: 'unavailable', name: 'Unavailable', enabled: false, reason: 'Not entitled' },
	] });
	h.session.rpc.model.getCurrent = async () => ({ modelId: 'auto', autoTier: 'balance', contextTier: 'default' });
	h.onAutoTierSwitchFailed({ reason: 'request_failed', requestedAutoTier: 'intelligence' });
	await Promise.resolve();
	assert.equal(events.some(e => e.type === 'warning' && e.content.includes('request_failed')), true);
	assert.equal(h.modelSettings.autoTier, 'balance');
	assert.equal(h.modelSettings.pendingAutoTier, undefined);
}
{
	const { h, events } = handle();
	let releaseOld;
	h.session.rpc.model.getCurrent = () => new Promise(resolve => { releaseOld = resolve; });
	const old = h.refreshModelSettings();
	h.session.rpc.model.getCurrent = async () => ({ modelId: 'new', reasoningEffort: 'high', contextTier: 'long_context' });
	await h.refreshModelSettings();
	releaseOld({ modelId: 'old' });
	await old;
	assert.equal(h.currentModel, 'new');
	assert.equal(events.length, 1);
	assert.equal(events[0].modelSettings.reasoningEffort, 'high');
}
{
	const { h } = handle();
	await h.refreshModelSettings();
	assert.equal(h.modelSettings.contextTokenLimit, 272000);
	h.session.rpc.metadata.contextInfo = async () => { throw new Error('Must reuse measured context for unchanged settings'); };
	await h.refreshModelSettings();
	assert.equal(h.modelSettings.contextTokenLimit, 272000);
	h.onSessionUsageInfo({ tokenLimit: 200000, currentTokens: 50000 });
	assert.equal(h.modelSettings.contextTokenLimit, 200000);
	h.currentEventAgentId = 'subagent';
	h.onSessionUsageInfo({ tokenLimit: 1000000 });
	assert.equal(h.modelSettings.contextTokenLimit, 200000);
}
{
	const { h, events } = handle();
	const logs = [];
	h.log = message => logs.push(message);
	h.session.rpc.metadata.contextInfo = async () => { throw new Error('context not available'); };
	await h.refreshModelSettings();
	assert.equal(h.currentModel, 'old');
	assert.equal(events.at(-1).modelSettings.contextTokenLimit, undefined);
	assert.match(logs[0], /Could not read effective context limit/);
	h.session.rpc.metadata.contextInfo = async () => ({ contextInfo: null });
	await h.refreshModelSettings();
	assert.equal(h.modelSettings.contextTokenLimit, undefined);
	h.session.rpc.metadata.contextInfo = async () => ({ contextInfo: { limit: 128000 } });
	await h.refreshModelSettings();
	assert.equal(h.modelSettings.contextTokenLimit, 128000);
	h.session.rpc.model.getCurrent = async () => ({ modelId: 'new', contextTier: 'long_context' });
	h.session.rpc.metadata.contextInfo = async () => ({ contextInfo: { limit: 936000 } });
	await h.refreshModelSettings();
	assert.equal(h.modelSettings.contextTokenLimit, 936000);
}
{
	const { h, calls, events } = handle({ confirmation: { targetModelDisplayName: 'New', currentTokens: 200, targetLimit: 100 } });
	await h.setModel('new');
	assert.equal(h.currentModel, 'old');
	assert.equal(calls.includes('compact'), false);
	assert.equal(events[0].modelSwitchConfirmation.model, 'new');
}
{
	const { h, calls } = handle({ modelId: 'new' });
	h.pendingModelConfirmation = 'new';
	await h.setModel('new', true);
	assert.equal(calls[0], 'compact');
	assert.equal(calls[1].modelId, 'new');
	await assert.rejects(h.setModel('new', true), /expired/);
}
{
	const { h, calls } = handle();
	h.pendingModelConfirmation = 'new';
	h.isTurnActive = true;
	await assert.rejects(h.setModel('new', true), /current turn/);
	assert.equal(calls.length, 0);
}
{
	const { h } = handle();
	h.session.rpc.model.switchTo = async () => { throw new Error('unavailable'); };
	await assert.rejects(h.setModel('new'), /unavailable/);
	assert.equal(h.currentModel, 'old');
}
{
	const { h, events } = handle({ status: 'cancelled', modelId: 'old' });
	await h.setModel('new');
	assert.equal(h.currentModel, 'old');
	assert.equal(events.at(-1).model, 'old');
}
{
	const { h, calls } = handle();
	h.pendingModelConfirmation = 'new';
	h.session.rpc.history.compact = async () => { throw new Error('compaction failed'); };
	await assert.rejects(h.setModel('new', true), /compaction failed/);
	assert.equal(calls.length, 0);
}

async function resumeCase(shared, error) {
	const p = Object.create(SessionPool.prototype);
	const calls = [];
	const finished = new Error('resume reached handle construction');
	Object.assign(p, {
		shared,
		log() {},
		loadMcpServers() { return {}; },
		async repairOrphanedTools() { calls.push('repair'); },
		client: {
			async listSessions() { return []; },
			async resumeSession(id, config) {
				calls.push(config);
				if (error) {
					const failure = error;
					error = null;
					throw failure;
				}
				return { get sessionId() { throw finished; } };
			},
		},
	});
	await assert.rejects(p._doConnect('00000000-0000-4000-8000-000000000001'), e => e === finished || e.message === 'connection closed' || e.message === 'tool_use missing tool_result');
	return calls;
}
for (const shared of [true, false]) {
	const calls = await resumeCase(shared);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].allowTranscriptRecovery, true);
	assert.equal(calls[0].continuePendingWork, false);
	assert.equal((await resumeCase(shared, new Error('connection closed'))).length, 1);
}
assert.equal((await resumeCase(true, new Error('tool_use missing tool_result'))).length, 1);
assert.equal((await resumeCase(false, new Error('tool_use missing tool_result')))[1], 'repair');
console.log('PASS: shell streaming, model settings/picker controls, switch outcomes/confirmation, and runtime-first transcript recovery');
