#!/usr/bin/env node
/**
 * Fetch thumbnails for news articles that reference /images/news/{slug}.jpg but file is missing.
 * Usage: node scripts/batch-fetch-images.mjs [start-date] [end-date]
 */
import { readdir, readFile, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IMG = join(ROOT, 'public', 'images', 'news');

function parseDates(start, end) {
	const dates = [];
	const cur = new Date(`${start}T12:00:00+07:00`);
	const last = new Date(`${end}T12:00:00+07:00`);
	while (cur <= last) {
		dates.push(
			new Intl.DateTimeFormat('en-CA', {
				timeZone: 'Asia/Bangkok',
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
			}).format(cur),
		);
		cur.setDate(cur.getDate() + 1);
	}
	return dates;
}

function runFetch(slug, sourceUrl) {
	return new Promise((resolve) => {
		const child = spawn(
			'node',
			['scripts/fetch-article-image.mjs', slug, sourceUrl],
			{ cwd: ROOT, stdio: 'inherit' },
		);
		child.on('close', (code) => resolve(code === 0));
	});
}

async function fileExists(p) {
	try {
		await access(p);
		return true;
	} catch {
		return false;
	}
}

const [start = '2026-11-09', end = '2026-12-04'] = process.argv.slice(2);
let ok = 0;
let skip = 0;
let fail = 0;

for (const date of parseDates(start, end)) {
	const [y, m, d] = date.split('-');
	const dir = join(ROOT, 'src/content/news', y, m, d);
	let files;
	try {
		files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
	} catch {
		continue;
	}
	for (const file of files) {
		const raw = await readFile(join(dir, file), 'utf8');
		const slug = file.replace(/\.md$/, '');
		const local = raw.match(/^image: "\/images\/news\/([^"]+)\.jpg"/m)?.[1];
		if (!local || local !== slug) continue;
		const imgPath = join(IMG, `${slug}.jpg`);
		if (await fileExists(imgPath)) {
			skip++;
			continue;
		}
		const sourceUrl = raw.match(/^sourceUrl: "(.*)"/m)?.[1];
		if (!sourceUrl) {
			fail++;
			continue;
		}
		process.stdout.write(`fetch ${slug}... `);
		const success = await runFetch(slug, sourceUrl);
		console.log(success ? 'ok' : 'fail');
		if (success) ok++;
		else fail++;
		await new Promise((r) => setTimeout(r, 150));
	}
}

console.log(`Done: fetched=${ok} skipped=${skip} fail=${fail}`);