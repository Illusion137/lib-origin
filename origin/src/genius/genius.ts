import { random_between, random_of } from '@common/utils/util';
import type { Body, Children, LyricsPreloadedState } from '@origin/genius/types/Lyrics';
import type { Hit, Result, Search } from '@origin/genius/types/Search';
import type { ResponseError } from '@common/types';
import { generror, generror_catch } from '@common/utils/error_util';
import rozfetch, { type RoZFetchRequestInit } from '@common/rozfetch';
import { try_json_parse } from '@common/utils/parse_util';
import { CookieJar } from '@common/utils/cookie_util';

export namespace Genius {
	/**
	 * A transport for genius.com in place of rozfetch: gets the request headers as an ordered list (Chrome's wire
	 * order, no `cookie`) and owns the cookies itself (sending them, merging every Set-Cookie). Resolves with the
	 * final response, decoded, after following redirects. `genius_node_transport` (./node_transport, Node only) is one.
	 */
	export type GeniusFetch = (url: string, headers: [string, string][]) => Promise<Response>;
	interface Opts { fetch_opts?: RoZFetchRequestInit; fetch?: GeniusFetch }

	const user_agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
	const first_impression = random_between(1723098160164, Date.now());
	const random_values = {
		search_engines: [
			{ name: 'google', referrer: 'https://www.google.com/', domain: 'www.google.com' },
			{ name: 'bing', referrer: 'https://www.bing.com/', domain: 'www.bing.com' },
			{ name: 'duckduckgo', referrer: 'https://duckduckgo.com/', domain: 'duckduckgo.com' }
		],
		genius_pages: [
			'https://genius.com/',
			'https://genius.com/hot-songs',
			'https://genius.com/Babytron-lost-in-the-sauce-lyrics'
		],
		tags: ['rap', 'rock', 'pop', 'rb', 'country'],
		assembly_uids: [
			'd81ac3d8-a309-42b2-939e-a5232ff3e9a9',
			'3f6c1a52-7b0e-4d8a-9c14-5e2b8a7d6f01',
			'a2b9e4c7-1d35-4f60-8e72-c0d9b3a15f48'
		]
	};
	const search_engine = random_of(random_values.search_engines);
	interface Referer { url: string; site: 'cross-site' | 'same-origin' }
	function base_page_referer(): Referer {
		const options: Referer[] = [
			{ url: search_engine.referrer, site: 'cross-site' },
			{ url: random_of(random_values.genius_pages), site: 'same-origin' }
		];
		return random_of(options);
	}
	function search_referer(query: string): Referer {
		return { url: `https://genius.com/search?q=${encodeURIComponent(query)}`, site: 'same-origin' };
	}
	const lyrics_referers = new Map<string, Referer>();
	function remember_lyrics_referer(path: string, referer: Referer) {
		lyrics_referers.delete(path);
		lyrics_referers.set(path, referer);
		if (lyrics_referers.size > 256) lyrics_referers.delete(lyrics_referers.keys().next().value!);
	}
	function random_mp(): string {
		const mp = {
			'$search_engine': search_engine.name,
			'$initial_referrer': search_engine.referrer,
			'$initial_referring_domain': search_engine.domain,
			'AMP': false,
			'genius_platform': 'web',
			'Logged In': false,
			'Mobile Site': false,
			'Tag': random_of(random_values.tags),
			'user_agent': user_agent,
			'assembly_uid': random_of(random_values.assembly_uids)
		};
		return encodeURIComponent(JSON.stringify(mp));
	}

	function base_headers(referer: Referer) {
		return {
			'accept-encoding': 'gzip, deflate, br, zstd',
			'accept-language': 'en-US,en;q=0.9',
			'cache-control': 'no-cache',
			'pragma': 'no-cache',
			'referer': referer.url,
			'sec-ch-ua': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
			'sec-ch-ua-arch': '"x86"',
			'sec-ch-ua-bitness': '"64"',
			'sec-ch-ua-full-version': '"158.0.8127.109"',
			'sec-ch-ua-full-version-list': '"Chromium";v="158.0.8127.109", "Not.A/Brand";v="24.0.0.0", "Google Chrome";v="158.0.8127.109"',
			'sec-ch-ua-mobile': '?0',
			'sec-ch-ua-model': '""',
			'sec-ch-ua-platform': '"Windows"',
			'sec-ch-ua-platform-version': '"19.0.0"',
			'sec-fetch-site': referer.site,
			'user-agent': user_agent
		};
	}

	function api_headers(referer: Referer) {
		return {
			...base_headers(referer),
			'accept': 'application/json, text/plain, */*',
			'priority': 'u=1, i',
			'sec-fetch-dest': 'empty',
			'sec-fetch-mode': 'cors',
			'x-requested-with': 'XMLHttpRequest'
		};
	}

