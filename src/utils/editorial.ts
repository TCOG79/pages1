import type { CollectionEntry } from 'astro:content';
import { NEWS_CATEGORIES, type NewsCategory } from '../config/categories';
import { getCalendarDateKey, getNewsDateKey } from './format';

export type EditionResult = {
	articles: CollectionEntry<'news'>[];
	editionDate: Date;
	isToday: boolean;
};

function articlesForDateKey(
	allNews: CollectionEntry<'news'>[],
	dateKey: string,
): CollectionEntry<'news'>[] {
	return allNews.filter((article) => getNewsDateKey(article.data.publishedAt) === dateKey);
}

function latestNewsDateKey(allNews: CollectionEntry<'news'>[]): string | undefined {
	let latest: string | undefined;
	for (const article of allNews) {
		const key = getNewsDateKey(article.data.publishedAt);
		if (!latest || key > latest) latest = key;
	}
	return latest;
}

function dateFromKey(dateKey: string): Date {
	return new Date(`${dateKey}T12:00:00+07:00`);
}

/** ข่าวฉบับวัน — ใช้ข่าววันนี้ (Asia/Bangkok) ถ้ามี ไม่เช่นนั้นใช้ฉบับล่าสุดที่มีในระบบ */
export function getEditionArticles(
	allNews: CollectionEntry<'news'>[],
	referenceDate = new Date(),
): EditionResult {
	if (allNews.length === 0) {
		return { articles: [], editionDate: referenceDate, isToday: false };
	}

	const todayKey = getCalendarDateKey(referenceDate);
	const todayArticles = articlesForDateKey(allNews, todayKey);

	if (todayArticles.length > 0) {
		return {
			articles: todayArticles,
			editionDate: dateFromKey(todayKey),
			isToday: true,
		};
	}

	const latestDateKey = latestNewsDateKey(allNews);
	if (!latestDateKey) {
		return { articles: [], editionDate: referenceDate, isToday: false };
	}

	return {
		articles: articlesForDateKey(allNews, latestDateKey),
		editionDate: dateFromKey(latestDateKey),
		isToday: false,
	};
}

/** เลือกข่าวเด่น 1 เรื่องต่อหมวด — featured ก่อน แล้วเรียงตามลำดับในวันนั้น */
export function pickCategoryHighlights(
	articles: CollectionEntry<'news'>[],
	excludeIds: Set<string> = new Set(),
): CollectionEntry<'news'>[] {
	const picks: CollectionEntry<'news'>[] = [];

	for (const category of NEWS_CATEGORIES) {
		const inCategory = articles.filter(
			(article) => article.data.category === category && !excludeIds.has(article.id),
		);
		if (inCategory.length === 0) continue;

		const featured = inCategory.find((article) => article.data.featured);
		picks.push(featured ?? inCategory[0]);
	}

	return picks;
}

export function categoryLabel(category: NewsCategory): string {
	return category;
}
