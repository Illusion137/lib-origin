import { Session } from 'inspector';
import { JSDOM } from 'jsdom';
import { cfb_xtea_decrypt, type WebPoCipher } from '@common/utils/webpo_cipher';

const PROBE_BINDING = 'KEYEXTRACT_0';

function outer_parse(token: Uint8Array): { outerKey: Uint8Array; ciphertext: Uint8Array } | undefined {
	if (token[0] !== 0x32) return undefined;
	let offset = 1, length = 0, shift = 0, byte = 0;
	do { byte = token[offset++]; length += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80 && offset < token.length);
	const payload = token.subarray(offset, offset + length);
	if (payload.length < 10) return undefined;
	const outerKey = payload.subarray(0, 8);
	const it_length = ((payload[8] ^ outerKey[0]) << 8) | (payload[9] ^ outerKey[1]);
	const cipher_start = 8 + 2 + it_length;
	if (cipher_start > payload.length) return undefined;
	return { outerKey: outerKey.slice(), ciphertext: payload.subarray(cipher_start).slice() };
}

function scan_candidates(sources: string[]): WebPoCipher[] {
	const seen = new Set<string>();
	const out: WebPoCipher[] = [];
	const array_re = /\[(?:\s*-?\d+\s*,){5,}\s*-?\d+\s*\]/g;
	for (const source of sources) {
		for (const match of source.match(array_re) ?? []) {
			const nums = match.slice(1, -1).split(',').map(s => Number(s.trim()));
			if (nums.length < 6 || nums.some(n => !Number.isFinite(n))) continue;
			const delta = nums[4], stop = nums[5];
			if (delta <= 0x100000 || stop <= 0 || stop % delta !== 0) continue;
			const rounds = stop / delta;
			if (rounds < 8 || rounds > 64 || !Number.isInteger(rounds)) continue;
			const sig = nums.slice(0, 6).join(',');
			if (seen.has(sig)) continue;
			seen.add(sig);
			out.push({ key: nums.slice(0, 4), delta, rounds });
		}
	}
	return out;
}

export async function extract_inner_key_from_program(program: string, globalName: string, interpreter: string): Promise<WebPoCipher | undefined> {
	const session = new Session();
	try {
		session.connect();
		const post = <T = unknown>(method: string, params?: Record<string, unknown>) =>
			new Promise<T>((resolve, reject) => session.post(method, params as never, (err, result) => err ? reject(err) : resolve(result as T)));
		const script_ids: string[] = [];
		let collecting = false;
		session.on('Debugger.scriptParsed', (msg) => { if (collecting) { const p = msg.params as { scriptId: string; url: string }; if (p.url === '') script_ids.push(p.scriptId); } });
		await post('Debugger.enable');

		const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'https://www.youtube.com/', runScripts: 'dangerously' });
		const g = globalThis as Record<string, unknown>;
		const saved = { window: g.window, document: g.document, location: g.location, origin: g.origin, yt: g.yt };
		Object.assign(g, { window: dom.window, document: dom.window.document, location: dom.window.location, origin: dom.window.origin });
		try { Object.defineProperty(g, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* read-only */ }
		for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) g[k] = (dom.window[k] as (...a: unknown[]) => unknown).bind(dom.window);
		g.yt = { config_: { EVENT_ID: 'EXTRACT' } };

		collecting = true;
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		new Function(interpreter)();
		const vm = g[globalName] as { a: (program: string, cb: (...a: unknown[]) => void, ...rest: unknown[]) => void } | undefined;
		if (!vm) { Object.assign(g, saved); return undefined; }

		const snapshot = await new Promise<(cb: (r: unknown) => void, args: unknown[]) => void>((resolve, reject) => {
			vm.a(program, (a: unknown) => resolve(a as (cb: (r: unknown) => void, args: unknown[]) => void), true, undefined, () => { /* noop */ }, [[], []]);
			setTimeout(() => reject(new Error('timeout')), 10000);
		});
		const signalOutput: ((it: Uint8Array) => Promise<(id: Uint8Array) => Promise<Uint8Array>>)[] = [];
		await new Promise<void>(resolve => snapshot(() => resolve(), [undefined, undefined, signalOutput, undefined]));
		await new Promise(resolve => setTimeout(resolve, 300));
		const getMinter = signalOutput[0];
		if (typeof getMinter !== 'function') { Object.assign(g, saved); return undefined; }

		const mint = await getMinter(new Uint8Array(64).fill(0x41));
		const token = Uint8Array.from(await mint(new TextEncoder().encode(PROBE_BINDING)));
		Object.assign(g, saved);

		collecting = false;
		const sources: string[] = [];
		for (const scriptId of script_ids) {
			const res = await post<{ scriptSource: string }>('Debugger.getScriptSource', { scriptId }).catch(() => undefined);
			if (res?.scriptSource) sources.push(res.scriptSource);
		}

		const parsed = outer_parse(token);
		if (!parsed) return undefined;
		for (const candidate of scan_candidates(sources)) {
			const plain = cfb_xtea_decrypt(candidate, parsed.outerKey, parsed.ciphertext);
			if (new TextDecoder().decode(plain.subarray(2)) === PROBE_BINDING) return candidate;
		}
		return undefined;
	} catch {
		return undefined;
	} finally {
		try { session.disconnect(); } catch { /* already disconnected */ }
	}
}
