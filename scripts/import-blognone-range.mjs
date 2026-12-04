#!/usr/bin/env node
/**
 * Import one Blognone IT article per day in a date range (skips days that already have IT).
 * Usage: node scripts/import-blognone-range.mjs 2026-11-09 2026-12-04
 */
import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function decodeEntities(s = '') {
	return s
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&nbsp;/g, ' ')
		.trim();
}

async function fetchHtml(url) {
	const res = await fetch(url, {
		headers: { 'User-Agent': 'Pages1NewsBot/1.0 (+https://pages1.news)' },
	});
	if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
	return new TextDecoder('utf-8').decode(await res.arrayBuffer()).replace(/\0/g, '');
}

function bangkokDate(pubDateStr) {
	const d = new Date(pubDateStr);
	return new Intl.DateTimeFormat('en-CA', {
		timeZone: 'Asia/Bangkok',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(d);
}

const MONTH_LABEL = {
	'01': 'jan',
	'02': 'feb',
	'03': 'mar',
	'04': 'apr',
	'05': 'may',
	'06': 'june',
	'07': 'july',
	'08': 'aug',
	'09': 'sep',
	'10': 'oct',
	'11': 'nov',
	'12': 'dec',
};

function toSlug(title, date, nodeId) {
	const mo = date.slice(5, 7);
	const day = date.slice(8, 10);
	const month = MONTH_LABEL[mo] || `m${mo}`;
	const keywords = [
		[/Kimi|Moonshot/i, 'kimi'],
		[/Grab|Foodpanda/i, 'grab'],
		[/OpenAI|ChatGPT|Codex/i, 'openai'],
		[/Google|Gemini|กูเกิล/i, 'google'],
		[/Apple|iPhone|iPad/i, 'apple'],
		[/Canva/i, 'canva'],
		[/Tesla/i, 'tesla'],
		[/Node\.?js|npm/i, 'nodejs'],
		[/Anthropic|Claude/i, 'claude'],
		[/Binance|crypto/i, 'crypto'],
	];
	let base = '';
	for (const [re, kw] of keywords) {
		if (re.test(title)) {
			base = kw;
			break;
		}
	}
	if (!base) base = `blognone-${nodeId}`;
	return `${base}-${month}-${day}-bn${nodeId}`.slice(0, 100);
}

async function dayHasIt(date) {
	const [y, m, d] = date.split('-');
	const dir = join(ROOT, 'src/content/news', y, m, d);
	try {
		const files = await readdir(dir);
		for (const f of files.filter((x) => x.endsWith('.md'))) {
			const raw = await readFile(join(dir, f), 'utf8');
			if (/category:\s*"ไอที\/เทคโนโลยี"/.test(raw)) return true;
		}
	} catch {
		return false;
	}
	return false;
}

async function parseFeed() {
	const xml = await fetchHtml('https://www.blognone.com/atom.xml');
	const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
	const out = [];
	for (const item of items) {
		const title = decodeEntities(
			item.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/)?.[1] || '',
		);
		const link = item.match(/<link>([^<]+)<\/link>/)?.[1]?.trim();
		const pubDate = item.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1];
		if (!title || !link || !pubDate) continue;
		const date = bangkokDate(pubDate);
		const nodeId = link.match(/\/node\/(\d+)/)?.[1];
		if (!nodeId) continue;
		out.push({ title, link, date, nodeId });
	}
	return out;
}

function extractBlognone(html) {
	const title = decodeEntities(html.match(/property="og:title"\s+content="([^"]+)"/)?.[1] || '');
	const description = decodeEntities(
		html.match(/property="og:description"\s+content="([^"]+)"/)?.[1] || '',
	);
	const image = html.match(/property="og:image"\s+content="([^"]+)"/)?.[1] || '';
	const paras = [];
	for (const m of html.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)) {
		const text = decodeEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
		if (text.length < 40) continue;
		if (/ติดตาม|สมัครสมาชิก|โฆษณา|Cookie|ที่มา/i.test(text)) continue;
		paras.push(text);
	}
	return { title, description, image, paragraphs: [...new Set(paras)].slice(0, 3) };
}

function yamlEscape(s) {
	return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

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

const [start, end] = process.argv.slice(2);
if (!start || !end) {
	console.error('Usage: node scripts/import-blognone-range.mjs YYYY-MM-DD YYYY-MM-DD');
	process.exit(1);
}
const DATE_SET = new Set(parseDates(start, end));

const feed = await parseFeed();
const byDate = new Map();
for (const item of feed) {
	if (!DATE_SET.has(item.date)) continue;
	if (!byDate.has(item.date)) byDate.set(item.date, []);
	byDate.get(item.date).push(item);
}

console.log(
	`Feed: ${[...byDate.values()].flat().length} items across ${byDate.size} days (${start}..${end})`,
);

for (const date of [...DATE_SET].sort()) {
	if (await dayHasIt(date)) {
		console.log(`${date}: already has IT, skip`);
		continue;
	}
	const items = byDate.get(date);
	if (!items?.length) {
		console.log(`! ${date}: no Blognone in feed`);
		continue;
	}
	const pick =
		items.find((i) => !/เปิดรับสมัคร|Award|ส่อง \d+ จุด/i.test(i.title)) || items[0];
	try {
		const html = await fetchHtml(pick.link);
		const meta = extractBlognone(html);
		const title = meta.title || pick.title;
		const paragraphs = meta.paragraphs.length
			? meta.paragraphs
			: [meta.description || pick.title, 'อ่านรายละเอียดเพิ่มเติมได้ที่ต้นทาง Blognone'];
		const excerpt = (meta.description || paragraphs[0]).slice(0, 220);
		const slug = toSlug(title, date, pick.nodeId);
		const [y, m, d] = date.split('-');
		const dir = join(ROOT, 'src/content/news', y, m, d);
		await mkdir(dir, { recursive: true });
		const imageMeta = meta.image
			? `image: "/images/news/${slug}.jpg"
imageCredit: "ภาพ: Blognone"
imageSourceUrl: "${meta.image}"
imageRights: source_thumbnail`
			: `image: "https://picsum.photos/seed/${slug}/800/500"
imageRights: placeholder`;
		const content = `---
title: "${yamlEscape(title)}"
excerpt: "${yamlEscape(excerpt)}"
category: "ไอที/เทคโนโลยี"
featured: false
${imageMeta}
sourceName: "Blognone"
sourceUrl: "${pick.link}"
publishedAt: ${date}
author: "Blognone"
rightsModel: excerpt_only
---

${paragraphs.join('\n\n')}
`;
		await writeFile(join(dir, `${slug}.md`), content, 'utf8');
		console.log(`+ ${date} ${slug}`);
	} catch (e) {
		console.warn(`! ${date} ${pick.link}: ${e.message}`);
	}
	await new Promise((r) => setTimeout(r, 200));
}

console.log('Done.');