	function page_headers(referer: Referer) {
		return {
			...base_headers(referer),
			'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
			'priority': 'u=0, i',
			'sec-fetch-dest': 'document',
			'sec-fetch-mode': 'navigate',
			'sec-fetch-user': '?1',
			'upgrade-insecure-requests': '1'
		};
	}
	/**
	 * The same headers as `api_headers` / `page_headers`, in the order Chromium sends them over HTTP/2 (seen on the
	 * wire with tls.peet.ws), for a `GeniusFetch`. No cookie: the transport adds its own.
	 */
	const API_ORDER = ['sec-ch-ua-platform', 'x-requested-with', 'user-agent', 'accept', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'referer', 'accept-encoding', 'accept-language', 'priority'];
	const PAGE_ORDER = ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'upgrade-insecure-requests', 'user-agent', 'accept', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-user', 'sec-fetch-dest', 'referer', 'accept-encoding', 'accept-language', 'priority'];
	function ordered(headers: Record<string, string>, order: readonly string[]): [string, string][] {
		return order.filter(name => headers[name] !== undefined).map(name => [name, headers[name]]);
	}

	/** The search API URL; spaces as `+`, as genius.com's own search page sends them. */
	export function search_url(query: string, per_page = 5) {
		return `https://genius.com/api/search/multi?per_page=${per_page}&q=${encodeURIComponent(query).split('%20').join('+')}`;
	}

	/** The top hit when it is a song, then the song section. */
	export function song_hits(search_result: Search): Hit[] {
		const top_result_hits = search_result.response.sections.find(item => item.type === 'top_hit')?.hits.filter(hit => hit.index === 'song') ?? [];
		return top_result_hits.concat(search_result.response.sections.find(item => item.type === 'song')?.hits ?? []);
	}

	const SIMPLE_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
	/** A single-quoted JavaScript string literal's value, decoded without eval; null when it isn't one well-formed literal. */
	export function decode_js_string(literal: string): string | null {
		if (literal.length < 2 || !literal.startsWith('\'') || !literal.endsWith('\'')) return null;
		let out = '';
		for (let i = 1; i < literal.length - 1; i++) {
			const ch = literal[i];
			if (ch === '\'') return null;
			if (ch !== '\\') {
				out += ch;
				continue;
			}
			const next = literal[++i];
			if (next === undefined || i >= literal.length - 1) return null;
			if (next === 'x' || next === 'u') {
				const braced = next === 'u' && literal[i + 1] === '{';
				const end = braced ? literal.indexOf('}', i) : i + 1 + (next === 'x' ? 2 : 4);
				const hex = braced ? literal.slice(i + 2, end) : literal.slice(i + 1, end);
				if (!/^[0-9a-f]+$/i.test(hex) || (!braced && hex.length !== (next === 'x' ? 2 : 4))) return null;
				out += String.fromCodePoint(parseInt(hex, 16));
				i = braced ? end : end - 1;
			} else if (next !== '\n') out += SIMPLE_ESCAPES[next] ?? next;
		}
		return out;
	}

	const lyrics_fail_message = 'Failed to fetch lyrics for song';
	/** A lyrics page's `window.__PRELOADED_STATE__`. Never evaluates page content. */
	export function extract_preloaded_state(html: string): LyricsPreloadedState | ResponseError {
		const literal = /window\.__PRELOADED_STATE__ ?= ?JSON\.parse\(('.+?')\);/is.exec(html)?.[1];
		if (literal === undefined) return generror(lyrics_fail_message, 'CRITICAL', { reason: 'no __PRELOADED_STATE__' });
		const json = decode_js_string(literal);
		if (json === null) return generror(lyrics_fail_message, 'CRITICAL', { reason: 'malformed __PRELOADED_STATE__ literal' });
		const state = try_json_parse<LyricsPreloadedState>(json);
		if (typeof state !== 'object' || state === null) return generror(lyrics_fail_message, 'CRITICAL', { reason: '__PRELOADED_STATE__ is not an object' });
		return state;
	}

	/** A `GeniusFetch` request, with rozfetch's error shape (`... NOT ok | <status>: ...`) for a non-2xx answer. */
	async function transport_get(fetch: GeniusFetch, url: string, headers: [string, string][]): Promise<Response | ResponseError> {
		try {
			const response = await fetch(url, headers);
			if (response.ok) return response;
			const mitigated = response.headers.get('cf-mitigated');
			return generror(`genius transport failed | response NOT ok | ${response.status}: ${response.statusText}${mitigated ? ` (cf-mitigated: ${mitigated})` : ''}`, 'INFO', { url });
		} catch (e) {
			return generror_catch(e, 'genius transport failed', 'LOW', { url });
		}
	}

	const cookie_jar = CookieJar.fromString(`_genius_ab_test_cohort=57; _ab_tests_identifier=a6c83eb7-958b-409a-b099-6c60682babfc; _genius_ab_test_tonefuse_cohort=22; _genius_ab_test_tonefuse_interstitial_cohort=53; genius_outbrain_rollout_percentage=89; genius_first_impression=${first_impression}; mp_mixpanel__c=3; mp_77967c52dc38186cc1aadebdd19e2a82_mixpanel=${random_mp()}`);

