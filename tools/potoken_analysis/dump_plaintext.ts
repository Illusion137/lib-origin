// ONE-TIME RESEARCH DUMP. Reads the plaintext of everything a single pinned BotGuard program stores into its
// response, BEFORE the K0 encryption pass. It rewrites the VM's central append primitive `Sw(reg,data,…)` as
// the VM decrypts its own program (via the trustedTypes.createScript choke point), so every byte appended to
// every buffer is recorded with no source left visibly patched (Function.prototype.toString is masked, so the
// self-integrity hash is unchanged). Build-specific: the anchors below are for the stash this reads. If the
// capture is empty, re-derive `SW_ANCHOR`/`IW_ANCHOR` from tools/programs/<hash>.analysis/scripts.

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { harden_environment } from '@native/botguard_solver/harden_environment.node';
import { base64_to_u8 } from '@common/utils/bytes_util';
import type { StashedProgram } from './stash_program';

const STORE_DIR = join(__dirname, 'programs');
// `Sw(reg,data,state,tag?)` — appends `data` to buffer `reg` (the mb/L7 equivalent for this build).
const SW_ANCHOR = 'Sw=function(I,l,x,d,Z,X,f,Q,Y){';
const SW_INSERT = 'try{globalThis.__CAP&&globalThis.__CAP(I,l,d)}catch(dw){}';
// `IW(I,…)` records caught errors: at entry `I` is still the raw Error object (.message/.stack readable),
// before WM() encodes and K0 encrypts it. This is where the plaintext error/stack-trace signals live.
const IW_ANCHOR = 'IW=function(I,l,x,d,Z,X,f,Q,Y,c,S,g,r){';
const IW_INSERT = 'try{globalThis.__CAPE&&globalThis.__CAPE(I)}catch(dw){}';

// The per-buffer K0 encrypt driver appends ONE byte per call: `Y.push(Y.mq[g&7]^c)`, where `c` is the
// plaintext byte and `Y` is the (per-buffer) output. Capturing `c` grouped by `Y` reconstructs the full
// plaintext of every encrypted buffer directly — no offline decrypt needed. `Z` is reg505 (the K0 key).
const F_ANCHOR = 'f=function(c,S,g,r,H,T,q,v,P){';
const F_INSERT = 'try{globalThis.__CAPP&&globalThis.__CAPP(c,Y,Z)}catch(dw){}';

const HOOKS: [string, string][] = [[SW_ANCHOR, SW_INSERT], [IW_ANCHOR, IW_INSERT], [F_ANCHOR, F_INSERT]];
const apply_hooks = (s: string): string => { for (const [a, i] of HOOKS) s = s.split(a).join(a + i); return s; };
const strip_hooks = (s: string): string => { for (const [, i] of HOOKS) s = s.split(i).join(''); return s; };

function mask_realm(realm: typeof globalThis): void {
	const fn = realm.Function;
	if (!fn || (fn.prototype.toString as { __masked?: boolean }).__masked) return;
	// eslint-disable-next-line @typescript-eslint/unbound-method
	const original = fn.prototype.toString;
	const masked = function toString(this: unknown): string {
		let source = original.call(this);
		if (source.includes('globalThis.__CAP')) source = strip_hooks(source);
		if (this === masked) return 'function toString() { [native code] }';
		return source;
	};
	(masked as { __masked?: boolean }).__masked = true;
	Object.defineProperty(fn.prototype, 'toString', { value: masked, writable: true, configurable: true });
}

interface Record_ { reg: number; tag: number | null; data: number[] }

function to_bytes(data: unknown): number[] { try { return Array.from(data as ArrayLike<number>).map(n => Number(n) & 255); } catch { return []; } }
function render(bytes: number[]): string { return bytes.map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''); }

// Known section tags observed for this build (see tools/programs/*.analysis and token.md §7).
const TAG_NAMES: Record<number, string> = { 144: 'errors / caught stack traces', 147: 'errors (register 311)', 244: 'flag', 226: 'breadcrumbs (wrap)', 227: 'breadcrumbs', 150: 'padding', 5: 'signals', 200: 'signals', 218: 'signals', 396: 'breadcrumb markers', 21: 'phase', 288: 'section headers' };

