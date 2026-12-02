/**
 * The Copilot runtime Portal runs and talks to.
 *
 * Portal used to start whichever `copilot` was first on PATH (VS Code's shim, a
 * WinGet/Store install, an old npm global...). That binary was unrelated to the
 * SDK Portal ships, so a mismatched runtime caused "SDK protocol version mismatch"
 * errors, and a broken shim silently forced standalone mode. The SDK now ships
 * its own runtime (`@github/copilot-sdk-<platform>`), matched to that SDK, so
 * Portal launches exactly that one by full path. `COPILOT_CLI_PATH` (the SDK's own
 * override) still selects a different runtime deliberately.
 *
 * On Windows a running executable locks its files, so the shared server runs from
 * a per-version copy outside node_modules; otherwise npm couldn't replace the SDK
 * package during an in-app update.
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliSpawnEnv } from './cli-env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, '..');
const NODE_MODULES = path.join(PROJECT_ROOT, 'node_modules');
const RUNTIME_CACHE = path.join(PROJECT_ROOT, '.cli-runtime');

export interface CliRuntime {
	path: string;
	source: 'override' | 'bundled';
	/** Changes whenever a different runtime would be launched (used to detect updates). */
	key: string;
	/** CLI version this runtime implements, when known. */
	version: string | null;
}

