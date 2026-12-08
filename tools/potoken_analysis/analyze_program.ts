import { Session } from 'node:inspector';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { base64_to_u8 } from '@common/utils/bytes_util';
import { WebPoCodec } from '@origin/youtube/webpo_codec';
import { extract_inner_key_from_program } from '@native/botguard_solver/extract_inner_key.node';
import { harden_environment } from '@native/botguard_solver/harden_environment.node';
import type { StashedProgram } from './stash_program';

const STORE_DIR = join(__dirname, 'programs');
const PROBE_BINDING = 'ANALYZE_0';

// ── run the pinned program in a throwaway jsdom VM, capturing the generated response + the decrypted
//    runtime scripts the interpreter compiles (these ARE the per-build code, names and all). ──────────
async function run_and_capture(stash: StashedProgram): Promise<{ response?: string; sources: string[] }> {
	const session = new Session();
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
	g.yt = { config_: { EVENT_ID: 'ANALYZE' } };
	harden_environment(globalThis as typeof globalThis);

	let response: string | undefined;
	try {
		collecting = true;
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		new Function(stash.interpreter)();
		const vm = g[stash.global_name] as { a: (program: string, cb: (...a: unknown[]) => void, ...rest: unknown[]) => void } | undefined;
		if (vm) {
			const snapshot = await new Promise<(cb: (r: unknown) => void, args: unknown[]) => void>((resolve, reject) => {
				vm.a(stash.program, (a: unknown) => resolve(a as (cb: (r: unknown) => void, args: unknown[]) => void), true, undefined, () => { /* telemetry */ }, [[], []]);
				setTimeout(() => reject(new Error('vm.a timeout')), 10000);
			});
			response = await new Promise<string | undefined>(resolve => {
				const timer = setTimeout(() => resolve(undefined), 10000);
				snapshot((r: unknown) => { clearTimeout(timer); resolve(typeof r === 'string' ? r : undefined); }, [undefined, undefined, [], undefined]);
			});
		}
	} catch { /* leave response undefined */ } finally {
		Object.assign(g, saved);
		collecting = false;
	}

	const sources: string[] = [];
	for (const scriptId of script_ids) {
		const res = await post<{ scriptSource: string }>('Debugger.getScriptSource', { scriptId }).catch(() => undefined);
		if (res?.scriptSource) sources.push(res.scriptSource);
	}
	try { session.disconnect(); } catch { /* already */ }
	return { response, sources };
}

// ── pattern scans that generalize across builds: the invariants are the cipher constants & shapes, not the
//    (rotating) function names. We locate them so the same anchors can be re-derived on any future build. ──
interface Hit { source: number; line: number; text: string }

function grep_sources(sources: string[], needle: string, max = 8): Hit[] {
	const hits: Hit[] = [];
	for (let s = 0; s < sources.length; s++) {
		const lines = sources[s].split('\n');
		for (let l = 0; l < lines.length && hits.length < max; l++) if (lines[l].includes(needle)) hits.push({ source: s, line: l + 1, text: lines[l].trim().slice(0, 160) });
	}
	return hits;
}

// Integer arrays of >=6 members — candidate cipher key/schedule arrays ([k0,k1,k2,k3,delta,stop,...]).
function find_number_arrays(sources: string[]): { source: number; nums: number[]; xtea_rounds?: number }[] {
	const out: { source: number; nums: number[]; xtea_rounds?: number }[] = [];
	const re = /\[(?:\s*-?\d+\s*,){5,}\s*-?\d+\s*\]/g;
	const seen = new Set<string>();
	for (let s = 0; s < sources.length; s++) {
		for (const m of sources[s].match(re) ?? []) {
			const nums = m.slice(1, -1).split(',').map(x => Number(x.trim()));
			if (nums.some(n => !Number.isFinite(n))) continue;
			const sig = nums.slice(0, 8).join(',');
			if (seen.has(sig)) continue;
			seen.add(sig);
			const delta = nums[4], stop = nums[5];
			const xtea_rounds = delta > 0x100000 && stop > 0 && stop % delta === 0 ? stop / delta : undefined;
			out.push({ source: s, nums: nums.slice(0, 8), xtea_rounds: xtea_rounds && xtea_rounds >= 8 && xtea_rounds <= 64 ? xtea_rounds : undefined });
		}
	}
	return out;
}

