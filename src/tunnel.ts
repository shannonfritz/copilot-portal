import { spawn, spawnSync, execSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, unlinkSync, realpathSync, accessSync, chmodSync, renameSync, readdirSync, constants as fsConstants } from 'node:fs';
import { join, dirname } from 'node:path';

export interface TunnelUpgradeCheck {
	current: string | null;
	available: string | null;
}

export interface TunnelUpgradeResult {
	ok: boolean;
	message: string;
	before: string | null;
	after: string | null;
}

/** Run a command asynchronously, capturing combined output (doesn't block the event loop). */
function runCapture(cmd: string, args: string[], timeoutMs = 300_000): Promise<{ code: number | null; output: string }> {
	return new Promise((resolve) => {
		let output = '';
		let proc: ChildProcess;
		try {
			proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		} catch (e) {
			resolve({ code: -1, output: String(e) });
			return;
		}
		const timer = setTimeout(() => { try { proc.kill(); } catch {} }, timeoutMs);
		proc.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
		proc.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
		proc.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, output: output + String(e) }); });
		proc.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
	});
}

export interface TunnelConfig {
	name: string;
	allowAnonymous: boolean;
	wasRunning?: boolean;
}

export interface TunnelState {
	running: boolean;
	url?: string;
	config?: TunnelConfig;
	restarting?: boolean;
	restartFailures?: number;
}

export interface TunnelStatus {
	state: 'stopped' | 'starting' | 'running' | 'retrying' | 'needs_attention';
	desired: boolean;
	detail?: string;
	retryAt?: number;
}

type TunnelNotify = (level: 'info' | 'warning', message: string, url?: string) => void;

interface DevtunnelBinary { path: string; version: string | null }

/** "1.0.1516+7e996fe917" → [1, 0, 1516]; unknown versions sort lowest. */
function versionParts(v: string | null): number[] {
	return v ? v.split('+')[0].split('.').map(n => parseInt(n, 10) || 0) : [];
}

function compareVersions(a: string | null, b: string | null): number {
	const pa = versionParts(a), pb = versionParts(b);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? -1) - (pb[i] ?? -1);
		if (d !== 0) return d;
	}
	return 0;
}

/** The copy to run: the newest version (unknown versions rank lowest). */
export function pickDevtunnelBinary(all: DevtunnelBinary[]): DevtunnelBinary | null {
	return all.reduce<DevtunnelBinary | null>((a, b) => (!a || compareVersions(b.version, a.version) > 0 ? b : a), null);
}

