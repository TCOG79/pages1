#!/usr/bin/env node
/** Import articles by content ID using curl (when fetch() is blocked). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORY_MAP = {
	การเมือง: 'การเมือง',
	เศรษฐกิจ: 'เศรษฐกิจ',
	กีฬา: 'กีฬา',
	บันเทิง: 'บันเทิง',
	ภูมิภาค: 'การเมือง',
	สังคม: 'เศรษฐกิจ',
	ต่างประเทศ: 'การเมือง',
	อาชญากรรม: 'การเมือง',
	'วิทยาศาสตร์และเทคโนโลยี': 'ไอที/เทคโนโลยี',
	'วิทยาศาสตร์เทคโนโลยี': 'ไอที/เทคโนโลยี',
};

async function curlHtml(url) {
	const { stdout } = await execFileAsync('curl', [
		'-sL',
		'--max-time',
		'25',
		'-A',
		'Mozilla/5.0 (compatible; Pages1NewsBot/1.0)',
		url,
	]);
	return stdout;
}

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

function extract(html) {
	const title = decodeEntities(
		html.match(/property="og:title"\s+content="([^"]+)"/)?.[1] || '',
	);
	const description = decodeEntities(
		html.match(/property="og:description"\s+content="([^"]+)"/)?.[1] || '',
	);
	const image = html.match(/property="og:image"\s+content="([^"]+)"/)?.[1] || '';
	let category = 'การเมือง';
	for (const m of html.matchAll(/>(การเมือง|เศรษฐกิจ|กีฬา|บันเทิง|ภูมิภาค|สังคม|ต่างประเทศ|อาชญากรรม|วิทยาศาสตร์[^<]*)</g)) {
		const raw = m[1].replace(/\/เทคโนโลยี/, '').trim();
		category = CATEGORY_MAP[raw] || CATEGORY_MAP[m[1]] || category;
		break;
	}
	const paras = [];
	for (const m of html.matchAll(/<p(?:\s[^>]*)?>([^<]+)</g)) {
		const t = decodeEntities(m[1]);
		if (t.length >= 30 && !t.includes('อ่านข่าว')) paras.push(t);
	}
	return { title, description, image, category, paragraphs: [...new Set(paras)].slice(0, 3) };
}

function slugFor(title, date, id) {
	const day = date.slice(8, 10);
	const mo = date.slice(5, 7);
	const month = mo === '11' ? 'nov' : mo === '12' ? 'dec' : `m${mo}`;
	if (/สภาพอากาศ|ฝนตก|อากาศ/i.test(title)) return `heavy-rain-warning-${month}-${day}-c${id}`;
	if (/ทองคำ|ทอง/i.test(title)) return `gold-price-${month}-${day}-c${id}`;
	if (/Big Tech|ไซเบอร์|เทคโนโลยี|AI|ดิจิทัล/i.test(title))
		return `tech-${month}-${day}-c${id}`;
	return `news-${id}-${month}-${day}-c${id}`;
}

function yamlEscape(s) {
	return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const args = process.argv.slice(2);
const featuredIdx = args.indexOf('--featured');
const featuredId = featuredIdx >= 0 ? args[featuredIdx + 1] : null;
const filtered = args.filter((a, i) => {
	if (a === '--featured') return false;
	if (featuredIdx >= 0 && i === featuredIdx + 1) return false;
	return true;
});
const [date, ...ids] = filtered;

for (const id of ids) {
	const url = `https://www.thaipbs.or.th/news/content/${id}`;
	const html = await curlHtml(url);
	const { title, description, image, category, paragraphs } = extract(html);
	if (!title || !paragraphs.length) {
		console.warn(`skip ${id}`);
		continue;
	}
	const slug = slugFor(title, date, id);
	const [y, m, d] = date.split('-');
	const dir = join(ROOT, 'src/content/news', y, m, d);
	await mkdir(dir, { recursive: true });
	const featured = id === featuredId;
	const imageMeta = image
		? `image: "/images/news/${slug}.jpg"
imageCredit: "ภาพ: ไทยพีบีเอส"
imageSourceUrl: "${image}"
imageRights: source_thumbnail`
		: `image: "https://picsum.photos/seed/${slug}/800/500"
imageRights: placeholder`;
	const content = `---
title: "${yamlEscape(title)}"
excerpt: "${yamlEscape((description || paragraphs[0]).slice(0, 200))}"
category: "${category}"
featured: ${featured}
${imageMeta}
sourceName: "ไทยพีบีเอส"
sourceUrl: "${url}"
publishedAt: ${date}
author: "ไทยพีบีเอส"
rightsModel: excerpt_only
---

${paragraphs.join('\n\n')}
`;
	await writeFile(join(dir, `${slug}.md`), content);
	console.log(`+ ${slug}`);
	await new Promise((r) => setTimeout(r, 400));
}