// Candidate buffer-append functions: `NAME=function(args){…push…&255…}` — the sites capture_signals.node.ts
// hooks to read plaintext. Reports the anchor so it can be re-derived for THIS build.
function find_append_functions(sources: string[]): string[] {
	const out = new Set<string>();
	const re = /([A-Za-z_$][\w$]*)\s*=\s*function\s*\(([^)]*)\)\s*\{/g;
	for (const source of sources) {
		let m: RegExpExecArray | null;
		while ((m = re.exec(source)) !== null) {
			const body = source.slice(m.index, m.index + 600);
			if (/\.push\(/.test(body) && /(&\s*255|&\s*0xff|%\s*256)/i.test(body)) out.add(`${m[1]}=function(${m[2]}){`);
		}
	}
	return [...out].slice(0, 20);
}

function strings(bytes: Uint8Array, min = 5): string[] {
	const out: string[] = []; let cur = '';
	for (const b of bytes) { if (b >= 0x20 && b <= 0x7e) cur += String.fromCharCode(b); else { if (cur.length >= min) out.push(cur); cur = ''; } }
	if (cur.length >= min) out.push(cur);
	return out;
}

async function main(): Promise<void> {
	const arg = process.argv[2];
	let file: string;
	if (arg) file = arg.endsWith('.json') ? (existsSync(arg) ? arg : join(STORE_DIR, arg)) : join(STORE_DIR, `${arg}.json`);
	else {
		const files = existsSync(STORE_DIR) ? readdirSync(STORE_DIR).filter(f => f.endsWith('.json')) : [];
		if (files.length === 0) { console.error('no stashed programs; run: npx ts-node -T tools/stash_program.ts'); process.exit(1); }
		file = join(STORE_DIR, files[0]);
	}
	if (!existsSync(file)) { console.error(`not found: ${file}`); process.exit(1); }
	const stash = JSON.parse(readFileSync(file, 'utf8')) as StashedProgram;
	console.log(`analyzing ${stash.interpreter_hash} (${stash.global_name})\n`);

	const { response, sources } = await run_and_capture(stash);
	const cipher = await extract_inner_key_from_program(stash.program, stash.global_name, stash.interpreter).catch(() => undefined);

	const out_dir = join(STORE_DIR, `${stash.interpreter_hash.replace(/[^a-zA-Z0-9_-]/g, '_')}.analysis`);
	const src_dir = join(out_dir, 'scripts');
	mkdirSync(src_dir, { recursive: true });
	sources.forEach((s, i) => writeFileSync(join(src_dir, `${String(i).padStart(3, '0')}.js`), s));

	let envelope: { total_bytes: number; marker_ok: boolean; body_bytes: number; printable_runs: number; printable_pct: number } | undefined;
	if (response) {
		const raw = base64_to_u8(response.startsWith('$') ? response.slice(1) : response);
		const decoded = WebPoCodec.decode_botguard_response(raw);
		const runs = strings(raw);
		const printable = runs.reduce((n, s) => n + s.length, 0);
		envelope = { total_bytes: raw.length, marker_ok: typeof decoded === 'string' ? false : decoded.markerOk, body_bytes: typeof decoded === 'string' ? 0 : decoded.body.length, printable_runs: runs.length, printable_pct: Math.round((printable / raw.length) * 100) };
		writeFileSync(join(out_dir, 'response.bin'), raw);
		writeFileSync(join(out_dir, 'response.strings.txt'), runs.join('\n'));
	}

	const k0_hits = grep_sources(sources, '1296');
	const delta_hits = cipher ? grep_sources(sources, String(cipher.delta)) : [];
	const arrays = find_number_arrays(sources);
	const append_fns = find_append_functions(sources);

	const report = {
		interpreter_hash: stash.interpreter_hash,
		global_name: stash.global_name,
		analyzed_at: new Date().toISOString(),
		sizes: { program_chars: stash.program.length, interpreter_chars: stash.interpreter.length, compiled_scripts: sources.length },
		response: envelope ?? '(no response generated)',
		inner_cipher: cipher ? { key: cipher.key, delta: cipher.delta, delta_hex: `0x${(cipher.delta >>> 0).toString(16)}`, rounds: cipher.rounds } : '(not recovered)',
		k0_constant_1296_hits: k0_hits,
		xtea_delta_hits: delta_hits,
		candidate_cipher_arrays: arrays.filter(a => a.xtea_rounds !== undefined || a.nums[4] > 0x100000),
		candidate_append_functions: append_fns
	};
	writeFileSync(join(out_dir, 'report.json'), JSON.stringify(report, null, 2));

	console.log(`compiled scripts : ${sources.length}  → ${src_dir}`);
	console.log(`response         : ${envelope ? `${envelope.total_bytes} bytes, marker_ok=${envelope.marker_ok}, body=${envelope.body_bytes}, printable=${envelope.printable_pct}%` : '(none)'}`);
	console.log(`inner cipher     : ${cipher ? `key=[${cipher.key.join(', ')}] delta=0x${(cipher.delta >>> 0).toString(16)} rounds=${cipher.rounds}` : '(not recovered)'}`);
	console.log(`K0 const '1296'  : ${k0_hits.length} hit(s)${k0_hits[0] ? ` e.g. script ${k0_hits[0].source}:${k0_hits[0].line}` : ''}`);
	console.log(`XTEA delta hits  : ${delta_hits.length}${delta_hits[0] ? ` e.g. script ${delta_hits[0].source}:${delta_hits[0].line}` : ''}`);
	console.log(`cipher arrays    : ${report.candidate_cipher_arrays.length} candidate(s)`);
	for (const a of report.candidate_cipher_arrays.slice(0, 6)) console.log(`    script ${a.source}: [${a.nums.join(', ')}]${a.xtea_rounds ? ` → XTEA ${a.xtea_rounds} rounds` : ''}`);
	console.log(`append fns       : ${append_fns.length} candidate(s)${append_fns.length ? `: ${append_fns.slice(0, 4).join('  ')}` : ''}`);
	console.log(`\nfull report      → ${join(out_dir, 'report.json')}`);
}

if (require.main === module) void main();
