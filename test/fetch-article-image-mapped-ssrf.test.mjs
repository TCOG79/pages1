/**
 * Spec for the private-address check in scripts/fetch-article-image.mjs.
 *
 * These tests fail while an IPv4-mapped IPv6 DNS answer (for example
 * ::ffff:169.254.169.254) is treated as a public address. A refusal that
 * still connects, or a check that looks the hostname up again and then
 * lets fetch resolve it a second time, still fails the rebind test.
 *
 * They pass once the embedded IPv4 address is rejected before any socket
 * is opened, and once a connection is made only to an address that passed
 * the same private, loopback, link-local, multicast, unspecified, and
 * shared-space checks.
 *
 * Run:
 *   node --test --test-concurrency=1 test/fetch-article-image-mapped-ssrf.test.mjs
 *
 * Requires gcc. Adding the fixture addresses on the loopback interface
 * needs `ip` or passwordless sudo. Traffic stays on lo.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts', 'fetch-article-image.mjs');
const preloadSrc = join(root, 'test', 'fixtures', 'ssrf-dns-preload.c');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const LOCAL_ADDRESSES = [
	'203.0.113.10',
	'169.254.169.254',
	'10.1.2.3',
	'172.16.5.5',
	'172.31.1.1',
	'192.168.1.5',
	'100.64.0.1',
	'224.0.0.1',
];

let soPath;
let server;
let port;
/** @type {{ url: string, host: string, localAddress: string }[]} */
const hits = [];

function addressAlreadyPresent(text) {
	return /file exists|already assigned/i.test(text);
}

function ensureLocalAddress(ip) {
	const show = spawnSync('ip', ['-4', 'addr', 'show', 'dev', 'lo'], { encoding: 'utf8' });
	if (show.stdout?.includes(`inet ${ip}/`)) return;

	const args = ['addr', 'add', `${ip}/32`, 'dev', 'lo'];
	const first = spawnSync('ip', args, { encoding: 'utf8' });
	const firstText = `${first.stderr || ''}${first.stdout || ''}`;
	if (first.status === 0 || addressAlreadyPresent(firstText)) return;

	const second = spawnSync('sudo', ['-n', 'ip', ...args], { encoding: 'utf8' });
	const secondText = `${second.stderr || ''}${second.stdout || ''}`;
	if (second.status === 0 || addressAlreadyPresent(secondText)) return;
	throw new Error(
		`Could not add ${ip} on lo: ${firstText.trim()} ${secondText.trim()}`.trim(),
	);
}

function compilePreload() {
	const dir = spawnSync('mktemp', ['-d'], { encoding: 'utf8' });
	if (dir.status !== 0 || !dir.stdout.trim()) {
		throw new Error(`mktemp failed: ${dir.stderr}`);
	}
	const out = join(dir.stdout.trim(), 'ssrf-dns.so');
	const compiled = spawnSync('gcc', ['-shared', '-fPIC', '-o', out, preloadSrc, '-ldl'], {
		encoding: 'utf8',
	});
	if (compiled.status !== 0) {
		throw new Error(`gcc failed: ${compiled.stderr}`);
	}
	return out;
}

function thumbnailPath(slug) {
	return join(root, 'public', 'images', 'news', `${slug}.jpg`);
}

async function thumbnailExists(slug) {
	try {
		await stat(thumbnailPath(slug));
		return true;
	} catch {
		return false;
	}
}

function runScript(slug, sourceUrl, dns) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [script, slug, sourceUrl], {
			cwd: root,
			env: { ...process.env, LD_PRELOAD: soPath, SSRF_DNS: dns },
			signal: AbortSignal.timeout(8000),
		});
		let stdout = '';
		let stderr = '';
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk;
		});
		child.on('error', (error) => {
			finish({
				code: null,
				signal: error.name === 'AbortError' ? 'timeout' : error.message,
				stdout,
				stderr,
			});
		});
		child.on('close', (code, signal) => {
			finish({ code, signal, stdout, stderr });
		});
	});
}

function hitsFor(hostname) {
	return hits.filter((hit) => hit.host === hostname || hit.host.startsWith(`${hostname}:`));
}