	export async function setup_session() {
		const response = await rozfetch('https://genius.com', {
			headers: {
				...page_headers(base_page_referer()),
				cookie: cookie_jar.toString()
			},
			body: null,
			method: 'GET'
		});
		if ('error' in response) {
			// fallback session
			cookie_jar.merge(CookieJar.fromString('_csrf_token=%2FI%2Fiyte2gVlcsEED%2Fqd9VB8IukE3mGXBaZYaQjdVwL4%3D; _rapgenius_session=BAh7BzoPc2Vzc2lvbl9pZEkiJWQ1YmIwMDUyMzQ1ODkwODg3ZDc1MmNlYzc2M2JkYjc1BjoGRUY6EF9jc3JmX3Rva2VuSSIxL0kvaXl0ZTJnVmxjc0VFRC9xZDlWQjhJdWtFM21HWEJhWllhUWpkVndMND0GOwZG--fc4bc2e16237964102e5daa10c841ab0e40342d1'));
			return response;
		}
		cookie_jar.updateWithFetch(response);
		return null;
	}

	async function fetch_search(query: string, opts: Opts & { per_page?: number }): Promise<Search | ResponseError> {
		const url = search_url(query, opts.per_page);
		if (opts.fetch) {
			const response = await transport_get(opts.fetch, url, ordered(api_headers(search_referer(query)), API_ORDER));
			if ('error' in response) return response;
			return try_json_parse<Search>(await response.text());
		}
		const search_response = await rozfetch<Search>(url, {
			headers: {
				...api_headers(search_referer(query)),
				cookie: cookie_jar.toString()
			},
			body: null,
			method: 'GET',
			...opts.fetch_opts
		});
		if ('error' in search_response) return search_response;
		return search_response.json();
	}
	export async function search(query: string, opts: Opts & { per_page?: number }) {
		const search_result = await fetch_search(query, opts);
		if ('error' in search_result) return search_result;
		const referer = search_referer(query);
		for (const section of search_result.response.sections) {
			for (const hit of section.hits) remember_lyrics_referer(hit.result.path, referer);
		}
		return search_result;
	}
	export async function search_songs(query: string, opts: Opts) {
		const search_result = await search(query, opts);
		if ('error' in search_result) return search_result;
		return song_hits(search_result);
	}
	export const lyrics_no_continue_fail_message = 'Failed to fetch lyrics for song + no continues';
	export async function get_lyrics_preloaded_state(search_result: Result, opts: Opts) {
		try {
			if (opts.fetch) {
				const referer = lyrics_referers.get(search_result.path) ?? base_page_referer();
				const response = await transport_get(opts.fetch, `https://genius.com${search_result.path}`, ordered(page_headers(referer), PAGE_ORDER));
				if ('error' in response) return response;
				return extract_preloaded_state(await response.text());
			}
			const lyric_response = await rozfetch(`https://genius.com${search_result.path}`, {
				headers: {
					...page_headers(lyrics_referers.get(search_result.path) ?? base_page_referer()),
					cookie: cookie_jar.toString()
				},
				referrerPolicy: 'strict-origin-when-cross-origin',
				body: null,
				method: 'GET',
				...opts.fetch_opts
			});
			if ('error' in lyric_response) return lyric_response;
			cookie_jar.updateWithFetch(lyric_response);
			const html: string = await lyric_response.text();
			return extract_preloaded_state(html);
		} catch (e) {
			return generror_catch(e, lyrics_no_continue_fail_message, 'MEDIUM', {});
		}
	}
	export function parse_preloaded_state_lyrics(preloaded_state: LyricsPreloadedState) {
		try {
			return parse_lyrics_body(preloaded_state.songPage.lyricsData.body);
		} catch (e) {
			return generror_catch(e, 'Error in parsing Genius preloaded state', 'CRITICAL');
		}
	}
	export function parse_lyrics_body(body: Body | string | undefined | null) {
		try {
			const all_strings: string[][] = [];
			const parsed_body = typeof body === 'string' ? try_json_parse<Body>(body) : body;
			if (parsed_body !== undefined && parsed_body !== null && 'error' in parsed_body) return parsed_body;
			const initial_children: Children[] = parsed_body?.children as unknown as Children[];
			if (initial_children === undefined) return generror('Genius preloaded state is empty; likely no lyrics for this track', 'INFO');
			function recursive_parse(child: Children | string, collected: string[]): string[] {
				if (typeof child === 'string') return collected.concat([child]);
				if (typeof child === 'object' && 'children' in child) {
					return collected.concat(child.children.map(c => recursive_parse(c, [])).flat());
				}
				if (typeof child === 'object' && 'tag' in child && !('children' in child)) {
					if ((child as { tag: string }).tag === 'br') return collected.concat(['\n']);
					return collected.concat(['']);
				}
				return collected.concat(['']);
			}
			all_strings.push(...initial_children.map(c => recursive_parse(c, [])));
			return all_strings.flat().join('');
		} catch (e) {
			return generror_catch(e, 'Error in parsing Genius preloaded state', 'CRITICAL');
		}
	}
	export async function get_lyrics(search_result: Result, opts: Opts) {
		const preloaded_state = await get_lyrics_preloaded_state(search_result, opts);
		if ('error' in preloaded_state) return preloaded_state;
		return { lyrics: parse_preloaded_state_lyrics(preloaded_state), preloaded_state };
	}
}
