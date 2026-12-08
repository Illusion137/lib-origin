import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import type { Types } from 'youtubei.js';
import type { WebPoCipher } from '@common/utils/webpo_cipher';
import { base64_to_u8 } from '@common/utils/bytes_util';

export interface BotGuardWebPo {
	webPoSignalOutput: WebPoSignalOutput;
}

export const botguard_solver_config = {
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

export type BotGuardSolver = Types.BotGuardSolver<Types.BotGuardSessionTokenBinding | Types.BotGuardLogBinding | BotGuardWebPo> & {
	extract_inner_key?: (botguard_challenge: Types.BotGuardSolverChallenge) => Promise<WebPoCipher | undefined>;
};