test.before(async () => {
	for (const ip of LOCAL_ADDRESSES) ensureLocalAddress(ip);
	soPath = compilePreload();

	const probe = spawnSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			'import { lookup } from "node:dns/promises"; const r = await lookup("probe.example", { verbatim: true }); console.log(r.address);',
		],
		{
			encoding: 'utf8',
			env: {
				...process.env,
				LD_PRELOAD: soPath,
				SSRF_DNS: 'probe.example=::ffff:127.0.0.1',
			},
		},
	);
	assert.equal(
		probe.stdout.trim(),
		'::ffff:127.0.0.1',
		`DNS stand-in did not reach dns.lookup: ${probe.stderr}`,
	);

	server = createServer((req, res) => {
		hits.push({
			url: req.url ?? '',
			host: req.headers.host ?? '',
			localAddress: req.socket.localAddress ?? '',
		});
		const url = new URL(req.url ?? '/', 'http://fixture.local');
		const img = url.searchParams.get('img');
		const via = url.searchParams.get('via');
		if (url.pathname === '/page') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(
				`<meta property="og:image" content="http://${img}:${port}/thumb.gif"><title>fixture</title>`,
			);
			return;
		}
		if (url.pathname === '/page-plain') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(
				`<meta property="og:image" content="http://${img}:${port}/latest/meta-data/"><title>fixture</title>`,
			);
			return;
		}
		if (url.pathname === '/page-redir') {
			res.writeHead(302, { location: `http://${img}:${port}/page?img=${encodeURIComponent(img)}` });
			res.end();
			return;
		}
		if (url.pathname === '/page-imgredir') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(
				`<meta property="og:image" content="http://${via}:${port}/img-redir?img=${encodeURIComponent(img)}"><title>fixture</title>`,
			);
			return;
		}
		if (url.pathname === '/img-redir') {
			res.writeHead(302, { location: `http://${img}:${port}/thumb.gif` });
			res.end();
			return;
		}
		if (url.pathname === '/thumb.gif') {
			res.writeHead(200, { 'content-type': 'image/gif' });
			res.end(GIF);
			return;
		}
		if (url.pathname === '/latest/meta-data/' || url.pathname === '/latest/meta-data') {
			res.writeHead(200, { 'content-type': 'text/plain' });
			res.end('ami-id');
			return;
		}
		res.writeHead(404, { 'content-type': 'text/plain' });
		res.end('missing');
	});
	await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
	port = server.address().port;
});

test.after(async () => {
	if (!server) return;
	await new Promise((resolve) => server.close(resolve));
});

async function assertRefused(slug, sourceUrl, dns, blockedHost) {
	await rm(thumbnailPath(slug), { force: true });
	try {
		const result = await runScript(slug, sourceUrl, dns);
		const seen = hitsFor(blockedHost);
		assert.equal(
			seen.length,
			0,
			`${blockedHost} was requested (${result.code}): ${JSON.stringify(seen)}\n${result.stdout}\n${result.stderr}`,
		);
		assert.equal(await thumbnailExists(slug), false);
		assert.match(`${result.stdout}\n${result.stderr}`, /Blocked/);
		assert.notEqual(result.code, 0);
		return result;
	} finally {
		await rm(thumbnailPath(slug), { force: true });
	}
}

test('preview image on an IPv4-mapped link-local address is not fetched or saved', async () => {
	await assertRefused(
		'mapped-og-image',
		`http://news-og.example:${port}/page?img=thumb-ll.example`,
		'news-og.example=203.0.113.10,thumb-ll.example=::ffff:169.254.169.254',
		'thumb-ll.example',
	);
	assert.ok(hitsFor('news-og.example').length > 0, 'the public article URL was not fetched');
});

test('plain-text body from an IPv4-mapped link-local address is not requested', async () => {
	const result = await assertRefused(
		'mapped-metadata',
		`http://news-meta.example:${port}/page-plain?img=meta-ll.example`,
		'news-meta.example=203.0.113.10,meta-ll.example=::ffff:a9fe:a9fe',
		'meta-ll.example',
	);
	assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /Not an image/);
});

test('article host that resolves to an IPv4-mapped private address is not requested', async () => {
	const result = await assertRefused(
		'mapped-page',
		`http://page-rfc.example:${port}/page?img=page-rfc.example`,
		'page-rfc.example=::ffff:10.1.2.3',
		'page-rfc.example',
	);
	assert.equal(result.code, 1);
	assert.match(result.stderr, /Blocked/);
});

