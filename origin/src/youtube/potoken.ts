import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import { WebPoMinter } from 'bgutils-js/webpo';
import type { Innertube, Types } from 'youtubei.js';
import { generror, generror_catch } from '@common/utils/error_util';
import type { PromiseResult } from '@common/types';
import { TimedCache, TimedCacheValue } from '@common/types';
import { milliseconds_of } from '@common/utils/util';
import { create_priority_scheduler } from '@common/utils/timed_util';
import { base64ToU8, buildURL, getHeaders, u8ToBase64 } from 'bgutils-js/utils';
import { parse_protobuf_fields } from '@common/utils/protobuf_util';
import type { WebPoCipher } from '@common/utils/webpo_cipher';
import { WebPoCodec } from '@origin/youtube/webpo_codec';
import type { BotGuardWebPo, BotGuardInnerData, BotGuardSolver } from '@native/botguard_solver/botguard_solver.base';
import { load_native_botguard } from '@native/botguard_solver/botguard_solver';
import { botguard_solver_config } from '@native/botguard_solver/botguard_solver.base';

const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';

type BotGuardManager = Innertube['botguard'];
export interface PoTokenResult {
	po_token: string;
	identifier: string;
}
interface TokenIntegrityData {
	integrityToken?: string;
	estimatedTtlSecs: number;
	mintRefreshThreshold?: number;
	websafeFallbackToken?: string;
}
interface BotGuardResponse {
	web_response: string;
	challenge: Types.BotGuardChallengeInfo;
}

export namespace PoToken {
	// * REQUIRES COOKIES in Innertube
	export async function potato_token_integrity_data(botguard_manager: BotGuardManager, botguard_response: BotGuardResponse): PromiseResult<TokenIntegrityData> {
		const integrity_token_response = await botguard_manager.fetchIntegrityToken(await load_native_botguard(), botguard_response.challenge);

		if (typeof integrity_token_response.integrity_token !== 'object') {
			return generror('Could not get integrity token', 'CRITICAL', { integrity_token_response });
		}

		const token_integrity_data = {
			integrityToken: integrity_token_response.integrity_token.integrity_token,
			estimatedTtlSecs: integrity_token_response.integrity_token.estimated_ttl_secs,
			mintRefreshThreshold: integrity_token_response.integrity_token.mint_refresh_threshold,
			websafeFallbackToken: integrity_token_response.integrity_token.websafe_fallback_token
		};
		return token_integrity_data;
	}
	export async function genit_token_integrity_data(web_response: string): PromiseResult<TokenIntegrityData> {
		const integrity_token_response = await fetch(buildURL('GenerateIT', true), {
			method: 'POST',
			headers: getHeaders(),
			body: JSON.stringify([REQUEST_KEY, web_response])
		});

		const integrity_token_json = await integrity_token_response.json() as [string, number, number, string];

		if (typeof integrity_token_json[0] !== 'string') {
			return generror('Could not get integrity token', 'CRITICAL', { integrityTokenJson: integrity_token_json });
		}

		const [integrity_token, estimated_ttl_secs, mint_refresh_threshold, websafe_fallback_token] = integrity_token_json;

		const token_integrity_data = {
			integrityToken: integrity_token,
			estimatedTtlSecs: estimated_ttl_secs,
			mintRefreshThreshold: mint_refresh_threshold,
			websafeFallbackToken: websafe_fallback_token
		};
		return token_integrity_data;
	}

	export interface MinterDiagnostics {
		created_at: number;
		integrity_token: string;
		estimated_ttl_secs: number;
		mint_refresh_threshold?: number;
		has_websafe_fallback: boolean;
		event_id?: string;
		global_name: string;
		interpreter_hash: string;
		interpreter_url?: string;
		program: string;
		botguard_response_length: number;
		ytcfg?: Record<string, unknown>;
		inner_data?: BotGuardInnerData;
		session_inner_cipher?: WebPoCipher;
	}
	export interface TokenDecodeInfo {
		counter?: number;
		identifier?: string;
		identifier_matches?: boolean;
		integrity_token_length: number;
		integrity_token_matches?: boolean;
	}
	export interface MintRecord {
		content_binding: string;
		po_token: string;
		minted_at: number;
		precheck_error?: string;
		decoded?: TokenDecodeInfo;
		minter?: MinterDiagnostics;
	}
	export type Event
		= | { type: 'minter_created'; minter: MinterDiagnostics }
			| { type: 'minter_failed'; error: string }
			| { type: 'minted'; record: MintRecord }
			| { type: 'mint_failed'; content_binding: string; error: string }
			| { type: 'rejected'; content_binding: string; attempt: number; record?: MintRecord };