async function main(): Promise<void> {
	// --bare runs an un-hardened jsdom (no Chrome-shaped overrides), so the VM's probes hit the missing/broken
	// APIs and throw far more — surfacing the fuller set of caught-error/probe signals the response can store.
	const bare = process.argv.includes('--bare');
	const arg = process.argv.slice(2).find(a => !a.startsWith('--'));
	let file: string;
	if (arg) file = arg.endsWith('.json') ? (existsSync(arg) ? arg : join(STORE_DIR, arg)) : join(STORE_DIR, `${arg}.json`);
	else { const files = existsSync(STORE_DIR) ? readdirSync(STORE_DIR).filter(f => f.endsWith('.json')) : []; if (!files.length) { console.error('no stash; run tools/stash_program.ts'); process.exit(1); } file = join(STORE_DIR, files[0]); }
	const stash = JSON.parse(readFileSync(file, 'utf8')) as StashedProgram;
	console.log(`dumping plaintext for ${stash.interpreter_hash} (${stash.global_name})${bare ? ' [bare / un-hardened]' : ''}\n`);

	const records: Record_[] = [];
	const errors: { message: string; stack: string }[] = [];
	const g = globalThis as Record<string, unknown>;
	g.__CAP = (reg: unknown, data: unknown, tag: unknown) => records.push({ reg: Number(reg) & 0xffff, tag: typeof tag === 'number' ? tag & 0xff : null, data: to_bytes(data) });
	g.__CAPE = (err: unknown) => { if (err && typeof err === 'object') { const e = err as { message?: unknown; stack?: unknown }; if (e.message !== undefined || e.stack !== undefined) errors.push({ message: String(e.message ?? ''), stack: String(e.stack ?? '') }); } };
	const k0_keys = new Set<string>();
	const plain_by_buf = new Map<object, number[]>();
	const buf_order: object[] = [];
	g.__CAPP = (c: unknown, Y: unknown, Z: unknown) => {
		if (Y && typeof Y === 'object') { let arr = plain_by_buf.get(Y); if (!arr) { arr = []; plain_by_buf.set(Y, arr); buf_order.push(Y); } arr.push(Number(c) & 255); }
		try { const a = Array.from(Z as ArrayLike<number>).map(Number); if (a.length >= 3) k0_keys.add(JSON.stringify([0, 0, a[1] | 0, a[2] | 0])); } catch { /* not arraylike */ }
	};

	const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'https://www.youtube.com/', runScripts: 'dangerously' });
	const saved = { window: g.window, document: g.document, location: g.location, origin: g.origin, yt: g.yt, trustedTypes: g.trustedTypes };
	Object.assign(g, { window: dom.window, document: dom.window.document, location: dom.window.location, origin: dom.window.origin });
	try { Object.defineProperty(g, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* ro */ }
	for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) g[k] = (dom.window[k] as (...a: unknown[]) => unknown).bind(dom.window);
	g.yt = { config_: { EVENT_ID: 'PLAINTEXT_DUMP' } };
	if (!bare) harden_environment(globalThis as typeof globalThis);

	mask_realm(globalThis); mask_realm(dom.window as unknown as typeof globalThis);
	try { const cw = Object.getOwnPropertyDescriptor(dom.window.HTMLIFrameElement.prototype, 'contentWindow'); if (cw?.get) Object.defineProperty(dom.window.HTMLIFrameElement.prototype, 'contentWindow', { get(this: unknown) { const r = cw.get!.call(this); try { mask_realm(r as typeof globalThis); } catch { /* cross-realm */ } return r; }, configurable: true }); } catch { /* no iframe */ }
	g.trustedTypes = { createPolicy: () => ({ createScript: (s: string) => apply_hooks(String(s)), createHTML: (s: string) => String(s), createScriptURL: (s: string) => String(s) }) };

	let response: string | undefined;
	try {
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		new Function(stash.interpreter)();
		const vm = g[stash.global_name] as { a: (program: string, cb: (...a: unknown[]) => void, ...rest: unknown[]) => void } | undefined;
		if (vm) {
			// Match BotGuardClient.load exactly (trailing undefined,false,loggerFunctions) so the VM runs the
			// full snapshot instead of aborting early with a truncated response.
			const logger = [() => { /**/ }, () => { /**/ }, () => { /**/ }, () => { /**/ }, () => { /**/ }];
			const snapshot = await new Promise<(cb: (r: unknown) => void, args: unknown[]) => void>((resolve, reject) => { vm.a(stash.program, (a: unknown) => resolve(a as (cb: (r: unknown) => void, args: unknown[]) => void), true, undefined, () => { /* telemetry */ }, [[], []], undefined, false, logger); setTimeout(() => reject(new Error('vm.a timeout')), 10000); });
			response = await new Promise<string | undefined>(resolve => { const timer = setTimeout(() => resolve(undefined), 10000); snapshot((r: unknown) => { clearTimeout(timer); resolve(typeof r === 'string' ? r : undefined); }, [undefined, undefined, [], undefined]); });
		}
	} catch (e) { console.error('run error:', e instanceof Error ? e.message : e); } finally { Object.assign(g, saved); }

	// ── results ──────────────────────────────────────────────────────────────────────────────────────
	const by_reg = new Map<number, number[]>();
	for (const r of records) { const bytes = (r.tag === null ? [] : [r.tag]).concat(r.data); by_reg.set(r.reg, (by_reg.get(r.reg) ?? []).concat(bytes)); }

	const resp_bytes = response ? base64_to_u8(response.startsWith('$') ? response.slice(1) : response) : new Uint8Array();
	console.log(`response       : ${resp_bytes.length} bytes, marker_ok=${resp_bytes[2] === 0x39}`);
	console.log(`error signals  : ${errors.length} caught (plaintext — before encode/encrypt)`);
	console.log(`buffer appends : ${records.length} (Sw) into buffers ${[...by_reg.keys()].sort((a, b) => a - b).join(', ')} (already encoded/encrypted at this point)\n`);

	const out_lines: string[] = [`plaintext dump — ${stash.interpreter_hash} (${stash.global_name}) — ${new Date().toISOString()}`, `response ${resp_bytes.length} bytes, ${errors.length} error signals, ${records.length} buffer appends`, ''];

	const keys = [...k0_keys];
	console.log(`reg505 (K0 key): ${keys.length ? keys.join('  ') : '(not captured)'}`);
	console.log(`encrypted bufs : ${buf_order.length} reconstructed as plaintext (c captured at the K0 step)\n`);
	out_lines.push(`== reg505 / K0 key candidates ==`, ...keys.map(k => '  ' + k), '');

	console.log(`── K0-stripped buffers (${buf_order.length}) — encryption removed, but still WM-encoded (not yet text) ──`);
	out_lines.push('', '== K0-STRIPPED BUFFERS (c captured at the K0 step: encryption removed, still WM-encoded) ==', '');
	buf_order.forEach((Y, i) => {
		const bytes = plain_by_buf.get(Y)!;
		const runs = render(bytes).match(/[\x20-\x7e]{4,}/g) ?? [];
		console.log(`  [${i}] ${bytes.length} bytes, ${runs.length} readable run(s)`);
		for (const s of runs.slice(0, 16)) console.log(`       ${JSON.stringify(s.slice(0, 160))}`);
		out_lines.push(`[${i}] ${bytes.length} bytes`, render(bytes), 'readable runs:', ...runs.map(s => '  ' + s), 'hex:', bytes.map(b => b.toString(16).padStart(2, '0')).join(' '), '');
	});
	console.log('');

	console.log(`── error / probe signals (${errors.length}) — the plaintext stored into the response ──`);
	out_lines.push(`== ERROR / PROBE SIGNALS (plaintext, captured at IW before encoding) ==`, '');
	errors.forEach((e, i) => {
		const line = `  [${i}] ${e.message}${e.stack && e.stack !== e.message ? `  ::  ${e.stack.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`;
		console.log(line.slice(0, 200));
		out_lines.push(`[${i}] message: ${e.message}`, `     stack  : ${e.stack.replace(/\n/g, ' | ')}`, '');
	});
	console.log('');

	out_lines.push('', '== ENCODED BUFFERS (post-encrypt, lengths only informative) ==', '');
	for (const reg of [...by_reg.keys()].sort((a, b) => a - b)) {
		const bytes = by_reg.get(reg)!;
		const name = TAG_NAMES[reg] ? ` (${TAG_NAMES[reg]})` : '';
		out_lines.push(`── buffer ${reg}${name} — ${bytes.length} bytes ──`, 'hex:', bytes.map(b => b.toString(16).padStart(2, '0')).join(' '), '');
	}
	console.log(`buffers (encoded): ${[...by_reg.keys()].sort((a, b) => a - b).map(r => `${r}=${by_reg.get(r)!.length}B`).join(', ')}`);

	const out_file = join(STORE_DIR, `${stash.interpreter_hash.replace(/[^a-zA-Z0-9_-]/g, '_')}.analysis`, 'plaintext.txt');
	writeFileSync(out_file, out_lines.join('\n'));
	console.log(`full plaintext → ${out_file}`);
	process.exit(0);
}

if (require.main === module) void main();
