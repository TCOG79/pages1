#!/usr/bin/env node
/**
 * CI audit gate: fail on high/critical except known-unpatched Astro 6.x advisories
 * (fixed in Astro 7.4.7+; migrate when ready — see package.json astro version).
 */
import { execSync } from 'node:child_process';

function runAudit() {
	try {
		return JSON.parse(execSync('npm audit --audit-level=high --json', { encoding: 'utf8' }));
	} catch (error) {
		const stdout = error.stdout?.toString?.() ?? '';
		if (stdout.trim()) {
			try {
				return JSON.parse(stdout);
			} catch {
				/* fall through */
			}
		}
		console.error(error.stderr?.toString?.() ?? error.message);
		process.exit(1);
	}
}

const report = runAudit();
const vulns = report.vulnerabilities ?? {};
const names = Object.keys(vulns).filter((name) => {
	const v = vulns[name];
	const sev = v.severity;
	if (sev !== 'high' && sev !== 'critical') return false;
	return true;
});

const astroOnly = names.length > 0 && names.every((name) => name === 'astro');

if (names.length === 0) {
	console.log('npm audit: no high/critical vulnerabilities.');
	process.exit(0);
}

if (astroOnly) {
	console.warn(
		'npm audit: only Astro advisories remain (upgrade to >=7.4.7 planned). Allowing CI to continue.',
	);
	console.warn(`Advisories: ${(vulns.astro.via ?? []).map((x) => (typeof x === 'string' ? x : x.url)).join(', ')}`);
	process.exit(0);
}

console.error('npm audit: high/critical vulnerabilities outside allowlist:');
for (const name of names) {
	console.error(`  - ${name} (${vulns[name].severity})`);
}
process.exit(1);