#!/usr/bin/env node
/**
 * CI audit gate: fail on high/critical except known Astro 6.x advisories
 * whose fix is the Astro 7 upgrade.
 */
import { execSync } from 'node:child_process';

const ALLOWED = new Set(['astro', 'svgo', 'css-select', 'css-what', 'domutils']);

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
	const sev = vulns[name].severity;
	return sev === 'high' || sev === 'critical';
});

if (names.length === 0) {
	console.log('npm audit: no high/critical vulnerabilities.');
	process.exit(0);
}

const unexpected = names.filter((name) => !ALLOWED.has(name));
if (unexpected.length === 0) {
	console.warn(
		'npm audit: remaining high/critical issues are Astro 6 transitive advisories. Allowing CI to continue.',
	);
	for (const name of names) {
		console.warn(`  - ${name} (${vulns[name].severity})`);
	}
	process.exit(0);
}

console.error('npm audit: high/critical vulnerabilities outside allowlist:');
for (const name of unexpected) {
	console.error(`  - ${name} (${vulns[name].severity})`);
}
process.exit(1);
