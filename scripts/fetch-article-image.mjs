#!/usr/bin/env node
/**
 * Fetch og:image from a news article URL and save as local thumbnail.
 *
 * Usage:
 *   node scripts/fetch-article-image.mjs <slug> <sourceUrl> [imageRights]
 *
 * imageRights: source_thumbnail | press_release (default: source_thumbnail)
 */

import { lookup } from 'node:dns/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT_DIR = join(ROOT, 'public', 'images', 'news');
const MAX_WIDTH = 800;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

const PLACEHOLDER = (slug) => `https://picsum.photos/seed/${slug}/800/500`;

const BLOCKED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1']);

const BLOCKED_IPV4 = [
	['0.0.0.0', 8], // "this network", unspecified
	['10.0.0.0', 8],
	['100.64.0.0', 10], // shared address space (CGNAT)
	['127.0.0.0', 8],
	['169.254.0.0', 16], // link-local, cloud metadata
	['172.16.0.0', 12],
	['192.0.0.0', 24], // IETF protocol assignments
	['192.168.0.0', 16],
	['198.18.0.0', 15], // benchmarking
	['224.0.0.0', 4], // multicast
	['240.0.0.0', 4], // reserved, broadcast
];

const BLOCKED_IPV6 = [
	['::', 96], // unspecified, loopback, deprecated IPv4-compatible
	['64:ff9b:1::', 48], // local-use NAT64
	['100::', 64], // discard-only
	['2001::', 32], // Teredo
	['fc00::', 7], // unique local
	['fe80::', 10], // link-local
	['fec0::', 10], // deprecated site-local
	['ff00::', 8], // multicast
];

const blockList = new BlockList();
for (const [network, prefix] of BLOCKED_IPV4) blockList.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of BLOCKED_IPV6) blockList.addSubnet(network, prefix, 'ipv6');

function parseIpv6(address) {
	let text = address.split('%')[0].toLowerCase();
	const tail = [];
	const dotted = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
	if (dotted) {
		const octets = dotted[2].split('.').map(Number);
		if (octets.some((n) => n > 255)) return null;
		tail.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
		text = dotted[1].endsWith('::') ? dotted[1] : dotted[1].slice(0, -1);
	}

	const halves = text.split('::');
	if (halves.length > 2) return null;
	const toGroups = (part) => (part === '' ? [] : part.split(':').map((g) => parseInt(g, 16)));
	const head = toGroups(halves[0]);
	const rest = halves.length === 2 ? toGroups(halves[1]) : [];
	const fill = 8 - head.length - rest.length - tail.length;
	if (halves.length === 2 ? fill < 0 : fill !== 0) return null;
	const groups = [...head, ...Array(Math.max(fill, 0)).fill(0), ...rest, ...tail];
	if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) {
		return null;
	}
	return groups;
}

function groupsToIpv4(high, low) {
	return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/** IPv4 address carried inside an IPv6 address that routes to it. */
function embeddedIpv4(groups) {
	const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
	// ::ffff:a.b.c.d (IPv4-mapped)
	if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
		return groupsToIpv4(g6, g7);
	}
	// 64:ff9b::a.b.c.d (NAT64 well-known prefix)
	if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
		return groupsToIpv4(g6, g7);
	}
	// 2002:aabb:ccdd::/48 (6to4)
	if (g0 === 0x2002) {
		return groupsToIpv4(g1, g2);
	}
	return null;
}

function isBlockedIp(address) {
	const version = isIP(address);
	if (version === 4) return blockList.check(address, 'ipv4');
	if (version !== 6) return true;

	const groups = parseIpv6(address);
	if (!groups) return true;
	const ipv4 = embeddedIpv4(groups);
	if (ipv4 && blockList.check(ipv4, 'ipv4')) return true;
	const normalized = groups.map((g) => g.toString(16)).join(':');
	return blockList.check(normalized, 'ipv6');
}

function isPrivateIp(hostname) {
	if (isIP(hostname) === 0) return false;
	return isBlockedIp(hostname);
}

