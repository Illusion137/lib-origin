import type { Types } from 'youtubei.js';
import { base64ToU8 } from 'bgutils-js/utils';
import { generror_catch } from '@common/utils/error_util';
import { parse_protobuf_fields } from '@common/utils/protobuf_util';
import type { WebPoCipher } from '@common/utils/webpo_cipher';
import { WebPoCodec } from '@origin/youtube/webpo_codec';
import type { BotGuardInnerData, BotGuardSolver } from '@native/botguard_solver/botguard_solver.base';
import { botguard_solver_config } from '@native/botguard_solver/botguard_solver.base';

export namespace PoTokenInspect {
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
	export function emit(event: Event) {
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

	export function record_mint(content_binding: string, po_token: string, bytes: Uint8Array): MintRecord {
		const record: MintRecord = { content_binding, po_token, minted_at: Date.now(), precheck_error: inspect(bytes, content_binding), decoded: decode_token_info(bytes, content_binding), minter: current_minter };
		mint_records.delete(content_binding);
		mint_records.set(content_binding, record);
		if (mint_records.size > MAX_MINT_RECORDS) mint_records.delete(mint_records.keys().next().value!);
		emit({ type: 'minted', record });
		return record;
	}

	export function record_rejection(content_binding: string, attempt: number) {
		const record = mint_records.get(content_binding);
		if (record !== undefined && record.decoded?.identifier === undefined && current_minter?.session_inner_cipher !== undefined) {
			record.decoded = decode_token_info(base64ToU8(record.po_token), content_binding);
		}
		emit({ type: 'rejected', content_binding, attempt, record });
	}

	export function record_minter(minter: MinterDiagnostics, solver: BotGuardSolver, bg_challenge: Types.BotGuardSolverChallenge, run_background: (task: () => Promise<void>) => void) {
		current_minter = minter;
		attach_inner_cipher(minter, solver, bg_challenge, run_background);
		emit({ type: 'minter_created', minter });
	}

	const inner_cipher_cache = new Map<string, WebPoCipher>();
	function attach_inner_cipher(minter: MinterDiagnostics, solver: BotGuardSolver, bg_challenge: Types.BotGuardSolverChallenge, run_background: (task: () => Promise<void>) => void) {
		if (!botguard_solver_config.deep_diagnostics) return;
		const cached = inner_cipher_cache.get(minter.interpreter_hash);
		if (cached !== undefined) {
			minter.session_inner_cipher = cached;
			return;
		}
		if (solver.extract_inner_key === undefined) return;
		run_background(async () => {
			const cipher = inner_cipher_cache.get(minter.interpreter_hash)
				?? await solver.extract_inner_key!(bg_challenge).catch((error: unknown) => { generror_catch(error, 'Inner key extraction failed', 'INFO', { interpreter_hash: minter.interpreter_hash }); return undefined; });
			if (cipher === undefined) return;
			inner_cipher_cache.set(minter.interpreter_hash, cipher);
			minter.session_inner_cipher = cipher;
		});
	}
}