	const listeners = new Set<(event: Event) => void>();
	export function observe(listener: (event: Event) => void): () => void {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	}
	function emit(event: Event) {
		for (const listener of listeners) listener(event);
	}

	const MAX_MINT_RECORDS = 50;
	const mint_records = new Map<string, MintRecord>();
	let current_minter: MinterDiagnostics | undefined;

	export function minter_diagnostics(): MinterDiagnostics | undefined {
		return current_minter;
	}
	export function last_mint(content_binding: string): MintRecord | undefined {
		return mint_records.get(content_binding);
	}
	export function report_rejection(content_binding: string, attempt: number) {
		potoken_cache.delete(content_binding);
		const record = mint_records.get(content_binding);
		if (record !== undefined && record.decoded?.identifier === undefined && current_minter?.session_inner_cipher !== undefined) {
			record.decoded = decode_token_info(base64ToU8(record.po_token), content_binding);
		}
		emit({ type: 'rejected', content_binding, attempt, record });
	}

	const PO_TOKEN_FIELD = 6;
	const REJECTED_BYTES_FIELDS = new Set([1, 2, 4, 5, 7, 8]);
	const OUTER_KEY_LENGTH = 8;

	export function inspect(po_token: string | Uint8Array, content_binding: string): string | undefined {
		if (typeof po_token === 'string' && !/^[A-Za-z0-9+/_-]+={0,2}$/.test(po_token)) return 'invalid base64';
		const bytes = typeof po_token === 'string' ? base64ToU8(po_token) : po_token;

		const fields = parse_protobuf_fields(bytes);
		if (typeof fields === 'string') return `protobuf: ${fields}`;

		const rejected = fields.find(f => f.wire === 2 && REJECTED_BYTES_FIELDS.has(f.field));
		if (rejected) return rejected.field === 4 ? 'cold start token' : `bytes field ${rejected.field} present`;

		const payload = fields.filter(f => f.wire === 2 && f.field === PO_TOKEN_FIELD).at(-1)?.data;
		if (payload === undefined) return 'no field 6';
		if (payload.length < OUTER_KEY_LENGTH + 2) return 'field 6 too short';

		const it_length = ((payload[8] ^ payload[0]) << 8) | (payload[9] ^ payload[1]);
		const expected_length = OUTER_KEY_LENGTH + 2 + it_length + 2 + new TextEncoder().encode(content_binding).length;
		if (payload.length !== expected_length) return `field 6 length ${payload.length} != expected ${expected_length} (integrity token ${it_length}B)`;
		return undefined;
	}

	function decode_token_info(bytes: Uint8Array, content_binding: string): TokenDecodeInfo | undefined {
		const session_it = current_minter?.integrity_token;
		const validation = WebPoCodec.validate_token(bytes, {
			cipher: current_minter?.session_inner_cipher,
			expectedBinding: content_binding,
			expectedIntegrityToken: session_it ? base64ToU8(session_it) : undefined
		});
		if (!validation.decoded) return undefined;
		return {
			counter: validation.decoded.counter,
			identifier: validation.identifier,
			identifier_matches: validation.identifierMatched,
			integrity_token_length: validation.decoded.integrityToken.length,
			integrity_token_matches: validation.integrityTokenMatched
		};
	}

	function record_mint(content_binding: string, po_token: string, bytes: Uint8Array): MintRecord {
		const record: MintRecord = { content_binding, po_token, minted_at: Date.now(), precheck_error: inspect(bytes, content_binding), decoded: decode_token_info(bytes, content_binding), minter: current_minter };
		mint_records.delete(content_binding);
		mint_records.set(content_binding, record);
		if (mint_records.size > MAX_MINT_RECORDS) mint_records.delete(mint_records.keys().next().value!);
		emit({ type: 'minted', record });
		return record;
	}

	const scheduler = create_priority_scheduler();

	const inner_cipher_cache = new Map<string, WebPoCipher>();
	function attach_inner_cipher(solver: BotGuardSolver, minter: MinterDiagnostics, bg_challenge: Types.BotGuardSolverChallenge) {
		if (!botguard_solver_config.deep_diagnostics) return;
		const cached = inner_cipher_cache.get(minter.interpreter_hash);
		if (cached !== undefined) {
			minter.session_inner_cipher = cached;
			return;
		}
		if (solver.extract_inner_key === undefined) return;
		scheduler.background(async () => {
			const cipher = inner_cipher_cache.get(minter.interpreter_hash)
				?? await solver.extract_inner_key!(bg_challenge).catch((error: unknown) => { generror_catch(error, 'Inner key extraction failed', 'INFO', { interpreter_hash: minter.interpreter_hash }); return undefined; });
			if (cipher === undefined) return;
			inner_cipher_cache.set(minter.interpreter_hash, cipher);
			minter.session_inner_cipher = cipher;
		});
	}

