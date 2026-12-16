import { WebPoMinter } from 'bgutils-js/webpo';
import type { Innertube } from 'youtubei.js';
import { generror, generror_catch } from '@common/utils/error_util';
import type { PromiseResult } from '@common/types';
import { TimedCache, TimedCacheValue } from '@common/types';
import { milliseconds_of } from '@common/utils/util';
import { create_priority_scheduler } from '@common/utils/timed_util';
import { buildURL, getHeaders, u8ToBase64 } from 'bgutils-js/utils';
import { load_native_botguard } from '@native/botguard_solver/botguard_solver';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import type { BotGuardWebPo } from '@native/botguard_solver/botguard_solver.base';

const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';

type BotGuardManager = Innertube['botguard'];
export interface PoTokenResult {
	po_token: string;
	identifier: string;
}

export namespace PoToken {
	interface IntegrityMinter {
		minter: WebPoMinter;
		ttl_secs: number;
	}

	export async function potato_token_integrity_minter(botguard_manager: BotGuardManager): PromiseResult<IntegrityMinter> {
		const challenge = await botguard_manager.getChallenge({
			atn_page_url: 'https://www.youtube.com',
			engagement_type: 'ENGAGEMENT_TYPE_UNBOUND',
			ids: []
		}).catch((error: unknown) => generror_catch(error, 'BotGuard challenge fetch failed', 'LOW'));
		if ('error' in challenge) return challenge;

		const integrity_token_response = await botguard_manager.fetchIntegrityToken(await load_native_botguard(), challenge)
			.catch((error: unknown) => generror_catch(error, 'Integrity token fetch failed', 'LOW'));
		if ('error' in integrity_token_response) return integrity_token_response;
		if (typeof integrity_token_response.integrity_token_response.integrity_token !== 'object') {
			return generror('Could not get integrity token', 'CRITICAL', { integrity_token_response });
		}

		const token_integrity_data = {
			integrityToken: integrity_token_response.integrity_token_response.integrity_token.integrity_token,
			estimatedTtlSecs: integrity_token_response.integrity_token_response.integrity_token.estimated_ttl_secs,
			mintRefreshThreshold: integrity_token_response.integrity_token_response.integrity_token.mint_refresh_threshold,
			websafeFallbackToken: integrity_token_response.integrity_token_response.integrity_token.websafe_fallback_token
		};
		const minter = await WebPoMinter.create(token_integrity_data, integrity_token_response.web_po_signal_output)
			.catch((error: unknown) => generror_catch(error, 'Could not create WebPoMinter', 'LOW', { token_integrity_data }));
		if ('error' in minter) return minter;
		return { minter, ttl_secs: token_integrity_data.estimatedTtlSecs ?? 0 };
	}
	export async function genit_token_integrity_data(web_response: string): PromiseResult<{ integrityToken: string; estimatedTtlSecs: number; mintRefreshThreshold: number; websafeFallbackToken: string }> {
		const integrity_token_response = await fetch(buildURL('GenerateIT', true), {
			method: 'POST',
			headers: getHeaders(),
			body: JSON.stringify([REQUEST_KEY, web_response])
		}).catch((error: unknown) => generror_catch(error, 'GenerateIT request failed', 'LOW'));
		if ('error' in integrity_token_response) return integrity_token_response;

		const integrity_token_json = await integrity_token_response.json() as [string, number, number, string];
		if (typeof integrity_token_json[0] !== 'string') {
			return generror('Could not get integrity token', 'CRITICAL', { integrityTokenJson: integrity_token_json });
		}

		const [integrity_token, estimated_ttl_secs, mint_refresh_threshold, websafe_fallback_token] = integrity_token_json;
		return {
			integrityToken: integrity_token,
			estimatedTtlSecs: estimated_ttl_secs,
			mintRefreshThreshold: mint_refresh_threshold,
			websafeFallbackToken: websafe_fallback_token
		};
	}
	export async function genit_token_integrity_minter(botguard_manager: BotGuardManager): PromiseResult<IntegrityMinter> {
		const web_po_signal_output: WebPoSignalOutput = [];

		const botguard_response = await botguard_manager.run<BotGuardWebPo>(await load_native_botguard(), {
			content_binding: () => ({ webPoSignalOutput: web_po_signal_output }),
			atn_page_url: 'https://www.youtube.com',
			engagement_type: 'ENGAGEMENT_TYPE_UNKNOWN',
			ids: []
		}).catch((error: unknown) => generror_catch(error, 'BotGuard challenge failed', 'LOW'));
		if ('error' in botguard_response) return botguard_response;

		const token_integrity_data = await genit_token_integrity_data(botguard_response.web_response);
		if ('error' in token_integrity_data) return token_integrity_data;

		const minter = await WebPoMinter.create(token_integrity_data, web_po_signal_output)
			.catch((error: unknown) => generror_catch(error, 'Could not create WebPoMinter', 'LOW', { token_integrity_data }));
		if ('error' in minter) return minter;
		return { minter, ttl_secs: token_integrity_data.estimatedTtlSecs ?? 0 };
	}

