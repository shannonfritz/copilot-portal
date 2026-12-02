/**
 * Bootstrapper: the long-lived process behind start-portal.cmd/.sh and the
 * container entrypoint. It only (re)starts the supervisor (supervisor.ts), which
 * manages the CLI server, dependencies, and the portal server.
 *
 * Why it exists: a running process keeps the code it loaded at startup, so an
 * in-app update's restart used to be handled by the OLD launcher logic. The
 * supervisor instead exits with RELOAD_CODE on every restart, and this loop starts
 * a fresh one from disk — so the newly installed version handles its own restart.
 *
 * Keep this file small and dependency-free (Node built-ins only): an update can't
 * change the copy that is already running, so it must stay correct for any future
 * supervisor.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// Asks for a fresh supervisor. Keep in sync with supervisor.ts.
const RELOAD_CODE = 77;

const supervisorScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'supervisor.js');
const args = process.argv.slice(2);
let child: ChildProcess | null = null;
let runs = 0;

function run(): void {
	const env: NodeJS.ProcessEnv = { ...process.env, PORTAL_BOOTSTRAP: '1' };
	// Only the first start opens a browser; reloads already have a tab open.
	if (runs++ > 0) env.PORTAL_NO_AUTOLAUNCH = '1';
	child = spawn(process.execPath, [supervisorScript, ...args], { cwd: process.cwd(), stdio: 'inherit', env });
	child.on('error', (e) => {
		console.error(`[Launcher] Could not start ${supervisorScript}: ${e.message}`);
		process.exit(1);
	});
	child.on('exit', (code, signal) => {
		child = null;
		if (code === RELOAD_CODE) {
			setTimeout(run, 300);
			return;
		}
		process.exit(code ?? (signal ? 1 : 0));
	});
}

// The supervisor handles shutdown. On Windows, Ctrl+C reaches every process in the
// console, so there's nothing to forward; elsewhere (e.g. `docker stop` signals only
// PID 1) pass the signal on. Either way, stay alive until the supervisor exits.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
	process.on(sig, () => {
		if (process.platform !== 'win32') child?.kill(sig);
	});
}

run();
