import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import type { Types } from 'youtubei.js';
import type { WebPoCipher } from '@common/utils/webpo_cipher';
import { base64_to_u8 } from '@common/utils/bytes_util';
import type { PromiseResult } from '@common/types';
import { generror_catch, generror_fetch } from '@common/utils/error_util';

export interface BotGuardWebPo {
	webPoSignalOutput: WebPoSignalOutput;
	contentBinding?: Types.BotGuardSessionTokenBinding | Types.BotGuardLogBinding;
}

export const botguard_solver_config = {
	deep_diagnostics: false,
	capture_environment: false
};

export type EnvReads = Record<string, Record<string, unknown>>;

export interface BotGuardResponseFields {
	length: number;
	prefix: number[];
	marker: number;
	markerOk: boolean;
	bodyLength: number;
}

export interface BotGuardInnerData {
	response: BotGuardResponseFields;
	ytcfg_reads: string[];
	environment?: EnvReads;
}

export function botguard_response_fields(response: string): BotGuardResponseFields {
	const bytes = base64_to_u8(response.startsWith('$') ? response.slice(1) : response);
	return { length: bytes.length, prefix: Array.from(bytes.subarray(0, 5)), marker: bytes[2], markerOk: bytes[2] === 0x39, bodyLength: Math.max(0, bytes.length - 5) };
}

export function interpreter_url_of(botguard_challenge: Types.BotGuardSolverChallenge): string {
	const url = botguard_challenge.interpreter_url.private_do_not_access_or_else_safe_script_wrapped_value ?? botguard_challenge.interpreter_url.private_do_not_access_or_else_trusted_resource_url_wrapped_value ?? '';
	return url.startsWith('//') ? `https:${url}` : url;
}

const MAX_CACHED_INTERPRETERS = 4;
const interpreter_cache = new Map<string, PromiseResult<string>>();
export function cached_interpreter(url: string): PromiseResult<string> | undefined {
	return interpreter_cache.get(url);
}
export function fetch_interpreter(url: string): PromiseResult<string> {
	const cached = interpreter_cache.get(url);
	if (cached !== undefined) return cached;
	const request: PromiseResult<string> = fetch(url)
		.then(async response => response.ok ? await response.text() : generror_fetch(response, 'BotGuard interpreter fetch failed', 'LOW', undefined, { url }))
		.catch((error: unknown) => generror_catch(error, 'BotGuard interpreter fetch failed', 'LOW', { url }));
	void request.then((result) => { if (typeof result !== 'string' && interpreter_cache.get(url) === request) interpreter_cache.delete(url); });
	interpreter_cache.set(url, request);
	if (interpreter_cache.size > MAX_CACHED_INTERPRETERS) interpreter_cache.delete(interpreter_cache.keys().next().value!);
	return request;
}

export type BotGuardSolver = Types.BotGuardSolver<Types.BotGuardSessionTokenBinding | Types.BotGuardLogBinding | BotGuardWebPo> & {
	extract_inner_key?: (botguard_challenge: Types.BotGuardSolverChallenge) => Promise<WebPoCipher | undefined>;
	preload?: () => Promise<void>;
};
