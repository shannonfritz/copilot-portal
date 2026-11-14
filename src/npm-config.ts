import { execSync } from 'node:child_process';

let allowRemoteFlag: string | undefined;

/**
 * npm 12 defaults `allow-remote` to `none`, which refuses registry tarballs served
 * from a different host than the configured registry. Approved package proxies
 * (for example, packagefeedproxy.microsoft.io) commonly do exactly that, so
 * Portal's own installs would fail with EALLOWREMOTE. Re-allow it only for those
 * commands, and only when npm reports a restriction; older npm versions that
 * don't know the setting receive no extra flag.
 */
export function npmAllowRemoteFlag(): string {
	if (allowRemoteFlag !== undefined) return allowRemoteFlag;
	try {
		const value = execSync('npm config get allow-remote', { stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 })
			.toString().trim();
		allowRemoteFlag = value === 'none' || value === 'root' ? ' --allow-remote=all' : '';
	} catch {
		allowRemoteFlag = '';
	}
	return allowRemoteFlag;
}
