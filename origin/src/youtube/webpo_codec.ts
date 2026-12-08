import { base64_to_u8, equal_bytes } from '@common/utils/bytes_util';
import { parse_protobuf_fields } from '@common/utils/protobuf_util';
import { cfb_xtea_decrypt, type WebPoCipher } from '@common/utils/webpo_cipher';

export namespace WebPoCodec {
	export interface DecodedToken {
		field: number;
		outerKey: Uint8Array;
		integrityTokens: Uint8Array[];
		integrityToken: Uint8Array;
		ciphertext: Uint8Array;
		counter?: number;
		identifier?: Uint8Array;
	}

	export interface DecodedResponse {
		prefix: Uint8Array;
		marker: number;
		markerOk: boolean;
		body: Uint8Array;
	}

	export interface ValidateOptions {
		cipher?: WebPoCipher;
		expectedBinding?: string;
		expectedIntegrityToken?: Uint8Array;
	}
	export interface TokenValidation {
		ok: boolean;
		error?: string;
		decoded?: DecodedToken;
		identifier?: string;
		identifierMatched?: boolean;
		integrityTokenMatched?: boolean;
	}

	export function decode_token(po_token: string | Uint8Array, cipher?: WebPoCipher, integrityTokenCount = 1): DecodedToken | string {
		if (typeof po_token === 'string' && !/^[A-Za-z0-9+/_-]+={0,2}$/.test(po_token)) return 'invalid base64';
		const bytes = typeof po_token === 'string' ? base64_to_u8(po_token) : po_token;

		const fields = parse_protobuf_fields(bytes);
		if (typeof fields === 'string') return `protobuf: ${fields}`;

		const payloadField = fields.filter(f => f.wire === 2 && f.field === 6).at(-1);
		if (payloadField?.data === undefined) return 'no field 6';
		const payload = payloadField.data;
		if (payload.length < 8 + 2) return 'field 6 too short';

		const outerKey = payload.subarray(0, 8);
		const body = new Uint8Array(payload.length - 8);
		for (let i = 0; i < body.length; i++) body[i] = payload[8 + i] ^ outerKey[i % 8];

		const integrityTokens: Uint8Array[] = [];
		let offset = 0;
		for (let n = 0; n < integrityTokenCount; n++) {
			if (offset + 2 > body.length) return 'truncated integrity token';
			const length = (body[offset] << 8) | body[offset + 1];
			if (offset + 2 + length > body.length) return 'truncated integrity token';
			integrityTokens.push(body.subarray(offset + 2, offset + 2 + length));
			offset += 2 + length;
		}

		const ciphertext = payload.subarray(8 + offset);
		const decoded: DecodedToken = {
			field: 6,
			outerKey: outerKey.slice(),
			integrityTokens,
			integrityToken: integrityTokens[integrityTokens.length - 1].slice(),
			ciphertext: ciphertext.slice()
		};
		if (cipher !== undefined) {
			const plain = cfb_xtea_decrypt(cipher, outerKey, ciphertext);
			decoded.counter = ((plain[0] ?? 0) << 8) | (plain[1] ?? 0);
			decoded.identifier = plain.subarray(2);
		}
		return decoded;
	}

	export function validate_token(po_token: string | Uint8Array, options: ValidateOptions = {}): TokenValidation {
		const decoded = decode_token(po_token, options.cipher);
		if (typeof decoded === 'string') return { ok: false, error: decoded };

		let integrityTokenMatched: boolean | undefined;
		if (options.expectedIntegrityToken !== undefined) {
			integrityTokenMatched = equal_bytes(decoded.integrityToken, options.expectedIntegrityToken);
			if (!integrityTokenMatched) return { ok: false, error: `integrity token mismatch (token carries ${decoded.integrityToken.length}B, session has ${options.expectedIntegrityToken.length}B)`, decoded, integrityTokenMatched };
		}

		const identifier = decoded.identifier === undefined ? undefined : new TextDecoder().decode(decoded.identifier);
		let identifierMatched: boolean | undefined;
		if (options.cipher !== undefined && options.expectedBinding !== undefined) {
			identifierMatched = identifier === options.expectedBinding;
			if (!identifierMatched) return { ok: false, error: `identifier mismatch (expected ${JSON.stringify(options.expectedBinding)}, decoded ${JSON.stringify(identifier)})`, decoded, identifier, identifierMatched, integrityTokenMatched };
		}

		return { ok: true, decoded, identifier, identifierMatched, integrityTokenMatched };
	}

