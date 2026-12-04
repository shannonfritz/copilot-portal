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
const { parseModelOptions, modelContextWindows, formatContextWindow, reasoningEffortLabel, contextWindowLabel } = settingsModule.exports;

assert.equal(reasoningEffortLabel({ reasoningEffort: 'high' }), 'High');
assert.equal(reasoningEffortLabel(null), 'Loading');
assert.equal(reasoningEffortLabel({}), 'Default');
assert.equal(reasoningEffortLabel({ reasoningEffort: 'none' }), 'None');
assert.equal(reasoningEffortLabel({ reasoningEffort: 'low' }, { defaultReasoningEffort: 'high' }), 'Low');
assert.equal(contextWindowLabel(null), 'Loading');
assert.equal(contextWindowLabel({ contextTokenLimit: 0 }), 'Default');
assert.equal(contextWindowLabel({ contextTokenLimit: NaN }), 'Default');
assert.equal(contextWindowLabel({ contextTier: 'long_context' }), 'Long');
const contextModel = {
	capabilities: { limits: { max_output_tokens: 128000 } },
	billing: { tokenPrices: { maxPromptTokens: 200000, longContext: { maxPromptTokens: 1000000 } } },
};
assert.deepEqual(modelContextWindows(contextModel), { default: 328000, long_context: 1128000 });
assert.deepEqual(modelContextWindows({ billing: contextModel.billing }), {}, 'Do not guess an unreported output allowance');
assert.deepEqual(modelContextWindows({ capabilities: contextModel.capabilities, billing: { tokenPrices: { contextMax: 200000, longContext: { contextMax: 1000000 } } } }), { default: 328000, long_context: 1128000 });
assert.deepEqual(modelContextWindows({ capabilities: contextModel.capabilities, billing: { tokenPrices: { maxPromptTokens: NaN, longContext: { maxPromptTokens: -1 } } } }), {});
assert.equal(formatContextWindow(1128000), '1.1M');
assert.equal(contextWindowLabel({ contextTier: 'long_context', contextTokenLimit: 936000 }, { contextWindows: modelContextWindows(contextModel) }), '1.1M');
assert.equal(contextWindowLabel({ contextTokenLimit: 272000 }), '272K input');
assert.equal(reasoningEffortLabel({}, { defaultReasoningEffort: 'medium' }), 'Medium (default)');
assert.deepEqual(parseModelOptions({ reasoningEffort: null, contextTier: 'default' }), { reasoningEffort: null, contextTier: 'default' });
for (const value of [null, [], { reasoningEffort: 7 }, { contextTier: 'huge' }, { autoTier: false }, { modelId: 'injected' }]) {
	assert.throws(() => parseModelOptions(value));
}

