#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { build, transform } from 'esbuild';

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

{
	const source = await readFile(new URL('../webui/src/App.tsx', import.meta.url), 'utf8');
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
		pendingModelConfirmation: null,
		log() {},
		broadcast(event) { events.push(event); },
		agentTag() { return {}; },
		shellOutputs: new Map(),
		inFlightToolEvents: new Map(),
		toolsInFlight: 1,
		session: {
			rpc: {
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
	assert.equal(events.some(e => e.type === 'model_changed'), false);
	assert.match(events[0].content, /queued/);
	h.onModelChange({ newModel: 'new' });
	assert.equal(h.currentModel, 'new');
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
console.log('PASS: shell streaming, model switch outcomes/confirmation, and runtime-first transcript recovery');
