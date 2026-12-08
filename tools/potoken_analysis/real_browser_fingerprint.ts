import { chromium } from 'playwright';

// Visits real YouTube in a stealthy Chromium and reads the exact properties the BotGuard VM reads, so
// the jsdom/Node solver's fingerprint surface can be compared against a genuine browser. Research tool.

async function main(): Promise<void> {
	const browser = await chromium.launch({
		headless: true,
		args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-dev-shm-usage']
	});
	const context = await browser.newContext({
		locale: 'en-US',
		timezoneId: 'America/Phoenix',
		viewport: { width: 1512, height: 982 },
		userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
	});
	await context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
	const page = await context.newPage();
	await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
	await page.waitForTimeout(2500);

	const data = await page.evaluate(() => {
		const plugins: string[] = [];
		for (let i = 0; i < navigator.plugins.length; i++) plugins.push(navigator.plugins[i].name);
		const yt = (window as unknown as { yt?: { config_?: { EVENT_ID?: string } } }).yt;
		return {
			navigator: { userAgent: navigator.userAgent, platform: navigator.platform, hardwareConcurrency: navigator.hardwareConcurrency, language: navigator.language, languages: navigator.languages, plugins_length: navigator.plugins.length, plugins, vendor: navigator.vendor, deviceMemory: (navigator as unknown as { deviceMemory?: number }).deviceMemory, webdriver: navigator.webdriver },
			document: { readyState: document.readyState, hidden: document.hidden, URL: document.URL, visibilityState: document.visibilityState, hasFocus: document.hasFocus() },
			performance: { timeOrigin_type: typeof performance.timeOrigin, has_now: typeof performance.now, has_getEntriesByType: typeof performance.getEntriesByType },
			date: { getTimezoneOffset: new Date().getTimezoneOffset() },
			intl: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
			screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth },
			ytcfg_event_id: yt?.config_?.EVENT_ID
		};
	});
	console.log(JSON.stringify(data, null, 2));
	await browser.close();
}

if (require.main === module) void main().catch((e: unknown) => { console.error('ERR', e instanceof Error ? e.message : e); process.exit(1); });