function parseSafeUrl(urlString) {
	let parsed;
	try {
		parsed = new URL(urlString);
	} catch {
		throw new Error(`Invalid URL: ${urlString}`);
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Unsupported protocol: ${parsed.protocol}`);
	}

	const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

	if (BLOCKED_HOSTNAMES.has(hostname)) {
		throw new Error(`Blocked hostname: ${hostname}`);
	}

	if (
		hostname.endsWith('.local') ||
		hostname.endsWith('.internal') ||
		hostname.endsWith('.localhost')
	) {
		throw new Error(`Blocked hostname: ${hostname}`);
	}

	if (isPrivateIp(hostname)) {
		throw new Error(`Blocked private IP: ${hostname}`);
	}

	return parsed;
}

/**
 * Validate a URL and resolve its host once. The returned address is the only
 * one the request may connect to, so a later DNS answer cannot change it.
 */
async function resolveSafeUrl(urlString) {
	const parsed = parseSafeUrl(urlString);
	const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
	const family = isIP(hostname);

	if (family !== 0) {
		return { url: parsed, hostname, address: hostname, family };
	}

	let records;
	try {
		records = await lookup(hostname, { all: true, verbatim: true });
	} catch (error) {
		if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOTFOUND') {
			throw new Error(`Host not found: ${hostname}`);
		}
		throw error;
	}

	if (records.length === 0) {
		throw new Error(`Host not found: ${hostname}`);
	}
	for (const record of records) {
		if (isBlockedIp(record.address)) {
			throw new Error(`Blocked private IP: ${record.address}`);
		}
	}

	const [{ address, family: resolvedFamily }] = records;
	return { url: parsed, hostname, address, family: resolvedFamily };
}

function pinnedLookup(address, family) {
	return (_hostname, options, callback) => {
		const cb = typeof options === 'function' ? options : callback;
		if (options && typeof options === 'object' && options.all) {
			cb(null, [{ address, family }]);
		} else {
			cb(null, address, family);
		}
	};
}

function decodeBody(res) {
	const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
	if (encoding === 'gzip' || encoding === 'x-gzip') return res.pipe(zlib.createGunzip());
	if (encoding === 'deflate') return res.pipe(zlib.createInflate());
	if (encoding === 'br') return res.pipe(zlib.createBrotliDecompress());
	return res;
}

async function readBody(res) {
	const chunks = [];
	let size = 0;
	for await (const chunk of decodeBody(res)) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) {
			res.destroy();
			throw new Error('Response too large');
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

function requestPinned(target, options) {
	const { url, hostname, address, family } = target;
	const client = url.protocol === 'https:' ? https : http;

	return new Promise((resolve, reject) => {
		const req = client.request(
			{
				protocol: url.protocol,
				hostname,
				port: url.port || undefined,
				path: `${url.pathname}${url.search}`,
				method: 'GET',
				headers: { 'Accept-Encoding': 'gzip, deflate, br', ...(options.headers ?? {}) },
				lookup: pinnedLookup(address, family),
				agent: false,
			},
			(res) => {
				let bodyPromise;
				const body = () => (bodyPromise ??= readBody(res));
				const status = res.statusCode ?? 0;
				resolve({
					status,
					statusText: res.statusMessage ?? '',
					ok: status >= 200 && status < 300,
					headers: {
						get(name) {
							const value = res.headers[name.toLowerCase()];
							if (value === undefined) return null;
							return Array.isArray(value) ? value.join(', ') : String(value);
						},
					},
					async text() {
						return (await body()).toString('utf8');
					},
					async arrayBuffer() {
						const buffer = await body();
						return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
					},
					discard() {
						res.resume();
					},
				});
			},
		);
		req.setTimeout(REQUEST_TIMEOUT_MS, () => {
			req.destroy(new Error(`Request timed out: ${url.href}`));
		});
		req.on('error', reject);
		req.end();
	});
}

async function safeFetch(urlString, options = {}) {
	let target = await resolveSafeUrl(urlString);
	let redirects = 0;

	while (true) {
		const response = await requestPinned(target, options);

		if (response.status >= 300 && response.status < 400) {
			response.discard();
			const location = response.headers.get('location');
			if (!location) {
				throw new Error('Redirect without location header');
			}
			if (++redirects > MAX_REDIRECTS) {
				throw new Error('Too many redirects');
			}
			target = await resolveSafeUrl(new URL(location, target.url.href).href);
			continue;
		}

		return response;
	}
}

function extractMetaImage(html, baseUrl) {
	const patterns = [
		/<meta[^>]+property=["']og:image(?::url)?["'][^>]+content=["']([^"']+)["']/i,
		/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::url)?["']/i,
		/<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
		/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i,
	];

	for (const pattern of patterns) {
		const match = html.match(pattern);
		if (match?.[1]) {
			try {
				return new URL(match[1].trim(), baseUrl).href;
			} catch {
				continue;
			}
		}
	}

	const onecms = html.match(/https:\/\/onecms\.thaipbs\.or\.th\/media\/[^"'\s<>]+\.jpg/i);
	if (onecms) return onecms[0];

	return null;
}

async function tryImportSharp() {
	try {
		const mod = await import('sharp');
		return mod.default;
	} catch {
		return null;
	}
}

async function downloadImage(imageUrl) {
	const response = await safeFetch(imageUrl, {
		headers: {
			'User-Agent': 'PAGES1News/1.0 (thumbnail fetch; +https://pages1.news)',
			Accept: 'image/*',
		},
	});

	if (!response.ok) {
		throw new Error(`Image fetch failed: ${response.status} ${response.statusText}`);
	}

	const contentType = response.headers.get('content-type') ?? '';
	if (!contentType.startsWith('image/')) {
		throw new Error(`Not an image: ${contentType}`);
	}

	return Buffer.from(await response.arrayBuffer());
}

async function saveThumbnail(buffer, outPath) {
	const sharp = await tryImportSharp();

	if (sharp) {
		const resized = await sharp(buffer)
			.resize({ width: MAX_WIDTH, withoutEnlargement: true })
			.jpeg({ quality: 82, mozjpeg: true })
			.toBuffer();
		await writeFile(outPath, resized);
		return;
	}

	await writeFile(outPath, buffer);
}

async function fetchArticleImage(slug, sourceUrl, imageRights = 'source_thumbnail') {
	await mkdir(OUT_DIR, { recursive: true });

	const pageResponse = await safeFetch(sourceUrl, {
		headers: {
			'User-Agent': 'PAGES1News/1.0 (og:image fetch; +https://pages1.news)',
			Accept: 'text/html',
		},
	});

	if (!pageResponse.ok) {
		throw new Error(`Page fetch failed: ${pageResponse.status} ${pageResponse.statusText}`);
	}

	const html = await pageResponse.text();
	const imageUrl = extractMetaImage(html, sourceUrl);

	if (!imageUrl) {
		return {
			ok: false,
			image: PLACEHOLDER(slug),
			imageRights: 'placeholder',
			imageSourceUrl: null,
			reason: 'no og:image found',
		};
	}

	const ext = imageRights === 'press_release' ? '.jpg' : '.jpg';
	const localPath = `/images/news/${slug}${ext}`;
	const outPath = join(OUT_DIR, `${slug}${ext}`);

	try {
		const buffer = await downloadImage(imageUrl);
		await saveThumbnail(buffer, outPath);

		return {
			ok: true,
			image: localPath,
			imageSourceUrl: imageUrl,
			imageRights,
			reason: null,
		};
	} catch (error) {
		return {
			ok: false,
			image: PLACEHOLDER(slug),
			imageRights: 'placeholder',
			imageSourceUrl: imageUrl,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
}

const [slug, sourceUrl, imageRights = 'source_thumbnail'] = process.argv.slice(2);

if (!slug || !sourceUrl) {
	console.error('Usage: node scripts/fetch-article-image.mjs <slug> <sourceUrl> [imageRights]');
	process.exit(1);
}

try {
	const result = await fetchArticleImage(slug, sourceUrl, imageRights);
	console.log(JSON.stringify(result, null, 2));
	process.exit(result.ok ? 0 : 2);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