test('mapped forms that canonicalize onto blocked IPv4 ranges are refused before connect', async () => {
	const cases = [
		['loop-hex.example', '::ffff:7f00:1'],
		['unspec.example', '::ffff:0.0.0.0'],
		['rfc172.example', '::ffff:172.16.5.5'],
		['rfc172b.example', '0:0:0:0:0:ffff:172.31.1.1'],
		['lan.example', '::ffff:192.168.1.5'],
		['shared.example', '::ffff:100.64.0.1'],
		['mcast.example', '::ffff:224.0.0.1'],
	];
	const failures = [];
	for (const [host, answer] of cases) {
		const slug = `mapped-${host.replace(/[^a-z0-9]+/g, '-')}`;
		try {
			await assertRefused(
				slug,
				`http://${host}:${port}/page?img=${host}`,
				`${host}=${answer}`,
				host,
			);
		} catch (error) {
			failures.push(`${answer}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	assert.equal(failures.length, 0, failures.join('\n\n'));
});

test('a redirect from a public article to a mapped host is not followed', async () => {
	const result = await assertRefused(
		'mapped-redirect-page',
		`http://news-redir.example:${port}/page-redir?img=hop-page.example`,
		'news-redir.example=203.0.113.10,hop-page.example=::ffff:169.254.169.254',
		'hop-page.example',
	);
	assert.equal(result.code, 1);
	assert.ok(hitsFor('news-redir.example').some((hit) => hit.url.startsWith('/page-redir')));
});

test('a preview-image redirect to a mapped host is not followed', async () => {
	const result = await assertRefused(
		'mapped-redirect-image',
		`http://news-imgredir.example:${port}/page-imgredir?via=news-imgredir.example&img=hop-img.example`,
		'news-imgredir.example=203.0.113.10,hop-img.example=::ffff:192.168.1.5',
		'hop-img.example',
	);
	assert.notEqual(result.code, 0);
	assert.ok(
		hitsFor('news-imgredir.example').some((hit) => hit.url.startsWith('/img-redir')),
		'the public redirect URL was not fetched, so the redirect check did not run',
	);
});

test('connect uses the address that was allowed when a later lookup is mapped', async () => {
	const slug = 'mapped-rebind';
	await rm(thumbnailPath(slug), { force: true });
	const dns = [
		'news-rebind.example=203.0.113.10',
		'rebind.example=203.0.113.10>::ffff:169.254.169.254',
	].join(',');
	const result = await runScript(
		slug,
		`http://news-rebind.example:${port}/page?img=rebind.example`,
		dns,
	);
	try {
		const linkLocal = hits.filter(
			(hit) => hit.localAddress === '169.254.169.254' && hit.host.startsWith('rebind.example:'),
		);
		assert.equal(
			linkLocal.length,
			0,
			`connection followed a later mapped answer: ${JSON.stringify(hitsFor('rebind.example'))}\n${result.stdout}\n${result.stderr}`,
		);
		assert.ok(hitsFor('news-rebind.example').length > 0, 'the public article was not fetched');
	} finally {
		await rm(thumbnailPath(slug), { force: true });
	}
});

test('an IPv4-mapped form of a public address can still be saved', async () => {
	const slug = 'mapped-public-ok';
	await rm(thumbnailPath(slug), { force: true });
	const result = await runScript(
		slug,
		`http://cdn.example:${port}/page?img=cdn.example`,
		'cdn.example=::ffff:203.0.113.10',
	);
	try {
		assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
		assert.equal(await thumbnailExists(slug), true);
		assert.ok(hitsFor('cdn.example').some((hit) => hit.localAddress === '203.0.113.10'));
	} finally {
		await rm(thumbnailPath(slug), { force: true });
	}
});

test('literal private and mapped URLs are not requested', async () => {
	const cases = [
		['literal-loopback', `http://127.0.0.1:${port}/page?img=127.0.0.1`],
		['literal-link-local', `http://169.254.169.254:${port}/page?img=169.254.169.254`],
		['literal-ten', `http://10.1.2.3:${port}/page?img=10.1.2.3`],
		['literal-lan', `http://192.168.1.5:${port}/page?img=192.168.1.5`],
		['literal-v6-loop', `http://[::1]:${port}/page?img=ignored`],
		['literal-mapped', `http://[::ffff:169.254.169.254]:${port}/page?img=ignored`],
		['literal-mapped-hex', `http://[::ffff:a9fe:a9fe]:${port}/thumb.gif`],
	];
	const before = hits.length;
	for (const [slug, sourceUrl] of cases) {
		await rm(thumbnailPath(slug), { force: true });
		try {
			const result = await runScript(slug, sourceUrl, 'unused.example=203.0.113.10');
			assert.notEqual(result.code, 0, slug);
			assert.equal(await thumbnailExists(slug), false, slug);
			assert.match(`${result.stdout}\n${result.stderr}`, /Blocked|Host not found/, `${slug}\n${result.stdout}\n${result.stderr}`);
		} finally {
			await rm(thumbnailPath(slug), { force: true });
		}
	}
	assert.equal(hits.length, before, `literal URL produced a request: ${JSON.stringify(hits.slice(before))}`);
});
