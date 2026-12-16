import { getChallenge } from 'bgutils-js/botguard';
import { extract_inner_key_from_program } from '@native/botguard_solver/extract_inner_key.node';

const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';

interface Challenge { program: string; globalName: string; interpreter: string; interpreterHash?: string }

async function fetch_challenge(): Promise<Challenge | string> {
	const challenge = await getChallenge({ requestKey: REQUEST_KEY, fetchFunction: fetch, useYouTubeAPI: true }).catch((e: unknown) => String(e instanceof Error ? e.message : e));
	if (typeof challenge === 'string') return `challenge fetch failed: ${challenge}`;
	const program = challenge.program;
	const globalName = challenge.globalName;
	let interpreter = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
	if (!interpreter) {
		const raw = challenge.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
		if (!raw) return 'challenge contained neither inline interpreter JS nor an interpreter URL';
		const url = raw.startsWith('//') ? `https:${raw}` : raw;
		interpreter = await fetch(url).then(r => r.text()).catch(() => undefined);
		if (!interpreter) return `failed to fetch interpreter from ${url}`;
	}
	if (!program || !globalName) return 'challenge missing program or globalName';
	return { program, globalName, interpreter, interpreterHash: challenge.interpreterHash };
}

async function main(): Promise<void> {
	const challenge = await fetch_challenge();
	if (typeof challenge === 'string') { console.error(`error: ${challenge}`); process.exit(1); }

	const cipher = await extract_inner_key_from_program(challenge.program, challenge.globalName, challenge.interpreter);
	if (!cipher) { console.error('error: could not extract/validate an inner cipher from this challenge'); process.exit(1); }

	console.log(`interpreter hash : ${challenge.interpreterHash ?? '(unknown)'}`);
	console.log(`inner XTEA key   : [${cipher.key.join(', ')}]`);
	console.log(`  delta          : 0x${(cipher.delta >>> 0).toString(16)} (${cipher.delta})`);
	console.log(`  rounds         : ${cipher.rounds}`);
	console.log('  (validated by decrypting a probe mint)');
	console.log('');
	console.log('NOTE: this cipher is derived from THIS challenge\'s `program`, which rotates on every');
	console.log('fetch. It only decodes tokens minted from this exact program. Production minting fetches');
	console.log('its own program, so pass the matching per-session cipher to WebPoCodec.decode_token /');
	console.log('validate_token — PoToken already does this via solver.extract_inner_key.');
}

if (require.main === module) void main();
