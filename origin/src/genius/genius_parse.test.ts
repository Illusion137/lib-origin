import { describe, expect, test, vi } from 'vitest';
import { Genius } from '@origin/genius/genius';
import { TransportCookieJar } from '@origin/genius/node_transport';

// Offline: the parsing helpers, the injected transport and the transport's cookie jar (genius.test.ts hits the network).

const hit = (index: string, path: string, title = path) => ({ index, type: index, highlights: [], result: { path, title } });
const state = { songPage: { lyricsData: { body: { children: ['It\'s "me"', { tag: 'br' }, 'line two'] } } } };
const page = `<script>window.__PRELOADED_STATE__ = JSON.parse('${JSON.stringify(state).replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}');\nwindow.x = 1;</script>`;

describe('Genius parsing helpers', () => {
	test('search_url', () => {
		expect(Genius.search_url('Kendrick Lamar HUMBLE.')).toBe('https://genius.com/api/search/multi?per_page=5&q=Kendrick+Lamar+HUMBLE.');
		expect(Genius.search_url('a&b', 3)).toBe('https://genius.com/api/search/multi?per_page=3&q=a%26b');
	});

	test('song_hits: a top hit that is a song, then the song section', () => {
		const search = { meta: { status: 200 }, response: { sections: [
			{ type: 'top_hit', hits: [hit('song', '/top'), hit('artist', '/artist')] },
			{ type: 'song', hits: [hit('song', '/a')] }
		] } };
		expect(Genius.song_hits(search as never).map(h => h.result.path)).toEqual(['/top', '/a']);
	});

	test('decode_js_string decodes escapes and refuses anything else', () => {
		expect(Genius.decode_js_string(String.raw`'it\'s \"x\" \\ \x41é\u{1F600}\n'`)).toBe('it\'s "x" \\ Aé😀\n');
		expect(Genius.decode_js_string(`'a' + process.exit() + 'b'`)).toBeNull();
		expect(Genius.decode_js_string(String.raw`'\x4'`)).toBeNull();
		expect(Genius.decode_js_string(`"double"`)).toBeNull();
	});

	test('extract_preloaded_state reads the page state without eval', () => {
		expect(Genius.extract_preloaded_state(page)).toEqual(state);
		expect('error' in (Genius.extract_preloaded_state('<title>Just a moment...</title>') as object)).toBe(true);
	});
});

describe('Genius with an injected transport', () => {
	test('search and page requests go through it, in Chrome header order, without a cookie', async () => {
		const search = { meta: { status: 200 }, response: { sections: [{ type: 'song', hits: [hit('song', '/Song-lyrics', 'Song')] }] } };
		const fetch = vi.fn<Genius.GeniusFetch>(async url => new Response(url.includes('/api/') ? JSON.stringify(search) : page, { status: 200 }));
		const hits = await Genius.search_songs('artist song', { fetch });
		expect('error' in hits).toBe(false);
		const state_or_error = await Genius.get_lyrics_preloaded_state((hits as { result: never }[])[0].result, { fetch });
		expect(state_or_error).toEqual(state);
		const [[search_url, search_headers], [page_url, page_headers]] = fetch.mock.calls;
		expect(search_url).toBe('https://genius.com/api/search/multi?per_page=5&q=artist+song');
		expect(page_url).toBe('https://genius.com/Song-lyrics');
		expect(search_headers.map(([k]) => k)).toEqual(['sec-ch-ua-platform', 'x-requested-with', 'user-agent', 'accept', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'referer', 'accept-encoding', 'accept-language', 'priority']);
		expect(page_headers.map(([k]) => k)).toEqual(['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'upgrade-insecure-requests', 'user-agent', 'accept', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-user', 'sec-fetch-dest', 'referer', 'accept-encoding', 'accept-language', 'priority']);
		// The referer for the page is the search that found it.
		expect(page_headers.find(([k]) => k === 'referer')?.[1]).toBe('https://genius.com/search?q=artist%20song');
	});

	test('a challenge comes back as an error naming the status and cf-mitigated', async () => {
		const fetch: Genius.GeniusFetch = async () => new Response('<title>Just a moment...</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
		const r = await Genius.search_songs('x', { fetch });
		expect('error' in r && r.error.message.split('\n')[0]).toMatch(/NOT ok \| 403.*cf-mitigated: challenge/);
	});
});

describe('TransportCookieJar', () => {
	const url = 'https://genius.com/Song-lyrics';

	test('adds, overwrites in place, and deletes on Max-Age=0 or a past Expires', () => {
		const jar = new TransportCookieJar();
		jar.merge(['__cf_bm=one; path=/; expires=Thu, 01 Jan 2099 00:00:00 GMT; domain=.genius.com; HttpOnly; Secure', '_genius_ab_test_cohort=57; path=/', '_cfuvid=u; path=/; domain=.genius.com'], url);
		expect(jar.header(url)).toBe('__cf_bm=one; _genius_ab_test_cohort=57; _cfuvid=u');
		jar.merge(['__cf_bm=two; path=/; domain=.genius.com'], url);
		expect(jar.header(url)).toBe('__cf_bm=two; _genius_ab_test_cohort=57; _cfuvid=u');
		jar.merge(['_cfuvid=; Max-Age=0; path=/; domain=.genius.com', '_genius_ab_test_cohort=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'], url);
		expect(jar.header(url)).toBe('__cf_bm=two');
	});

	test('respects Domain and Path', () => {
		const jar = new TransportCookieJar();
		jar.merge(['host=1; path=/', 'sub=2; domain=.genius.com; path=/', 'api=3; path=/api', 'evil=4; domain=.example.com'], 'https://genius.com/x');
		expect(jar.header('https://genius.com/api/search')).toBe('api=3; host=1; sub=2');
		expect(jar.header('https://genius.com/Song-lyrics')).toBe('host=1; sub=2');
		expect(jar.header('https://images.genius.com/a.png')).toBe('sub=2');
	});
});