{
	const source = await readFile(new URL('../webui/src/App.tsx', import.meta.url), 'utf8');
	const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const consoleFunction = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'formatConsoleOutput');
	assert.ok(consoleFunction);
	const consoleCode = await transform(`${consoleFunction.getText(ast)}\nreturn formatConsoleOutput;`, { loader: 'ts' });
	const formatConsoleOutput = new Function(consoleCode.code)();
	assert.equal(formatConsoleOutput('\x1b[36mvite v6.4.1 \x1b[32mbuilding for production...\x1b[36m\x1b[39m\n\x1b[32m✓\x1b[39m 288 modules transformed.'), 'vite v6.4.1 building for production...\n✓ 288 modules transformed.');
	assert.equal(formatConsoleOutput('\x1b[32m\r\n  \nfirst line\nlast line\x1b[0m'), 'first line\nlast line');
	assert.equal(formatConsoleOutput('\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\'), 'link');
	assert.equal(formatConsoleOutput('\x1b]0;window title\x07text\x1b[2K\x1b[?25h'), 'text');
	for (const partial of ['\x1b', '\x1b[', '\x1b[3', '\x1b[38;2;', '\x1b]0;title']) {
		assert.equal(formatConsoleOutput(`output${partial}`), 'output', 'Partial streaming escapes must stay hidden');
	}
	assert.equal(formatConsoleOutput('  indented\n\tmore\n[36m ordinary text'), '  indented\n\tmore\n[36m ordinary text');
	const timestampFunction = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'formatMessageTimestamp');
	assert.ok(timestampFunction);
	const timestampCode = await transform(`${timestampFunction.getText(ast)}\nreturn formatMessageTimestamp;`, { loader: 'ts' });
	const formatTimestamp = new Function(timestampCode.code)();
	for (const date of [new Date(2026, 9, 15, 17, 52), new Date(2026, 0, 2, 0, 5), new Date(2025, 11, 31, 23, 59)]) {
		const prefix = `${date.getFullYear()}-${date.toLocaleDateString('en-US', { month: 'short' })}-${String(date.getDate()).padStart(2, '0')}`;
		assert.equal(formatTimestamp(date.getTime()), `${prefix} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
	}
	assert.match(source, /<span>\{formatMessageTimestamp\(timestamp\)\}\{model && ` · \$\{model\}`\}<\/span>/);
	assert.match(source, /\{formatMessageTimestamp\(msg.timestamp\)\}/);
	assert.match(source, /model: event.model/g);
	assert.match(source, /<AssistantMessageBlock[^>]+model=\{msg.model\}/);
	const footer = source.match(/<span>\{formatMessageTimestamp\(timestamp\)\}[\s\S]*?<\/span>/)[0];
	const footerCode = await transform(`return (${footer});`, { loader: 'tsx', jsx: 'transform' });
	const requireFooter = createRequire(new URL('../webui/package.json', import.meta.url));
	const renderFooter = new Function('React', 'formatMessageTimestamp', 'timestamp', 'model', footerCode.code);
	const footerMarkup = model => requireFooter('react-dom/server').renderToStaticMarkup(renderFooter(requireFooter('react'), formatTimestamp, new Date(2026, 9, 15, 17, 55).getTime(), model));
	assert.match(footerMarkup('gpt-6-astra'), /2026-Oct-15 .* · gpt-6-astra/);
	assert.doesNotMatch(footerMarkup(undefined), / · |undefined|Auto/);
	let row;
	let menu;
	function findPanel(node) {
		if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(p =>
			ts.isJsxAttribute(p) && p.name.getText(ast) === 'data-model-controls')) row = node;
		if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(p =>
			ts.isJsxAttribute(p) && p.name.getText(ast) === 'data-model-menu')) menu = node;
		ts.forEachChild(node, findPanel);
	}
	findPanel(ast);
	assert.ok(row, 'Independent model settings row must be present');
	assert.ok(menu, 'Shared popup must be present');
	const derivedStart = source.indexOf('\tconst models = liveModels');
	const derivedEnd = source.indexOf('\n\tuseEffect(', derivedStart);
	const pickerCode = await transform(`${source.slice(derivedStart, derivedEnd)}
		return (<>{${row.getText(ast)}}{showModelPicker && (${menu.getText(ast)})}</>);`, { loader: 'tsx', jsx: 'transform' });
	const uiRequire = createRequire(new URL('../webui/package.json', import.meta.url));
	const renderPicker = new Function('React', 'props', `
		const {draft,modelSettings,modelSettingsPending,draftModelOptions,onChangeModel,autoRouting,
			liveModels,info,activeModel,contextUsage,showModelPicker,setShowModelPicker,onFetchModels,
			setLiveModels,setModelSettingsError,contextWindowLabel,formatContextWindow,reasoningEffortLabel}=props;
		${pickerCode.code}
	`);
	const changes = [];
	const menus = [];
	const props = {
		draft: false, modelSettings: { modelId: 'sonnet', reasoningEffort: 'high', contextTier: 'default' },
		modelSettingsPending: false, draftModelOptions: {}, activeModel: 'sonnet', info: null,
		liveModels: [
			{ id: 'sonnet', name: 'Claude Sonnet with a very long model name', supportedReasoningEfforts: ['none', 'low', 'high'], supportsLongContext: true, contextWindows: modelContextWindows(contextModel) },
			{ id: 'auto', name: 'Auto' },
		],
		contextUsage: null, showModelPicker: null, onFetchModels: null,
		setShowModelPicker: value => menus.push(typeof value === 'function' ? value(props.showModelPicker) : value),
		onChangeModel: (...args) => changes.push(args), autoRouting: null,
		contextWindowLabel, formatContextWindow, reasoningEffortLabel,
	};
	function buttons(element) {
		if (!element || typeof element !== 'object') return [];
		if (Array.isArray(element)) return element.flatMap(buttons);
		return [...(element.type === 'button' ? [element] : []), ...buttons(element.props?.children)];
	}
	const renderSettings = overrides => renderPicker(uiRequire('react'), { ...props, ...overrides });
	const markup = overrides => uiRequire('react-dom/server').renderToStaticMarkup(renderSettings(overrides));
	const rowButtons = buttons(renderSettings());
	assert.equal(rowButtons.length, 3);
	assert.ok(rowButtons[0].props.children.some(child => child?.type === 'svg' && child.props.className === 'size-4 shrink-0'), 'Model icon must remain visible beside the model name');
	assert.deepEqual(rowButtons.map(b => b.props['aria-label']), [
		'Model: Claude Sonnet with a very long model name', 'Reasoning effort: High', 'Context window: 328K',
	]);
	rowButtons[1].props.onClick();
	assert.equal(menus.at(-1), 'effort');
	assert.ok(rowButtons.every(b => b.props.style.minHeight >= 44), 'Touch targets should be at least 44px tall');
	assert.match(markup(), /class="truncate"/);
	assert.match(markup(), /data-model-controls="true" class="flex min-w-0 items-center text-sm"/);
	assert.match(rowButtons[0].props.className, /gap-2 px-3/, 'Model icon and text must align with the other tray pickers');
	for (const picker of ['model', 'effort', 'context']) {
		const expanded = markup({ showModelPicker: picker });
		assert.match(expanded, /border-radius:0\.5rem 0\.5rem 0 0/);
		assert.match(expanded, /data-model-menu="true"[^>]+border-top:none;border-radius:0 0 0\.5rem 0\.5rem/);
		assert.match(markup({ showModelPicker: picker, contextUsage: { tokenLimit: 200000 } }), /data-model-controls="true"[^>]+border-radius:0(?:;|")/);
	}
	assert.doesNotMatch(markup(), /<br/);
	const effortButtons = buttons(renderSettings({ showModelPicker: 'effort' })).slice(3);
	effortButtons[0].props.onClick();
	assert.deepEqual(changes.at(-1), ['sonnet', { reasoningEffort: null }]);
	assert.equal(menus.at(-1), null, 'Applying a setting closes its menu');
	effortButtons[1].props.onClick();
	assert.deepEqual(changes.at(-1), ['sonnet', { reasoningEffort: 'none' }]);
	effortButtons[2].props.onClick();
	assert.deepEqual(changes.at(-1), ['sonnet', { reasoningEffort: 'low' }]);
	const contextButtons = buttons(renderSettings({ showModelPicker: 'context' })).slice(3);
	assert.match(markup({ showModelPicker: 'context' }), /328K/);
	assert.match(markup({ showModelPicker: 'context' }), /1.1M/);
	contextButtons[1].props.onClick();
	assert.deepEqual(changes.at(-1), ['sonnet', { contextTier: 'long_context' }]);
	for (const state of [{ modelSettingsPending: true }, { modelSettings: null }]) {
		assert.ok(buttons(renderSettings({ showModelPicker: 'context', ...state })).slice(3).every(b => b.props.disabled));
	}
	assert.match(markup({ modelSettings: { modelId: 'sonnet' } }), /Reasoning effort: Default/);
	const draftButtons = buttons(renderSettings({ draft: true, showModelPicker: 'effort', modelSettings: null }));
	assert.equal(draftButtons[3].props.disabled, false);
	const modelButtons = buttons(renderSettings({ showModelPicker: 'model' })).slice(3);
	modelButtons[1].props.onClick();
	assert.deepEqual(changes.at(-1), ['auto', { reasoningEffort: null, contextTier: 'default', autoTier: null }]);
	const autoProps = {
		activeModel: 'auto', modelSettings: { modelId: 'auto', autoTier: 'balance' },
		autoRouting: { defaultTier: 'balance', tiers: [
			{ id: 'balance', name: 'Balance', enabled: true },
			{ id: 'intelligence', name: 'Intelligence', enabled: true },
			{ id: 'fast', name: 'Efficiency', enabled: false, reason: 'Not entitled' },
		] },
	};
	const autoRow = buttons(renderSettings(autoProps));
	assert.equal(autoRow.length, 2);
	assert.equal(autoRow[1].props['aria-label'], 'Optimized for: Balance');
	assert.doesNotMatch(markup(autoProps), /Reasoning effort:|Context window:/);
	const autoButtons = buttons(renderSettings({ ...autoProps, showModelPicker: 'auto' })).slice(2);
	assert.equal(autoButtons.at(-1).props.disabled, true);
	assert.equal(autoButtons.at(-1).props.title, 'Not entitled');
	autoButtons[2].props.onClick();
	assert.deepEqual(changes.at(-1), ['auto', { autoTier: 'intelligence' }]);
	autoButtons[0].props.onClick();
	assert.deepEqual(changes.at(-1), ['auto', { autoTier: null }]);
	const leaveAuto = buttons(renderSettings({ ...autoProps, showModelPicker: 'model' })).slice(2);
	leaveAuto[0].props.onClick();
	assert.deepEqual(changes.at(-1), ['sonnet', { reasoningEffort: null, contextTier: 'default' }], 'Specific models must not receive autoTier, even null');
	assert.match(markup({ ...autoProps, modelSettings: { modelId: 'auto' }, autoRouting: null }), /Optimized for: Copilot default/);
	assert.match(markup({ ...autoProps, autoRouting: null, showModelPicker: 'auto' }), /does not expose optimization choices/);
	assert.doesNotMatch(markup({ ...autoProps, autoRouting: null, showModelPicker: 'auto' }), /Efficiency|Intelligence/);
	assert.match(markup({ ...autoProps, autoRouting: null, showModelPicker: 'auto', draft: true }), /after creating the session/);
	const fallbackRouting = { documentedFallback: true, tiers: [
		{ id: 'efficiency', name: 'Efficiency', enabled: true },
		{ id: 'balance', name: 'Balance', enabled: true },
		{ id: 'intelligence', name: 'Intelligence', enabled: true },
	] };
	const fallbackProps = { ...autoProps, modelSettings: { modelId: 'auto' }, autoRouting: fallbackRouting, showModelPicker: 'auto' };
	const fallbackMarkup = markup(fallbackProps);
	assert.match(fallbackMarkup, /Optimized for: Copilot default/);
	assert.match(fallbackMarkup, /Documented Copilot tiers/);
	assert.doesNotMatch(fallbackMarkup, /Default \(Balance\)|undefined/);
	const fallbackButtons = buttons(renderSettings(fallbackProps)).slice(2);
	assert.equal(fallbackButtons.length, 4);
	for (const [index, tier] of fallbackRouting.tiers.entries()) {
		assert.equal(fallbackButtons[index + 1].props.disabled, false);
		fallbackButtons[index + 1].props.onClick();
		assert.deepEqual(changes.at(-1), ['auto', { autoTier: tier.id }]);
	}
	const output = source.match(/if \(tc.type === 'tool_output'\) return \(([\s\S]*?)\n\t\);/);
	assert.ok(output, 'Streamed tool output renderer must be present');
	const render = await transform(`return (${output[1]});`, { loader: 'tsx', jsx: 'transform' });
	const requireUI = createRequire(new URL('../webui/package.json', import.meta.url));
	const { renderToStaticMarkup } = requireUI('react-dom/server');
	const element = new Function('React', 'tc', 'outputRef', 'followOutputRef', 'formatConsoleOutput', render.code)(
		requireUI('react'), { content: '\x1b[32m\r\n  \nfirst line\nlast line\x1b[0m' }, null, { current: true }, formatConsoleOutput,
	);
	const outputMarkup = renderToStaticMarkup(element);
	assert.match(outputMarkup, /max-height:calc\(6lh \+ 1rem \+ 2px\)/);
	assert.match(outputMarkup, /<pre style="margin:0;font:inherit;line-height:inherit;white-space:pre-wrap;word-break:break-all">first line\nlast line<\/pre>/);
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
	h.tokensSinceCompaction = 0;
	h.onAssistantMessage({ content: 'A response', model: 'gpt-6-astra' });
	assert.equal(events.find(e => e.type === 'message_end').model, 'gpt-6-astra');
	events.length = 0;
	h.onAssistantMessage({ content: 'Older response' });
	assert.equal(events.find(e => e.type === 'message_end').model, undefined);
	const history = SessionHandle.buildHistoryEvents([
		{ type: 'user.message', data: { content: 'First' } },
		{ type: 'assistant.message', data: { content: 'One', model: 'gpt-6-astra' } },
		{ type: 'assistant.message', data: { content: 'Two', model: 'claude-opus-5.5' } },
		{ type: 'user.message', data: { content: 'Next' } },
		{ type: 'assistant.message', data: { content: 'Legacy, no model' } },
	], undefined, false);
	assert.deepEqual(history.filter(e => e.type === 'idle').map(e => e.model), ['gpt-6-astra', 'claude-opus-5.5', undefined]);
	events.length = 0;
	h.onAssistantMessage({ content: '', reasoningText: 'Scan found customer names', toolRequests: [{ name: 'ask_user', toolCallId: 'q1' }] });
	assert.equal(events.find(e => e.type === 'message_end').reasoning, 'Scan found customer names', 'Recorded reasoning must reach the client even when none streamed');
	assert.equal(events.find(e => e.type === 'message_end').precedesQuestion, true, 'A step that asks the user is flagged so its reasoning can be shown open');
	const askHistory = SessionHandle.buildHistoryEvents([
		{ type: 'user.message', data: { content: 'Check before push?' } },
		{ type: 'assistant.message', data: { content: 'Running checks.', reasoningText: 'Plan the scan', toolRequests: [{ name: 'powershell', toolCallId: 't1' }] } },
		{ type: 'tool.execution_start', data: { toolName: 'powershell', toolCallId: 't1', arguments: { command: 'scan' } } },
		{ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'names found' } } },
		{ type: 'assistant.message', data: { content: '', reasoningText: 'Scan found customer names', toolRequests: [{ name: 'ask_user', toolCallId: 'q1' }] } },
		{ type: 'tool.execution_start', data: { toolName: 'ask_user', toolCallId: 'q1', arguments: { question: 'Push as-is?', choices: ['Yes', 'No'] } } },
		{ type: 'tool.execution_complete', data: { toolCallId: 'q1', success: true, result: { content: 'User selected: Yes' } } },
	], undefined, false);
	const idles = askHistory.filter(e => e.type === 'idle');
	assert.equal(idles[0].reasoning, 'Plan the scan');
	const contextIndex = askHistory.findIndex(e => e.type === 'idle' && e.reasoning === 'Scan found customer names');
	const questionIndex = askHistory.findIndex(e => e.type === 'delta' && e.content === 'Push as-is?');
	assert.ok(contextIndex >= 0 && askHistory[contextIndex - 1]?.type !== 'delta', 'Reasoning before a text-less question survives reload as its own row');
	assert.ok(questionIndex > contextIndex, 'The question follows the reasoning that explains it');
	assert.equal(askHistory[contextIndex].precedesQuestion, true, 'After reload, reasoning before a question is still flagged to show open');
	assert.equal(idles[0].precedesQuestion, undefined, 'Ordinary steps keep their Thought collapsed');
	assert.equal(askHistory.filter(e => e.reasoning === 'Scan found customer names').length, 1, 'Reasoning is not duplicated');
	assert.equal(SessionHandle.buildHistoryEvents([
		{ type: 'user.message', data: { content: 'Hi' } },
		{ type: 'assistant.message', data: { content: '', toolRequests: [{ name: 'ask_user', toolCallId: 'q2' }] } },
	], undefined, false).filter(e => e.type === 'idle').length, 0, 'Text-less messages without reasoning still emit nothing');
	const imageTurn = (complete, extra = []) => SessionHandle.buildHistoryEvents([
		{ type: 'user.message', data: { content: 'Look at it' } },
		{ type: 'assistant.message', data: { content: 'Viewing.', toolRequests: [{ name: 'view', toolCallId: 'v1' }] } },
		...extra,
		{ type: 'tool.execution_start', data: { toolName: 'view', toolCallId: 'v1', arguments: { path: 'C:\\shot.jpg' } } },
		{ type: 'tool.execution_complete', data: { toolCallId: 'v1', success: true, result: complete } },
		{ type: 'assistant.message', data: { content: 'Done.' } },
	], undefined, false).filter(e => e.type === 'history_image').map(e => e.images[0]);
	assert.deepEqual(imageTurn({ content: 'Viewed image', binaryResultsForLlm: [{ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }] }),
		['data:image/jpeg;base64,QUJD'], 'SDK 2 getEvents() inlines tool image bytes; reload must render them');
	assert.deepEqual(imageTurn({ content: 'Viewed image', binaryResultsForLlm: [{ type: 'image', assetId: 'sha256:x', mimeType: 'image/png' }] },
		[{ type: 'session.binary_asset', data: { assetId: 'sha256:x', mimeType: 'image/png', data: 'WFla' } }]),
		['data:image/png;base64,WFla'], 'Older runtimes reference a separate binary_asset by id');
	const userImages = (attachments, extra = []) => SessionHandle.buildHistoryEvents([
		...extra,
		{ type: 'user.message', data: { content: 'See this', attachments } },
		{ type: 'assistant.message', data: { content: 'Seen.' } },
	], undefined, false).find(e => e.type === 'history_user').images;
	assert.deepEqual(userImages([{ type: 'blob', displayName: 'image.png', mimeType: 'image/png', assetId: 'sha256:u', byteLength: 3 }],
		[{ type: 'session.binary_asset', data: { assetId: 'sha256:u', mimeType: 'image/png', data: 'VVNS' } }]),
		['data:image/png;base64,VVNS'], 'Attachments stored on disk by assetId must reload');
	assert.deepEqual(userImages([{ type: 'blob', mimeType: 'image/jpeg', data: 'SU5M' }]),
		['data:image/jpeg;base64,SU5M'], 'Inline attachments (older sessions, getEvents) still reload');
}

{
	const { h, calls } = handle({ modelId: 'sonnet' });
	await h.setModel('sonnet', false, { autoTier: null });
	assert.equal(Object.hasOwn(calls[0], 'autoTier'), false, 'Legacy clients clearing Auto must not send autoTier to a specific model');
	await h.setModel('auto', false, { autoTier: null });
	assert.equal(calls[1].autoTier, null, 'Auto still accepts clearing its routing preference');
}
{
	const { h, events } = handle();
	h.onToolShellOutput({ toolCallId: 'a', sequence: 0, stream: 'stdout', text: 'first\n' });
	h.onToolShellOutput({ toolCallId: 'a', sequence: 1, stream: 'stderr', text: 'second' });
	h.onToolShellOutput({ toolCallId: 'a', sequence: 1, text: 'duplicate' });
	assert.equal(events.length, 2);
	assert.equal(events.at(-1).content, 'first\nsecond');
	assert.equal(events.at(-1).outputSnapshot, true);
	h.isTurnActive = true;
	h.wasPortalTurn = true;
	assert.equal(h.getActiveTurnEvents().find(e => e.outputSnapshot).content, 'first\nsecond');
	h.onToolShellOutput({ toolCallId: 'b', sequence: 0, text: 'x'.repeat(100_000) });
	assert.equal(events.at(-1).content.length, 64 * 1024);
	assert.equal(h.shellOutputs.get('a').text, 'first\nsecond');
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
	h.session.rpc.model.list = async params => {
		assert.deepEqual(params, { skipCache: true });
		return { auto: { defaultTier: 'balance', tiers: [
		{ id: 'balance', displayName: 'Balanced', type: 'auto', status: { enabled: true } },
		{ id: 'unavailable', displayName: 'Unavailable', type: 'auto', status: { enabled: false, message: 'Not entitled' } },
		{ id: 'other', displayName: 'Other', type: 'other', status: { enabled: true } },
	] } };
	};
	assert.deepEqual(await h.getAutoRouting(), { defaultTier: 'balance', tiers: [
		{ id: 'balance', name: 'Balanced', enabled: true, reason: undefined },
		{ id: 'unavailable', name: 'Unavailable', enabled: false, reason: 'Not entitled' },
	] });
	for (const providers of [undefined, [], [{ kind: 'copilot' }]]) {
		h.session.rpc.model.list = async () => ({ providers });
		const routing = await h.getAutoRouting();
		assert.equal(routing.documentedFallback, true);
		assert.equal(routing.defaultTier, undefined, 'Fallback must not guess the effective default');
		assert.deepEqual(routing.tiers.map(t => t.id), ['efficiency', 'balance', 'intelligence']);
	}
	h.session.rpc.model.list = async () => ({ providers: [{ kind: 'loki' }] });
	assert.equal(await h.getAutoRouting(), null, 'Do not apply Copilot fallback to another provider');
	h.session.rpc.model.list = async () => ({ auto: { defaultTier: 'balance', tiers: [] } });
	assert.deepEqual(await h.getAutoRouting(), { defaultTier: 'balance', tiers: [] }, 'Explicitly empty discovery must stay empty');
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

{
	const source = await readFile(new URL('../src/session.ts', import.meta.url), 'utf8');
	const ast = ts.createSourceFile('session.ts', source, ts.ScriptTarget.Latest, true);
	const pool = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionPool');
	const loader = pool.members.find(node => node.name?.getText(ast) === 'loadMcpServers');
	assert.ok(loader);
	const code = await transform(`class Loader { log() {} ${loader.getText(ast)} }\nreturn new Loader().loadMcpServers();`, { loader: 'ts' });
	const path = createRequire(import.meta.url)('node:path');
	const home = path.resolve(root, 'test-home');
	const userPath = path.join(home, '.copilot', 'mcp-config.json');
	const userServers = { workiq: { command: 'workiq' }, 'microsoft-learn': { type: 'http', url: 'https://example.com/mcp' } };
	const reads = [];
	const fs = {
		existsSync(file) { reads.push(file); return true; },
		readFileSync(file) { assert.equal(file, userPath); return JSON.stringify({ mcpServers: userServers }); },
		readdirSync() { assert.fail('Plugin manifests must be left to native discovery'); },
	};
	assert.deepEqual(new Function('fs', 'os', 'path', code.code)(fs, { homedir: () => home }, path), userServers);
	assert.deepEqual(reads, [userPath]);
}

{
	for (const file of ['src/updater.ts', 'src/launcher.ts', 'start-portal.cmd', 'start-portal.sh']) {
		const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
		assert.doesNotMatch(source, /registry\.npmjs\.org/, `${file} must not fall back to public npm`);
	}
	const npmConfigCode = await transform(await readFile(new URL('../src/npm-config.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' });
	const npmFlag = setting => {
		const mod = { exports: {} };
		const require = id => {
			assert.equal(id, 'node:child_process');
			return { execSync: command => { assert.equal(command, 'npm config get allow-remote'); if (setting instanceof Error) throw setting; return Buffer.from(`${setting}\n`); } };
		};
		new Function('require', 'module', 'exports', npmConfigCode.code)(require, mod, mod.exports);
		return mod.exports.npmAllowRemoteFlag();
	};
	assert.equal(npmFlag('none'), ' --allow-remote=all');
	assert.equal(npmFlag('root'), ' --allow-remote=all');
	assert.equal(npmFlag('all'), '');
	assert.equal(npmFlag('undefined'), '', 'Older npm without the setting gets no unknown flag');
	assert.equal(npmFlag(new Error('npm missing')), '');
}

{
	// Runtimes and tools are launched by explicit path, never by whatever is first on PATH.
	for (const file of ['src/launcher.ts', 'src/server.ts', 'src/main.ts']) {
		const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
		assert.doesNotMatch(source, /where\.exe['"]?,?\s*\[?['"]copilot|copilot --server|spawn\(['"]copilot['"]|['"]copilot\.cmd['"]/, `${file} must not resolve copilot from PATH`);
	}
	const tunnelSource = await readFile(new URL('../src/tunnel.ts', import.meta.url), 'utf8');
	assert.doesNotMatch(tunnelSource, /spawn\(['"]devtunnel['"]|runCapture\(['"]devtunnel['"]|`devtunnel (show|create|port|delete|user)/, 'tunnel.ts must run the selected devtunnel binary');
	const bundlePath = fileURLToPath(new URL('./cli-runtime-test.tmp.mjs', import.meta.url));
	await build({
		absWorkingDir: root,
		stdin: { contents: "export * from './src/cli-runtime.ts'; export { pickDevtunnelBinary } from './src/tunnel.ts';", resolveDir: root, loader: 'ts' },
		bundle: true, packages: 'external', platform: 'node', format: 'esm', outfile: bundlePath,
	});
	let rtModule;
	try { rtModule = await import(`${new URL('./cli-runtime-test.tmp.mjs', import.meta.url).href}`); }
	finally { (await import('node:fs')).rmSync(bundlePath, { force: true }); }
	const { pickDevtunnelBinary, isPortalPath, describeCliRuntime, parseNetstatListeners, pickCopilotCli } = rtModule;
	const cli = (p, version) => ({ path: p, version, shell: false });
	assert.equal(pickCopilotCli([cli('shim', null), cli('winget', '1.0.119'), cli('npm', '1.0.112')], '1.0.112').path, 'npm', 'The copy matching the runtime wins');
	assert.equal(pickCopilotCli([cli('shim', null), cli('old', '1.0.98'), cli('new', '1.0.119')], '1.0.112').path, 'new', 'Otherwise the newest working copy');
	assert.equal(pickCopilotCli([cli('shim', null)], '1.0.112'), null, 'A broken shim is never used');
	const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
	assert.equal(manifest.dependencies['@github/copilot'], undefined, 'Portal does not install or update the standalone CLI');
	const updaterBundle = fileURLToPath(new URL('./updater-test.tmp.mjs', import.meta.url));
	await build({ absWorkingDir: root, entryPoints: ['src/updater.ts'], bundle: true, packages: 'external', platform: 'node', format: 'esm', outfile: updaterBundle });
	let describePackageUpdate;
	try { ({ describePackageUpdate } = await import(new URL('./updater-test.tmp.mjs', import.meta.url).href)); }
	finally { (await import('node:fs')).rmSync(updaterBundle, { force: true }); }
	const sdkUpdate = { name: '@microsoft/copilot-sdk', installed: '1.0.34', latest: '1.0.35', hasUpdate: true, runtime: { installed: '1.0.112', latest: '1.0.113' } };
	assert.equal(describePackageUpdate(sdkUpdate), 'Copilot SDK 1.0.34 → 1.0.35 (CLI 1.0.112 → 1.0.113)');
	assert.equal(describePackageUpdate({ ...sdkUpdate, runtime: { installed: '1.0.112', latest: '1.0.112' } }), 'Copilot SDK 1.0.34 → 1.0.35', 'No CLI part when the runtime is unchanged');
	const netstat = [
		'  Proto  Lokale Adresse         Remoteadresse          Status           PID',
		'  TCP    127.0.0.1:3848         0.0.0.0:0              ABHÖREN          4100',
		'  TCP    [::1]:3848             [::]:0                 ABHÖREN          4200',
		'  TCP    127.0.0.1:3848         127.0.0.1:51234        HERGESTELLT      4100',
		'  TCP    127.0.0.1:51234        127.0.0.1:3848         HERGESTELLT      9999',
		'  TCP    0.0.0.0:38480          0.0.0.0:0              ABHÖREN          5555',
		'  UDP    0.0.0.0:3848           *:*                                     6666',
	].join('\r\n');
	assert.deepEqual(parseNetstatListeners(netstat, 3848).sort(), [4100, 4200], 'Listeners are found on non-English Windows and IPv6, never clients or other ports');
	const pick = list => pickDevtunnelBinary(list)?.path;
	assert.equal(pick([{ path: 'old', version: '1.0.1200+a' }, { path: 'new', version: '1.0.1516+b' }]), 'new', 'Newest devtunnel wins regardless of PATH order');
	assert.equal(pick([{ path: 'unknown', version: null }, { path: 'known', version: '1.0.1' }]), 'known');
	assert.equal(pick([]), undefined);
	assert.equal(isPortalPath('C:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe'), false);
	assert.equal(isPortalPath(null), false);
	const saved = process.env.COPILOT_CLI_PATH;
	try {
		process.env.COPILOT_CLI_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
		assert.equal(describeCliRuntime().source, 'override', 'COPILOT_CLI_PATH deliberately selects another runtime');
		process.env.COPILOT_CLI_PATH = 'Z:\\missing\\copilot.exe';
		assert.equal(describeCliRuntime(), null, 'A missing override is reported, not replaced by a PATH lookup');
	} finally {
		if (saved === undefined) delete process.env.COPILOT_CLI_PATH; else process.env.COPILOT_CLI_PATH = saved;
	}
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
	assert.equal(calls[0].enableConfigDiscovery, true);
	// SDK 2 nests session options and streams nothing unless asked.
	assert.equal(calls[0].events?.streaming, true, 'Live message and reasoning streaming must be requested explicitly');
	assert.equal(typeof calls[0].permissions?.onRequest, 'function');
	assert.equal(typeof calls[0].interaction?.onUserInputRequest, 'function');
	assert.deepEqual(calls[0].mcp?.servers, {});
	for (const legacy of ['onPermissionRequest', 'onUserInputRequest', 'mcpServers']) assert.equal(legacy in calls[0], false, `SDK 1 option ${legacy} must not be sent`);
	assert.equal((await resumeCase(shared, new Error('connection closed'))).length, 1);
}
{
	const { parseCliUrl } = module.exports;
	assert.deepEqual(parseCliUrl('localhost:3848'), { host: 'localhost', port: 3848 });
	assert.deepEqual(parseCliUrl('http://127.0.0.1:3848/'), { host: '127.0.0.1', port: 3848 });
	assert.deepEqual(parseCliUrl('3848'), { host: 'localhost', port: 3848 });
	assert.deepEqual(parseCliUrl('[::1]:3848'), { host: '::1', port: 3848 });
	assert.throws(() => parseCliUrl('localhost'), /Invalid CLI server address/);
}
assert.equal((await resumeCase(true, new Error('tool_use missing tool_result'))).length, 1);
assert.equal((await resumeCase(false, new Error('tool_use missing tool_result')))[1], 'repair');
console.log('PASS: shell streaming, model settings/picker controls, switch outcomes/confirmation, and runtime-first transcript recovery');
