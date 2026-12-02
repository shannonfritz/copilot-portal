// Normalizes the Copilot SDK's vscode-jsonrpc/node imports after npm install.
// Older SDK releases (with vscode-jsonrpc 8.x, which has no "exports" map) shipped
// a bare `vscode-jsonrpc/node` ESM import that fails on Node 18+, so it needs the
// `.js` extension. Newer vscode-jsonrpc (9+) exports `./node` and rejects
// `./node.js`. Pick whichever form the installed vscode-jsonrpc supports and
// rewrite every SDK dist file to match. The SDK was renamed from
// @github/copilot-sdk to @microsoft/copilot-sdk in v2; handle either.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';

const sdkDist = ['node_modules/@microsoft/copilot-sdk/dist', 'node_modules/@github/copilot-sdk/dist'].find(existsSync);
if (!sdkDist) {
	console.error('patch: Copilot SDK not found — run npm install first');
	process.exit(1);
}

const rpcPkgPath = ['node_modules/vscode-jsonrpc/package.json', join(sdkDist, '..', 'node_modules/vscode-jsonrpc/package.json')]
	.reverse().find(existsSync);
const rpcExports = rpcPkgPath ? JSON.parse(readFileSync(rpcPkgPath, 'utf8')).exports : undefined;
const wanted = rpcExports && rpcExports['./node'] ? 'vscode-jsonrpc/node' : 'vscode-jsonrpc/node.js';

const files = [];
const walk = (dir) => {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) walk(p);
		else if (/\.(m?js)$/.test(e.name)) files.push(p);
	}
};
walk(sdkDist);

const pattern = /(["'])vscode-jsonrpc\/node(?:\.js)?\1/g;
let changed = 0;
for (const f of files) {
	const src = readFileSync(f, 'utf8');
	const fixed = src.replace(pattern, (_m, q) => `${q}${wanted}${q}`);
	if (fixed !== src) { writeFileSync(f, fixed); changed++; }
}

const bad = files.filter((f) => [...readFileSync(f, 'utf8').matchAll(pattern)].some((m) => m[0].slice(1, -1) !== wanted));
if (bad.length) {
	console.error(`patch: ERROR — ${bad.length} file(s) still have the wrong vscode-jsonrpc import`);
	process.exit(1);
}
console.log(changed ? `patch: normalized ${changed} file(s) to '${wanted}'` : `patch: already '${wanted}', nothing to do`);