	const global_minter_cache: TimedCacheValue<WebPoMinter> = new TimedCacheValue<WebPoMinter>();
	async function create_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const cache_result = global_minter_cache.get();
		if (cache_result !== undefined) return cache_result;

		const result = await build_minter(botguard_manager);
		if ('error' in result) emit({ type: 'minter_failed', error: result.error.message });
		return result;
	}

	async function build_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const web_po_signal_output: WebPoSignalOutput = [];
		const solver = await load_native_botguard();

		const botguard_response = await botguard_manager.run<BotGuardWebPo>(solver, {
			content_binding: () => ({ webPoSignalOutput: web_po_signal_output }),
			atn_page_url: 'https://www.youtube.com',
			engagement_type: 'ENGAGEMENT_TYPE_UNKNOWN',
			ids: []
		}).catch((error: unknown) => generror_catch(error, 'BotGuard challenge failed', 'LOW'));
		if ('error' in botguard_response) return botguard_response;

		const token_integrity_data = await genit_token_integrity_data(botguard_response.web_response);
		if ('error' in token_integrity_data) return token_integrity_data;

		const web_po_minter = await WebPoMinter.create(token_integrity_data, web_po_signal_output)
			.catch((error: unknown) => generror_catch(error, 'Could not create WebPoMinter', 'LOW', { token_integrity_data }));
		if ('error' in web_po_minter) return web_po_minter;

		const bg_challenge = botguard_response.challenge.bg_challenge;
		const event_id = bg_challenge.ytcfg?.EVENT_ID;

		current_minter = {
			created_at: Date.now(),
			integrity_token: token_integrity_data.integrityToken ?? '',
			estimated_ttl_secs: token_integrity_data.estimatedTtlSecs,
			mint_refresh_threshold: token_integrity_data.mintRefreshThreshold,
			has_websafe_fallback: token_integrity_data.websafeFallbackToken !== undefined,
			event_id: typeof event_id === 'string' ? event_id : undefined,
			global_name: bg_challenge.global_name,
			interpreter_hash: bg_challenge.interpreter_hash,
			interpreter_url: bg_challenge.interpreter_url.private_do_not_access_or_else_trusted_resource_url_wrapped_value,
			program: bg_challenge.program,
			botguard_response_length: botguard_response.web_response.length,
			ytcfg: bg_challenge.ytcfg,
			inner_data: (web_po_signal_output as unknown as { innerData?: BotGuardInnerData }).innerData
		};
		attach_inner_cipher(solver, current_minter, bg_challenge);
		emit({ type: 'minter_created', minter: current_minter });

		global_minter_cache.set_with_lifespan(web_po_minter, milliseconds_of({ seconds: token_integrity_data.estimatedTtlSecs }));
		return web_po_minter;
	}

	let minter_build: PromiseResult<WebPoMinter> | undefined;
	export function fetch_minter(botguard_manager: BotGuardManager): PromiseResult<WebPoMinter> {
		const cached = global_minter_cache.get();
		if (cached !== undefined) return Promise.resolve(cached);
		minter_build ??= create_minter(botguard_manager).finally(() => { minter_build = undefined; });
		return minter_build;
	}

	const POTOKEN_CACHE_MS = 30_000;
	type MintResult = Awaited<PromiseResult<MintRecord & { bytes: Uint8Array }>>;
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

	async function mint_uncached(botguard_manager: BotGuardManager, content_binding: string): PromiseResult<MintRecord & { bytes: Uint8Array }> {
		const web_po_minter = await fetch_minter(botguard_manager);
		if ('error' in web_po_minter) {
			emit({ type: 'mint_failed', content_binding, error: web_po_minter.error.message });
			return web_po_minter;
		}
		const bytes = await web_po_minter.mint(content_binding)
			.catch((error: unknown) => generror_catch(error, 'PoToken mint failed', 'LOW', { content_binding }));
		if ('error' in bytes) {
			emit({ type: 'mint_failed', content_binding, error: bytes.error.message });
			return bytes;
		}
		return { ...record_mint(content_binding, u8ToBase64(bytes, true), bytes), bytes };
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