function readJson(file: string): Record<string, unknown> | null {
	try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isMusl(): boolean {
	if (process.platform !== 'linux') return false;
	try {
		const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
		return !header?.glibcVersionRuntime;
	} catch { return false; }
}

/** Platform suffix used by Copilot's per-platform packages (e.g. win32-arm64, linuxmusl-x64). */
export function runtimePlatform(): string {
	const os = process.platform === 'linux' && isMusl() ? 'linuxmusl' : process.platform;
	return `${os}-${process.arch}`;
}

/** SDK packages Portal can run on, newest first: SDK 2 renamed `@github/copilot-sdk` to
 *  `@microsoft/copilot-sdk` (same runtime layout and launch arguments). Recognizing both
 *  lets this Portal's updater and launcher carry an in-app update onto a Portal built on
 *  either one. */
const SDK_PACKAGES = ['@microsoft/copilot-sdk', '@github/copilot-sdk'] as const;

/** The installed SDK package name (defaults to the one this Portal was built with). */
export function installedSdkPackage(): string {
	return SDK_PACKAGES.find(name => fs.existsSync(path.join(NODE_MODULES, ...name.split('/'), 'package.json'))) ?? '@github/copilot-sdk';
}

/** CLI version the installed SDK was built against (and whose runtime it bundles). */
export function expectedCliVersion(): string | null {
	const v = readJson(path.join(NODE_MODULES, ...installedSdkPackage().split('/'), 'package.json'))?.copilotCliVersion;
	return typeof v === 'string' && v ? v : null;
}

function bundledPackageName(): string {
	return `${installedSdkPackage()}-${runtimePlatform()}`;
}

function bundledPackageDir(): string {
	return path.join(NODE_MODULES, ...bundledPackageName().split('/'));
}

function wrapperName(): string {
	return process.platform === 'win32' ? 'copilot-runtime.exe' : 'copilot-runtime';
}

function wrapperIn(packageDir: string): string {
	return path.join(packageDir, 'prebuilds', runtimePlatform(), wrapperName());
}

function isCompleteRuntime(packageDir: string): boolean {
	const prebuilds = path.join(packageDir, 'prebuilds', runtimePlatform());
	return fs.existsSync(path.join(prebuilds, wrapperName())) && fs.existsSync(path.join(prebuilds, 'runtime.node'));
}

/** The runtime that would be launched, without copying anything. */
export function describeCliRuntime(): CliRuntime | null {
	const override = process.env.COPILOT_CLI_PATH?.trim();
	if (override) {
		return fs.existsSync(override) ? { path: override, source: 'override', key: `override:${override}`, version: null } : null;
	}
	const dir = bundledPackageDir();
	if (!isCompleteRuntime(dir)) return null;
	const pkgVersion = readJson(path.join(dir, 'package.json'))?.version;
	return {
		path: wrapperIn(dir),
		source: 'bundled',
		key: `${typeof pkgVersion === 'string' ? pkgVersion : 'unknown'}-${runtimePlatform()}`,
		version: expectedCliVersion(),
	};
}

/** Copy the bundled runtime outside node_modules (Windows only) and prune stale copies. */
function materializeForServer(runtime: CliRuntime, log: (msg: string) => void): string {
	if (runtime.source !== 'bundled' || process.platform !== 'win32') return runtime.path;
	const target = path.join(RUNTIME_CACHE, runtime.key);
	// Written last: a copy without it was interrupted. Copy in place rather than
	// renaming a staging folder — antivirus briefly holds new executables open,
	// which makes the rename fail on Windows.
	const marker = path.join(target, '.complete');
	if (!fs.existsSync(marker) || !isCompleteRuntime(target)) {
		log(`[Runtime] Copying Copilot runtime ${runtime.version ?? runtime.key} to ${target} (first start after an update; may take a minute)`);
		fs.rmSync(target, { recursive: true, force: true });
		fs.cpSync(bundledPackageDir(), target, { recursive: true });
		fs.writeFileSync(marker, `${runtime.key}\n`);
	}
	// Remove copies from earlier versions; one still running stays locked and is retried next time.
	for (const entry of fs.readdirSync(RUNTIME_CACHE)) {
		if (entry === runtime.key) continue;
		try { fs.rmSync(path.join(RUNTIME_CACHE, entry), { recursive: true, force: true }); } catch { /* in use */ }
	}
	return wrapperIn(target);
}

/** Start the runtime as a detached headless server on `port`. Returns the launched runtime, or null. */
export function startCliServer(port: number, log: (msg: string) => void): (CliRuntime & { pid: number | null }) | null {
	const runtime = describeCliRuntime();
	if (!runtime) {
		log(process.env.COPILOT_CLI_PATH
			? `[Runtime] COPILOT_CLI_PATH points to a missing file: ${process.env.COPILOT_CLI_PATH}`
			: `[Runtime] Copilot runtime for ${runtimePlatform()} is missing from node_modules — reinstall ${installedSdkPackage()}`);
		return null;
	}
	let exe: string;
	try {
		exe = materializeForServer(runtime, log);
	} catch (e) {
		log(`[Runtime] Could not prepare the Copilot runtime: ${String(e).split('\n')[0]}`);
		return null;
	}
	const child = spawn(exe, ['--headless', '--no-auto-update', '--port', String(port)], {
		detached: true,
		stdio: 'ignore',
		windowsHide: true,
		env: cliSpawnEnv(),
	});
	child.on('error', (e) => log(`[Runtime] Failed to start ${exe}: ${e.message}`));
	child.unref();
	log(`[Runtime] Started Copilot runtime${runtime.version ? ` ${runtime.version}` : ''} (${runtime.source}) on port ${port}: ${exe}`);
	return { ...runtime, path: exe, pid: child.pid ?? null };
}

/** PIDs listening on `port` in `netstat -ano` output. Language-neutral: netstat translates
 *  the state column, so listening sockets are identified by their unconnected foreign
 *  address. Covers IPv4 and IPv6. */
export function parseNetstatListeners(output: string, port: number): number[] {
	const pids = new Set<number>();
	for (const line of output.split(/\r?\n/)) {
		const cols = line.trim().split(/\s+/);
		if (cols.length >= 5 && /^TCP/i.test(cols[0]) && cols[1].endsWith(`:${port}`) && /^(0\.0\.0\.0|\[::\]):0$/.test(cols[2])) {
			const pid = Number(cols[cols.length - 1]);
			if (pid > 0) pids.add(pid);
		}
	}
	return [...pids];
}

/** PIDs listening on a local TCP port. */
export function listeningPids(port: number): number[] {
	const pids = new Set<number>();
	try {
		if (process.platform === 'win32') {
			const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
			for (const pid of parseNetstatListeners(out, port)) pids.add(pid);
		} else {
			const out = spawnSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout ?? '';
			for (const s of out.split(/\s+/)) if (/^\d+$/.test(s)) pids.add(Number(s));
		}
	} catch { /* tool unavailable */ }
	pids.delete(0);
	return [...pids];
}

/** Executable path of a process, or null. */
export function processPath(pid: number): string | null {
	try {
		if (process.platform === 'win32') {
			const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).Path`], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
			return r.stdout?.trim() || null;
		}
		if (process.platform === 'linux') return fs.readlinkSync(`/proc/${pid}/exe`);
		const r = spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' });
		return r.stdout?.trim() || null;
	} catch { return null; }
}

/** True when a path is inside this Portal installation (a runtime Portal itself launched). */
export function isPortalPath(file: string | null): boolean {
	if (!file) return false;
	const norm = (p: string) => path.resolve(p.replace(/^\\\\\?\\/, '')).toLowerCase();
	const root = norm(PROJECT_ROOT) + path.sep;
	return norm(file).startsWith(root);
}

/** Stop every process listening on `port`. Synchronous so it works in exit handlers. */
export function stopListeners(port: number): void {
	for (const pid of listeningPids(port)) {
		try { process.kill(pid); } catch { /* already gone */ }
	}
}

/** Report on a running runtime server, verifying protocol compatibility via the installed SDK. */
export async function probeCliServer(port: number): Promise<{ ok: true; version: string | null; protocolVersion: number | null } | { ok: false; error: string }> {
	let client: { start(): Promise<void>; getStatus(): Promise<unknown>; stop(): Promise<unknown> };
	try {
		if (installedSdkPackage() === '@microsoft/copilot-sdk') {
			// SDK 2: attached TCP takes host and port, and a client mode is required.
			const sdk = await import('@microsoft/copilot-sdk' as string);
			client = new sdk.CopilotClient({ mode: 'coding-agent', runtime: sdk.RuntimeConnection.forTcp('localhost', port) });
		} else {
			const sdk = await import('@github/copilot-sdk');
			client = new sdk.CopilotClient({ connection: sdk.RuntimeConnection.forUri(`localhost:${port}`) });
		}
	} catch (e) {
		return { ok: false, error: `could not load the Copilot SDK: ${String((e as Error)?.message ?? e).split('\n')[0]}` };
	}
	let timer: NodeJS.Timeout | undefined;
	try {
		const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out after 15s')), 15_000); });
		await Promise.race([client.start(), timeout]);
		const status = await Promise.race([client.getStatus(), timeout]) as { version?: string; protocolVersion?: number };
		return { ok: true, version: status.version ?? null, protocolVersion: status.protocolVersion ?? null };
	} catch (e) {
		return { ok: false, error: String((e as Error)?.message ?? e).split('\n')[0] };
	} finally {
		if (timer) clearTimeout(timer);
		await client.stop().catch(() => {});
	}
}

export interface CopilotCli { path: string; version: string | null; shell: boolean }

/** Prefer the copy matching the runtime's version (TUI mode replaces Portal's server, so a
 *  match avoids a protocol mismatch); otherwise the newest copy that ran. */
export function pickCopilotCli(all: CopilotCli[], expected: string | null): CopilotCli | null {
	const working = all.filter(c => c.version);
	const exact = expected ? working.find(c => c.version === expected) : undefined;
	if (exact) return exact;
	const parts = (v: string) => v.split('.').map(n => parseInt(n, 10) || 0);
	return working.reduce<CopilotCli | null>((best, c) => {
		if (!best) return c;
		const a = parts(c.version!), b = parts(best.version!);
		for (let i = 0; i < Math.max(a.length, b.length); i++) {
			if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0) ? c : best;
		}
		return best;
	}, null);
}

/**
 * The user-installed Copilot CLI (WinGet, the Store, npm global...), used for sign-in and
 * TUI mode. Portal doesn't install or update it. Copies that fail to report a version
 * (such as VS Code's shim without its package) are skipped.
 */
export function findCopilotCli(): CopilotCli | null {
	const paths: string[] = [];
	try {
		const out = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', process.platform === 'win32' ? ['copilot'] : ['-a', 'copilot'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
		paths.push(...out.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
	} catch { /* none on PATH */ }
	if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
		// A long-running Portal's PATH may predate a WinGet install.
		paths.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'copilot.exe'));
	}
	const seen = new Set<string>();
	const found: CopilotCli[] = [];
	for (const p of paths) {
		if (process.platform === 'win32' && !/\.(exe|cmd)$/i.test(p)) continue; // where.exe also lists extensionless and .ps1 shims
		if (isPortalPath(p) || !fs.existsSync(p)) continue;
		const key = process.platform === 'win32' ? p.toLowerCase() : p;
		if (seen.has(key)) continue;
		seen.add(key);
		const shell = /\.cmd$/i.test(p);
		const r = spawnSync(shell ? `"${p}"` : p, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true, shell });
		const m = `${r.stdout ?? ''}${r.stderr ?? ''}`.match(/Copilot CLI\s+(\d+\.\d+\.\d+)/i);
		found.push({ path: p, version: m ? m[1] : null, shell });
	}
	return pickCopilotCli(found, expectedCliVersion());
}

/** How to install the Copilot CLI on this platform. */
export function copilotCliInstallHint(): string {
	if (process.platform === 'win32') return 'winget install GitHub.Copilot';
	if (process.platform === 'darwin') return 'brew install copilot-cli';
	return 'npm install -g @github/copilot';
}

/** Problems with the installed Copilot runtime that would break Portal (empty when healthy). */
export function runtimeInstallProblems(): string[] {
	if (process.env.COPILOT_CLI_PATH || isCompleteRuntime(bundledPackageDir())) return [];
	return [`${bundledPackageName()} (the Copilot runtime) is missing or incomplete`];
}