/** Quote a path for a shell command string. */
function shellQuote(p: string): string {
	return /[\s"]/.test(p) ? `"${p}"` : p;
}

/**
 * Every devtunnel executable on this machine: PATH matches, plus WinGet's install
 * locations, which a long-running Portal's PATH may not include yet. Machines can
 * carry several copies (WinGet, a direct download, an old manual install); running
 * whichever happened to be first on PATH left an outdated one in use after a
 * "successful" upgrade of a different copy.
 */
export function findDevtunnelBinaries(): DevtunnelBinary[] {
	const paths: string[] = [];
	try {
		const out = execSync(process.platform === 'win32' ? 'where.exe devtunnel' : 'which -a devtunnel', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
		paths.push(...out.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
	} catch { /* none on PATH */ }
	const localAppData = process.env.LOCALAPPDATA;
	if (process.platform === 'win32' && localAppData) {
		paths.push(join(localAppData, 'Microsoft', 'WinGet', 'Links', 'devtunnel.exe'));
		const pkgs = join(localAppData, 'Microsoft', 'WinGet', 'Packages');
		try {
			for (const dir of readdirSync(pkgs)) {
				if (dir.toLowerCase().startsWith('microsoft.devtunnel_')) paths.push(join(pkgs, dir, 'devtunnel.exe'));
			}
		} catch { /* no WinGet packages */ }
	}
	const seen = new Set<string>();
	const result: DevtunnelBinary[] = [];
	for (const p of paths) {
		let real: string;
		try { real = realpathSync(p); } catch { continue; }
		const key = process.platform === 'win32' ? real.toLowerCase() : real;
		if (seen.has(key)) continue;
		seen.add(key);
		const r = spawnSync(real, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
		const m = `${r.stdout ?? ''}${r.stderr ?? ''}`.match(/Tunnel CLI version:\s*(\S+)/i);
		result.push({ path: real, version: m ? m[1] : null });
	}
	return result;
}

export class TunnelManager {
	private process: ChildProcess | null = null;
	private url: string | null = null;
	private config: TunnelConfig | null = null;
	private configPath: string;
	private port: number;

	private healthCheckTimer: ReturnType<typeof setInterval> | null = null;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private log: ((msg: string) => void) | null = null;
	private getToken: (() => string) | null = null;
	private onRestart: ((url: string) => void) | null = null;
	private notify: TunnelNotify | null = null;
	private expectedStops = new WeakSet<ChildProcess>();
	private restarting = false;
	private restartFailures = 0;
	private failureBannerShown = false;
	private outdated = false;
	private status: TunnelStatus = { state: 'stopped', desired: false };
	/** Called once when devtunnel refuses to run because the CLI is too old. */
	onOutdated: ((detail: string) => void) | null = null;
	onStatusChanged: ((status: TunnelStatus) => void) | null = null;

	constructor(dataDir: string, port: number) {
		this.configPath = join(dataDir, 'tunnel.json');
		this.port = port;
		this.loadConfig();
		this.status = this.config?.wasRunning
			? { state: 'starting', desired: true, detail: 'Waiting for Portal startup' }
			: { state: 'stopped', desired: false };
	}

	private setStatus(status: TunnelStatus): void {
		this.status = status;
		this.onStatusChanged?.(status);
	}

	getStatus(): TunnelStatus {
		return this.status;
	}

	private loadConfig(): void {
		try {
			if (existsSync(this.configPath)) {
				this.config = JSON.parse(readFileSync(this.configPath, 'utf8'));
			}
		} catch { /* ignore corrupt config */ }
	}

	private saveConfig(config: TunnelConfig): void {
		this.config = config;
		writeFileSync(this.configPath, JSON.stringify(config, null, 2) + '\n');
	}

	/** Check if devtunnel CLI is available */
	isInstalled(): boolean {
		return this.resolveBinary() !== null;
	}

	private binary: DevtunnelBinary | null | undefined;

	/** The devtunnel executable to run: the newest copy found (re-scanned after upgrades). */
	private resolveBinary(): DevtunnelBinary | null {
		if (this.binary !== undefined) return this.binary;
		const all = findDevtunnelBinaries();
		const best = pickDevtunnelBinary(all);
		this.binary = best;
		if (best) {
			const others = all.filter(b => b !== best).map(b => `${b.path} (${b.version ?? 'unknown'})`);
			const msg = `[Tunnel] Using devtunnel ${best.version ?? 'unknown version'} at ${best.path}${others.length ? `; also found ${others.join(', ')}` : ''}`;
			if (this.log) this.log(msg); else console.log(msg);
		}
		return best;
	}

	/** Command for the selected devtunnel executable (the bare name when none was found, so errors surface). */
	private bin(): string {
		return this.resolveBinary()?.path ?? 'devtunnel';
	}

	/** Check if user is logged in */
	isLoggedIn(): boolean {
		try {
			const result = execSync(`${shellQuote(this.bin())} user show`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
			return result.includes('Logged in');
		} catch { return false; }
	}

	/** True when devtunnel refused to run because the service requires a newer CLI. */
	static isOutdatedError(msg: string): boolean {
		return /older version of the devtunnel CLI/i.test(msg);
	}

	/** Manual upgrade command for this platform (shown when auto-upgrade isn't possible). */
	static upgradeCommand(): string {
		if (process.platform === 'win32') return 'winget upgrade Microsoft.devtunnel';
		if (process.platform === 'darwin') return 'brew upgrade --cask devtunnel';
		return 'curl -sL https://aka.ms/DevTunnelCliInstall | bash';
	}

	/** Installed devtunnel CLI version (e.g. "1.0.1516+7e996fe917"), or null. */
	async getVersion(): Promise<string | null> {
		const r = await runCapture(this.bin(), ['--version'], 15_000);
		const m = r.output.match(/Tunnel CLI version:\s*(\S+)/i);
		return m ? m[1] : null;
	}

	/** Compare installed vs. available versions where the platform's package manager can tell us. */
	async checkUpgrade(): Promise<TunnelUpgradeCheck> {
		const current = await this.getVersion();
		let available: string | null = null;
		try {
			if (process.platform === 'win32') {
				const r = await runCapture('winget', ['list', '--id', 'Microsoft.devtunnel', '--exact', '--accept-source-agreements', '--disable-interactivity'], 60_000);
				const line = r.output.split(/\r?\n/).find(l => /\sMicrosoft\.devtunnel\s/.test(` ${l} `));
				if (line) {
					const tokens = line.trim().split(/\s+/);
					const idx = tokens.lastIndexOf('Microsoft.devtunnel');
					const rest = tokens.slice(idx + 1); // [version, available?, source]
					if (rest.length >= 3) available = rest[1];
				}
			} else if (process.platform === 'darwin') {
				const r = await runCapture('brew', ['outdated', '--cask', '--json=v2', 'devtunnel'], 60_000);
				const json = JSON.parse(r.output.slice(r.output.indexOf('{')));
				const cask = json?.casks?.[0];
				if (cask?.current_version) available = String(cask.current_version);
			}
		} catch { /* unknown — treat as no info */ }
		return { current, available };
	}

	/** Path of the devtunnel binary Portal runs, or null. */
	private resolveBinaryPath(): string | null {
		return this.resolveBinary()?.path ?? null;
	}

	/** Replace the binary in place with the latest direct download (no admin; only if user-writable). */
	private async directDownloadUpgrade(): Promise<{ ok: boolean; message: string }> {
		const bin = this.resolveBinaryPath();
		if (!bin) return { ok: false, message: 'Could not locate the devtunnel binary.' };
		try { accessSync(dirname(bin), fsConstants.W_OK); accessSync(bin, fsConstants.W_OK); }
		catch { return { ok: false, message: `${bin} is not writable by this user.` }; }
		const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
		const url = process.platform === 'win32'
			? `https://aka.ms/TunnelsCliDownload/win-${arch}`
			: `https://tunnelsassetsprod.blob.core.windows.net/cli/linux-${arch}-devtunnel`;
		const tmp = `${bin}.new`;
		try {
			const resp = await fetch(url);
			if (!resp.ok) return { ok: false, message: `Download failed: HTTP ${resp.status}` };
			writeFileSync(tmp, Buffer.from(await resp.arrayBuffer()));
			if (process.platform !== 'win32') chmodSync(tmp, 0o755);
			const old = `${bin}.old`;
			try { if (existsSync(old)) unlinkSync(old); } catch {}
			renameSync(bin, old);
			renameSync(tmp, bin);
			try { unlinkSync(old); } catch { /* Windows may still hold it briefly; harmless */ }
			return { ok: true, message: `Replaced ${bin}` };
		} catch (e) {
			try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
			return { ok: false, message: `Direct download failed: ${String(e).split('\n')[0]}` };
		}
	}

	/**
	 * Upgrade the devtunnel CLI without elevation. Stops a running tunnel first
	 * (Windows locks the running exe); the caller restarts it afterwards.
	 */
	async upgrade(log: (msg: string) => void = () => {}): Promise<TunnelUpgradeResult> {
		const before = await this.getVersion();
		if (this.process) {
			this.shutdown();
			await new Promise(r => setTimeout(r, 3500)); // killProcess force-kills after 3s
		}
		this.outdated = false;

		let ok = false;
		let message = '';
		if (process.platform === 'win32') {
			log('Running: winget upgrade Microsoft.devtunnel');
			const r = await runCapture('winget', ['upgrade', '--id', 'Microsoft.devtunnel', '--exact', '--silent',
				'--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity']);
			if (r.code === 0) {
				ok = true;
				message = 'winget upgrade completed';
			} else if (/No installed package found/i.test(r.output)) {
				log('devtunnel was not installed by winget — downloading the latest build directly');
				({ ok, message } = await this.directDownloadUpgrade());
			} else if (/No available upgrade|No newer package versions/i.test(r.output)) {
				ok = true;
				message = 'winget reports no newer version available';
			} else {
				message = `winget exited with code ${r.code}: ${r.output.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')}`;
			}
		} else if (process.platform === 'darwin') {
			log('Running: brew upgrade --cask devtunnel');
			const r = await runCapture('brew', ['upgrade', '--cask', 'devtunnel']);
			ok = r.code === 0;
			message = ok ? 'brew upgrade completed' : `brew exited with code ${r.code}: ${r.output.trim().split('\n').slice(-3).join(' | ')}`;
		} else {
			log('Downloading the latest devtunnel build');
			({ ok, message } = await this.directDownloadUpgrade());
		}

		// Re-scan: the upgrade may have updated a different copy than the one Portal ran.
		this.binary = undefined;
		const after = await this.getVersion();
		if (!ok) message += `. Upgrade manually: ${TunnelManager.upgradeCommand()}`;
		else if (before && compareVersions(after, before) <= 0 && !/no newer version/i.test(message)) {
			message += `, but the devtunnel Portal runs (${this.bin()}) is still ${after ?? 'an unknown version'}`;
		}
		return { ok, message, before, after };
	}

	/** Generate a random tunnel name */
	static generateName(): string {
		return `portal-${randomBytes(4).toString('hex')}`;
	}

	/** Check if a named tunnel already exists */
	private tunnelExists(name: string): boolean {
		try {
			execSync(`${shellQuote(this.bin())} show ${name}`, { stdio: 'ignore' });
			return true;
		} catch { return false; }
	}

	/** Create a named tunnel with port forwarding */
	private createTunnel(name: string, allowAnonymous: boolean): void {
		const anonFlag = allowAnonymous ? ' --allow-anonymous' : '';
		execSync(`${shellQuote(this.bin())} create ${name}${anonFlag}`, { stdio: 'ignore' });
		execSync(`${shellQuote(this.bin())} port create ${name} -p ${this.port}`, { stdio: 'ignore' });
	}

	/** Start hosting the tunnel, returns the public URL */
	async start(config: TunnelConfig): Promise<string> {
		if (this.process) {
			throw new Error('Tunnel is already running');
		}

		this.outdated = false;
		this.setStatus({ state: 'starting', desired: true, detail: 'Connecting to devtunnel' });
		this.saveConfig({ ...config, wasRunning: true });

		// Ensure tunnel exists
		try {
			if (!this.tunnelExists(config.name)) {
				this.createTunnel(config.name, config.allowAnonymous);
			}
		} catch (e) {
			this.scheduleRestart(`Tunnel setup failed: ${String(e).split('\n')[0]}`);
			throw e;
		}

		return new Promise<string>((resolve, reject) => {
			const proc = spawn(this.bin(), ['host', config.name], {
				stdio: ['pipe', 'pipe', 'pipe'],
				windowsHide: true,
			});
			this.process = proc;

			let output = '';
			let settled = false;
			const timeout = setTimeout(() => {
				if (settled) return;
				settled = true;
				this.killProcess(true);
				const reason = 'Tunnel failed to start within 15 seconds';
				this.scheduleRestart(reason);
				reject(new Error(reason));
			}, 15000);

			proc.stdout?.on('data', (data: Buffer) => {
				output += data.toString();
				// Look for the connect URL
				const match = output.match(/Connect via browser:\s+(https:\/\/\S+)/);
				if (match && !settled) {
					settled = true;
					clearTimeout(timeout);
					this.url = match[1];
					this.outdated = false;
					this.setStatus({ state: 'running', desired: true, detail: 'Connected' });
					this.setWasRunning(true);
					resolve(this.url);
				}
			});

			proc.stderr?.on('data', (data: Buffer) => {
				output += data.toString();
			});

			proc.on('error', (err) => {
				clearTimeout(timeout);
				if (this.process === proc) {
					this.process = null;
					this.url = null;
				}
				if (!settled) {
					settled = true;
					this.scheduleRestart(`Tunnel process error: ${err.message}`);
					reject(err);
				} else if (!this.expectedStops.has(proc)) {
					this.scheduleRestart(`Tunnel process error: ${err.message}`);
				}
			});

			proc.on('exit', (code) => {
				clearTimeout(timeout);
				if (this.process === proc) {
					this.process = null;
					this.url = null;
				}
				if (this.expectedStops.has(proc)) return;
				const reason = `devtunnel exited${code === null ? '' : ` with code ${code}`}${output.trim() ? `: ${output.trim().slice(-500)}` : ''}`;
				if (!settled) {
					settled = true;
					this.scheduleRestart(reason);
					reject(new Error(reason));
				} else {
					this.scheduleRestart(reason);
				}
			});
		});
	}

	/** Stop the tunnel (user-initiated — clears wasRunning so it won't auto-restart) */
	stop(): void {
		this.stopHealthCheck();
		this.clearRestartTimer();
		this.setWasRunning(false);
		this.killProcess(false);
		this.outdated = false;
		this.setStatus({ state: 'stopped', desired: false, detail: 'Stopped manually' });
	}

	/** Shutdown the tunnel process (preserves wasRunning for auto-restart on next launch) */
	shutdown(): void {
		this.stopHealthCheck();
		this.clearRestartTimer();
		this.killProcess(true);
	}

	private killProcess(preserveIntent: boolean): void {
		if (this.process) {
			const proc = this.process;
			const pid = this.process.pid;
			this.expectedStops.add(proc);
			proc.kill('SIGINT');
			// Give it a moment, then force kill
			setTimeout(() => {
				if (!pid) return;
				try { process.kill(pid, 0); process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
			}, 3000);
			this.process = null;
			this.url = null;
		}
		if (!preserveIntent) this.restartFailures = 0;
	}

	/** Persist running flag so tunnel can auto-restart after server restart */
	private setWasRunning(running: boolean): void {
		if (this.config) {
			this.config.wasRunning = running;
			this.saveConfig(this.config);
		}
	}

	/** Check if tunnel should auto-start (was running before server restart) */
	shouldAutoStart(): boolean {
		return this.config?.wasRunning === true;
	}

	/** Get current state */
	getState(): TunnelState {
		return {
			running: this.process !== null,
			url: this.url ?? undefined,
			config: this.config ?? undefined,
			restarting: this.restarting || this.restartTimer !== null,
			restartFailures: this.restartFailures,
		};
	}

	/** Get the stored config (if any) */
	getConfig(): TunnelConfig | null {
		return this.config;
	}

	/** Check if config exists */
	hasConfig(): boolean {
		return this.config !== null;
	}

	/** Delete the tunnel from devtunnel service and remove local config */
	reset(): { deleted: boolean; name?: string } {
		this.stop();
		const config = this.config;
		if (config) {
			try {
				execSync(`${shellQuote(this.bin())} delete ${config.name} --force`, { stdio: 'ignore' });
			} catch { /* tunnel may not exist */ }
			try {
				if (existsSync(this.configPath)) unlinkSync(this.configPath);
			} catch {}
			this.config = null;
			return { deleted: true, name: config.name };
		}
		return { deleted: false };
	}

	/** Start periodic health checks — restarts tunnel if the relay connection goes stale. */
	startHealthCheck(getToken: () => string, onRestart: (url: string) => void, logFn: (msg: string) => void, notify?: TunnelNotify): void {
		this.stopHealthCheck();
		this.log = logFn;
		this.getToken = getToken;
		this.onRestart = onRestart;
		this.notify = notify ?? null;
		this.healthCheckTimer = setInterval(async () => {
			if (!this.config?.wasRunning) return;
			if (!this.process || !this.url) {
				this.scheduleRestart('Tunnel process is not running');
				return;
			}
			let timeout: ReturnType<typeof setTimeout> | null = null;
			try {
				const controller = new AbortController();
				timeout = setTimeout(() => controller.abort(), 10000);
				const resp = await fetch(`${this.url}/api/info?token=${getToken()}`, { signal: controller.signal });
				if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
			} catch (e) {
				this.scheduleRestart(`Health check failed: ${String(e).split('\n')[0]}`);
			} finally {
				if (timeout) clearTimeout(timeout);
			}
		}, 5 * 60 * 1000); // Every 5 minutes
	}

	stopHealthCheck(): void {
		if (this.healthCheckTimer) {
			clearInterval(this.healthCheckTimer);
			this.healthCheckTimer = null;
		}
	}

	private clearRestartTimer(): void {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
	}

	private scheduleRestart(reason: string): void {
		if (!this.config?.wasRunning || this.restartTimer || this.restarting) return;
		if (this.outdated) return; // waiting for the user to upgrade devtunnel
		if (TunnelManager.isOutdatedError(reason)) {
			// A newer copy may have been installed since we picked one (e.g. by winget
			// while Portal was running). Switch to it and retry rather than give up.
			const used = this.binary;
			this.binary = undefined;
			const now = this.resolveBinary();
			if (now && used && compareVersions(now.version, used.version) > 0) {
				this.log?.(`[Tunnel] devtunnel ${used.version} was rejected as outdated — switching to ${now.version} at ${now.path}`);
			} else {
				// Retrying can't succeed until the CLI is upgraded — stop the backoff loop.
				if (!this.outdated) {
					this.outdated = true;
					this.setStatus({ state: 'needs_attention', desired: true, detail: 'The tunnel service requires a newer devtunnel CLI' });
					this.log?.(`[Tunnel] devtunnel CLI is outdated — the tunnel service rejected it. Upgrade: ${TunnelManager.upgradeCommand()}`);
					this.notify?.('warning', 'Tunnel stopped: the devtunnel CLI on the host is outdated. Upgrade it from the Portal console (or run ' + TunnelManager.upgradeCommand() + ').');
					this.onOutdated?.(reason);
				}
				return;
			}
		}

		this.restartFailures++;
		const delayMs = Math.min(60_000, 1000 * Math.pow(2, Math.min(this.restartFailures - 1, 6)));
		const seconds = Math.round(delayMs / 1000);
		let prerequisite = '';
		if (!this.isInstalled()) prerequisite = 'devtunnel is not installed';
		else if (!this.isLoggedIn()) prerequisite = 'devtunnel is not logged in; run devtunnel user login';
		this.log?.(`[Tunnel] ${reason}${prerequisite ? ` (${prerequisite})` : ''} — retrying in ${seconds}s (attempt ${this.restartFailures})`);
		this.setStatus({
			state: prerequisite ? 'needs_attention' : 'retrying',
			desired: true,
			detail: `${prerequisite ? `${prerequisite}; ` : ''}${reason}. Retrying in ${seconds}s`,
			retryAt: Date.now() + delayMs,
		});
		if (this.restartFailures === 1) {
			this.notify?.(prerequisite ? 'warning' : 'info', prerequisite
				? `Tunnel is down: ${prerequisite}. Portal will keep retrying.`
				: 'Tunnel disconnected — reconnecting...');
		} else if (this.restartFailures >= 5 && !this.failureBannerShown) {
			this.failureBannerShown = true;
			this.notify?.('warning', `Tunnel is still down after ${this.restartFailures} reconnect attempts. Portal will keep retrying; check devtunnel locally if this continues.`);
		}
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			void this.restartNow(reason);
		}, delayMs);
	}

	private async restartNow(reason: string): Promise<void> {
		if (!this.config?.wasRunning || this.restarting) return;
		const config = this.config;
		this.restarting = true;
		this.killProcess(true);
		try {
			const newUrl = await this.start(config);
			this.restartFailures = 0;
			this.failureBannerShown = false;
			this.setStatus({ state: 'running', desired: true, detail: 'Connected' });
			this.log?.(`[Tunnel] Restarted: ${newUrl}`);
			this.onRestart?.(newUrl);
			this.notify?.('info', `Tunnel reconnected: ${newUrl}`);
		} catch (e) {
			this.restarting = false;
			this.scheduleRestart(`Restart failed after ${reason}: ${String(e).split('\n')[0]}`);
			return;
		}
		this.restarting = false;
	}
}