	export interface Finding { level: 'ok' | 'warn' | 'error'; check: string; detail: string }
	export interface Diagnosis { ok: boolean; findings: Finding[]; integrityTokenLength?: number }

	const REJECTED_FIELDS: Record<number, string> = { 1: 'session-bound token', 2: 'subscription token', 4: 'cold-start token (local fallback, rejected once SPS reaches 3)', 5: 'log token', 7: 'unknown token type', 8: 'unknown token type' };

	export function diagnose(po_token: string | Uint8Array, options: { expectedBinding?: string; expectedIntegrityToken?: Uint8Array } = {}): Diagnosis {
		const findings: Finding[] = [];
		const fail = (check: string, detail: string): Diagnosis => ({ ok: false, findings: [...findings, { level: 'error', check, detail }] });

		if (typeof po_token === 'string' && !/^[A-Za-z0-9+/_-]+={0,2}$/.test(po_token)) return fail('base64', 'not valid base64 / base64url');
		const bytes = typeof po_token === 'string' ? base64_to_u8(po_token) : po_token;
		findings.push({ level: 'ok', check: 'base64', detail: `${bytes.length} bytes` });

		const fields = parse_protobuf_fields(bytes);
		if (typeof fields === 'string') return fail('protobuf', fields);
		const rejected = fields.find(f => f.wire === 2 && f.field in REJECTED_FIELDS);
		if (rejected) return fail('token-kind', `${REJECTED_FIELDS[rejected.field]} (protobuf field ${rejected.field}, not the field-6 minted token)`);

		const payload = fields.filter(f => f.wire === 2 && f.field === 6).at(-1)?.data;
		if (payload === undefined) return fail('field-6', 'no field-6 payload (not a minted WebPO token)');
		if (payload.length < 10) return fail('field-6', `payload ${payload.length}B is too short to hold a key + integrity token`);
		findings.push({ level: 'ok', check: 'token-kind', detail: 'field-6 minted WebPO token' });

		const outerKey = payload.subarray(0, 8);
		const it_length = ((payload[8] ^ outerKey[0]) << 8) | (payload[9] ^ outerKey[1]);
		if (10 + it_length > payload.length) return fail('integrity-token', `declared integrity-token length ${it_length}B overflows the ${payload.length}B payload (truncated or corrupt)`);
		findings.push({ level: it_length >= 32 && it_length <= 128 ? 'ok' : 'warn', check: 'integrity-token', detail: `${it_length} bytes${it_length >= 32 && it_length <= 128 ? '' : ' (unusual size)'}` });

		if (options.expectedIntegrityToken !== undefined) {
			const embedded = new Uint8Array(it_length);
			for (let i = 0; i < it_length; i++) embedded[i] = payload[10 + i] ^ outerKey[(2 + i) % 8];
			findings.push(equal_bytes(embedded, options.expectedIntegrityToken)
				? { level: 'ok', check: 'integrity-token-match', detail: 'matches the session integrity token' }
				: { level: 'error', check: 'integrity-token-match', detail: 'does NOT match the session integrity token (stale/foreign minter)' });
		}

		if (options.expectedBinding !== undefined) {
			const expected = 8 + 2 + it_length + 2 + new TextEncoder().encode(options.expectedBinding).length;
			findings.push(payload.length === expected
				? { level: 'ok', check: 'binding-length', detail: `payload length matches a binding of ${JSON.stringify(options.expectedBinding)}` }
				: { level: 'error', check: 'binding-length', detail: `payload ${payload.length}B != expected ${expected}B for ${JSON.stringify(options.expectedBinding)} — token was minted for a different/empty content binding, or is truncated` });
		}

		findings.push({ level: 'warn', check: 'limits', detail: 'counter, decrypted content binding, and environment signals are NOT checkable here — they need the per-session inner cipher (the program) and, for signals, the snapshot' });
		return { ok: !findings.some(f => f.level === 'error'), findings, integrityTokenLength: it_length };
	}

	export function decode_botguard_response(response: string | Uint8Array): DecodedResponse | string {
		const bytes = typeof response === 'string' ? base64_to_u8(response.startsWith('$') ? response.slice(1) : response) : response;
		if (bytes.length < 5) return 'response too short';
		return {
			prefix: bytes.subarray(0, 5).slice(),
			marker: bytes[2],
			markerOk: bytes[2] === 0x39,
			body: bytes.subarray(5).slice()
		};
	}
}