	export function report_rejection(content_binding: string, _attempt: number) {
		potoken_cache.delete(content_binding);
	}

	const scheduler = create_priority_scheduler();

	const minter_cache = new TimedCacheValue<WebPoMinter>();

	async function create_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const cache_result = minter_cache.get();
		if (cache_result !== undefined) return cache_result;

		return await build_minter(botguard_manager);
	}

	async function build_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const genit = true;

		const integrity_minter = genit ? await genit_token_integrity_minter(botguard_manager) : await potato_token_integrity_minter(botguard_manager);
		if ('error' in integrity_minter) return integrity_minter;

		minter_cache.set_with_lifespan(integrity_minter.minter, milliseconds_of({ seconds: integrity_minter.ttl_secs }));
		return integrity_minter.minter;
	}

	export function has_cached_minter(): boolean {
		return minter_cache.get() !== undefined;
	}

	let minter_build: PromiseResult<WebPoMinter> | undefined;
	export function fetch_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const cached = minter_cache.get();
		if (cached !== undefined) return Promise.resolve(cached);
		minter_build ??= create_minter(botguard_manager).finally(() => { minter_build = undefined; });
		return minter_build;
	}

	const POTOKEN_CACHE_MS = 30_000;
	interface MintRecord {
		content_binding: string;
		po_token: string;
		bytes: Uint8Array;
	}
	type MintResult = Awaited<PromiseResult<MintRecord>>;
	const potoken_cache = new TimedCache<string, Promise<MintResult>>(POTOKEN_CACHE_MS);

	function mint(botguard_manager: BotGuardManager, content_binding: string): Promise<MintResult> {
		const cached = potoken_cache.get(content_binding);
		if (cached !== undefined) return cached;
		const result = scheduler.foreground(async () => await mint_uncached(botguard_manager, content_binding));
		potoken_cache.add(content_binding, result);
		const evict = () => { if (potoken_cache.get(content_binding) === result) potoken_cache.delete(content_binding); };
		result.then((value) => { if ('error' in value) evict(); }, evict);
		return result;
	}

	async function mint_uncached(botguard_manager: BotGuardManager, content_binding: string): PromiseResult<MintRecord> {
		const web_po_minter = await fetch_minter(botguard_manager);
		if ('error' in web_po_minter) return web_po_minter;
		const bytes = await web_po_minter.mint(content_binding)
			.catch((error: unknown) => generror_catch(error, 'PoToken mint failed', 'LOW', { content_binding }));
		if ('error' in bytes) return bytes;
		return { content_binding, po_token: u8ToBase64(bytes, true), bytes };
	}

	export async function generate_potoken(botguard_manager: BotGuardManager, content_binding: string): PromiseResult<PoTokenResult> {
		const result = await mint(botguard_manager, content_binding ?? '');
		if ('error' in result) return result;
		return {
			po_token: result.po_token,
			identifier: result.content_binding
		};
	}
	export async function generate_potoken_bytes(botguard_manager: BotGuardManager, content_binding: string): PromiseResult<Uint8Array> {
		const result = await mint(botguard_manager, content_binding ?? '');
		if ('error' in result) return result;
		return result.bytes.slice();
	}

}
