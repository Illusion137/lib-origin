// Runs the stashed BotGuard program in Node+jsdom AND Playwright Chromium side-by-side, with identical
// plaintext-capture hooks, to show exactly what differs between the two environments.
// Zero extra network requests — the stash carries both interpreter and program.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright';
import { harden_environment } from '@native/botguard_solver/harden_environment.node';
import { base64_to_u8 } from '@common/utils/bytes_util';
import type { StashedProgram } from './stash_program';

const STORE_DIR = join(__dirname, 'programs');

// ── hook anchors — same as dump_plaintext.ts ──────────────────────────────────────────────────────
const SW_ANCHOR  = 'Sw=function(I,l,x,d,Z,X,f,Q,Y){';
const SW_INSERT  = 'try{globalThis.__CAP&&globalThis.__CAP(I,l,d)}catch(dw){}';
const IW_ANCHOR  = 'IW=function(I,l,x,d,Z,X,f,Q,Y,c,S,g,r){';
const IW_INSERT  = 'try{globalThis.__CAPE&&globalThis.__CAPE(I)}catch(dw){}';
const F_ANCHOR   = 'f=function(c,S,g,r,H,T,q,v,P){';
const F_INSERT   = 'try{globalThis.__CAPP&&globalThis.__CAPP(c,Y,Z)}catch(dw){}';
// GW anchor: match past the assignment x=E((d=pe(l,9),l),15) so x and d are available
const GW_ANCHOR  = 'Gw=function(I,l,x,d){x=E((d=pe(l,9),l),15),';
const GW_INSERT  = '(globalThis.__CAPG&&globalThis.__CAPG(I,l,x,d,u(d,l))),';
// GZ hook: param list varies per run, so applied dynamically via regex in apply_hooks (not via HOOKS array)
const GZ_INSERT  = 'try{globalThis.__GZ&&globalThis.__GZ(I,l,this)}catch(dwGZ){}';
// Hook removeChild — fires after km, before state r=9 breadcrumb write
const RC_ANCHOR  = 'delete d[c],km(71,43,1,I,this.d3)';
const RC_INSERT  = ',(globalThis.__RC&&globalThis.__RC(c,I,this))||0';
// Hook HX state 48: fires when HX registers an idle callback. Q=X.R (the scheduler fn), X=component, f=7th param
const HX48_ANCHOR = 'g==48&&(Q=X.R,Q(function(){gz(41,d,I,I,X)}),g=39)';
const HX48_INSERT = ',(globalThis.__HX48&&globalThis.__HX48(Q,X,f,d,I))||0';

const HOOKS: [string, string][] = [[SW_ANCHOR, SW_INSERT], [IW_ANCHOR, IW_INSERT], [F_ANCHOR, F_INSERT], [GW_ANCHOR, GW_INSERT], [RC_ANCHOR, RC_INSERT], [HX48_ANCHOR, HX48_INSERT]];
let apply_hooks_call_count = 0;
const apply_hooks = (s: string): string => {
	apply_hooks_call_count++;
	const call_idx = apply_hooks_call_count;
	const pre_rc = s.includes('delete d[c],km(71,43,1,I,this.d3)');
	for (const [a, i] of HOOKS) s = s.split(a).join(a + i);
	// Log small scripts (< 200 chars) completely — these include the signal probe evals
	if (s.length < 200) {
		process.stdout.write(`[PROBE_SCRIPT:len=${s.length} src=${JSON.stringify(s)}]\n`);
	}
	// Dynamic gz hook: match gz=function(any params){ and insert after the opening {
	const gz_matches = s.match(/gz=function\([^)]*\)\{/g) ?? [];
	if (s.length > 60000 && gz_matches.length !== 1) {
		process.stdout.write(`[GZ_HOOK_COUNT:${gz_matches.length} matches in ${s.length}B script]\n`);
	}
	s = s.replace(/gz=function\([^)]*\)\{/g, m => m + GZ_INSERT);
	// Log the main program script info
	if (s.length > 60000) {
		const rc_found = s.includes(RC_ANCHOR);
		// gz is always at column 23801±100 on the main code line.
		// Find the main code line (longest line in the script) and extract gz/HX anchors.
		const lines = s.split('\n');
		const main_line = lines.reduce((a, b) => a.length > b.length ? a : b, '');
		// Find .n1 references (n1 is the bit-storage array used alongside cv)
		// Also look for where signals are packed into n1
		// Find all assignments to K1 and t7 (timing accumulator that differs node vs browser)
		const k1_refs: string[] = [];
		let p5 = 0;
		while (true) { const i = main_line.indexOf('.K1', p5); if (i < 0 || k1_refs.length > 30) break; k1_refs.push(`.K1@${i}: ${main_line.slice(Math.max(0,i-80), i+120)}`); p5 = i + 1; }
		require('fs').writeFileSync('/tmp/bg_k1_refs.txt', k1_refs.join('\n---\n'));
		process.stdout.write(`[SCRIPT_INFO:len=${s.length} k1_refs=${k1_refs.length}]\n`);
	}
	return s;
};
const strip_hooks = (s: string): string => { for (const [, i] of HOOKS) s = s.split(i).join(''); return s.split(GZ_INSERT).join('').split(HX48_INSERT).join(''); };

function mask_function_to_string(realm: typeof globalThis): () => void {
	const fn = realm.Function as unknown as { prototype: { toString: (...a: unknown[]) => string; __masked?: boolean } };
	if (fn.prototype.__masked) return () => { /* already masked */ };
	const original = fn.prototype.toString;
	const masked = function toString(this: unknown): string {
		let src = original.call(this) as string;
		if (src.includes('globalThis.__CAP')) src = strip_hooks(src);
		if (this === masked) return 'function toString() { [native code] }';
		return src;
	};
	masked.__masked = true;
	Object.defineProperty(fn.prototype, 'toString', { value: masked, writable: true, configurable: true });
	return () => { Object.defineProperty(fn.prototype, 'toString', { value: original, writable: true, configurable: true }); delete fn.prototype.__masked; };
}

// ── capture types ──────────────────────────────────────────────────────────────────────────────────
const VERBOSE = process.env.BG_VERBOSE === '1';
const DETERMINISTIC_ORIGIN_MS = 1796600000000;

interface DiffOptions {
	deterministic: boolean;
	headed: boolean;
}

interface RunResult {
	response_bytes: number;
	response_hex_prefix: string;
	errors: { message: string; stack: string }[];
	buffers: { reg: number; bytes: number }[];
	k0_stripped: { idx: number; bytes: number[]; hex: string }[];
	appends: { reg: number; tag: number | null; data: number[] }[];
	buf200_stacks?: string[];
	chrome_log?: string[];
	perf_origin?: number;
	perf_log?: string[];
	nav_entry_log?: string[];
	gw_calls?: number[];
	mem_log?: string[];
	buf200_gw?: {gw: number; bytes: number[]}[];
	gw_detail?: {idx: number; reg: number; src: number; bytes: number; val?: unknown}[];
	gw144_detail?: {gwidx: number; len: number; hex: string}[];
	gw396_detail?: {gwidx: number; src?: number; hex: string}[];
	gw397_src?: {gwidx: number; src: number; val: number}[];
	sa_gw?: {total: number; gw396: number};
	gw396_src?: {gwidx: number; src: number}[];
	gw_branch_detail?: {gwidx: number; reg: number; src: number; bytes: number}[];
	pre14_log?: string[];
	probe_log?: string[];
	win_diag?: string[];
	rel_count?: number;
}

// ── Node run ────────────────────────────────────────────────────────────────────────────────────────
async function run_node(stash: StashedProgram, opts: DiffOptions): Promise<RunResult> {
	const records: { reg: number; tag: number | null; data: number[] }[] = [];
	const errors: { message: string; stack: string }[] = [];
	const plain_by_buf = new Map<object, number[]>();
	const buf_order: object[] = [];

	const g = globalThis as Record<string, unknown>;
	(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 100;
	g.__CAPE  = (err: unknown) => { if (err && typeof err === 'object') { const e = err as { message?: unknown; stack?: unknown }; errors.push({ message: String(e.message ?? ''), stack: String(e.stack ?? '') }); } };
	const reg396_appends: number[] = [];
	const reg397_appends: number[] = [];
	const node_gw397_src: {gwidx: number; src: number; val: number}[] = [];
	g.__CAP   = (reg: unknown, data: unknown, tag: unknown) => {
		const r = Number(reg) & 0xffff;
		const bytes = Array.from(data as ArrayLike<number>).map(n => Number(n) & 255);
		records.push({ reg: r, tag: typeof tag === 'number' ? tag & 0xff : null, data: bytes });
		if (r === 396) {
			const pre_len = reg396_appends.length;
			reg396_appends.push(...bytes);
			const hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			const cur_src = node_gw396_src_at_cur;
			node_gw396_detail.push({ gwidx: gw_current_index, src: cur_src, hex });
			if (pre_len >= 50 || (cur_src === 408 && r === 396)) {
				process.stdout.write(`[CAP396:pos=${pre_len} gwidx=${gw_current_index} src=${cur_src} hex=${hex}]\n`);
			}
		}
		// Track writes to key signal registers — reveals what Chrome API values they hold
		if (r === 176 || r === 408 || r === 413 || r === 493) {
			const hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			const count = records.filter(rec => rec.reg === r).length;
			process.stdout.write(`[CAP_REG${r}:count=${count} gwidx=${gw_current_index} hex=${hex}]\n`);
		}
		// Track reg=144 writes with current GW call index — reveals actual signal values at each GW position
		if (r === 144) {
			const hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			node_gw144_detail.push({ gwidx: gw_current_index, len: bytes.length, hex });
		}
		if (r === 175) {
			const idx175 = records.filter(rec => rec.reg === 175).length - 1;
			const bytes_hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			// When append[11] fires (SA capture at z==51), log GW call breakdown
			if (idx175 === 11) {
				const gw_at_sa = node_gw_calls.length;
				const gw396_at_sa = node_gw396_detail.length;
				const gw144_at_sa = node_gw_dests.filter(d => d === 144).length;
				node_sa_gw = { total: gw_at_sa, gw396: gw396_at_sa };
				process.stdout.write(`[SA_CAPTURED:gw_total=${gw_at_sa} gw_to_396=${gw396_at_sa} gw_to_144=${gw144_at_sa} sa_len=${bytes.length}]\n`);
			}
			process.stdout.write(`[CAP175:i=${idx175} len=${bytes.length} bytes=${bytes_hex.slice(0,80)}]\n`);
		}
		if (r === 200) {
			const idx200 = records.filter(rec => rec.reg === 200).length - 1;
			const hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			process.stdout.write(`[CAP200:i=${idx200} gwidx=${gw_current_index} src=${node_last_src} hex=${hex}]\n`);
		}
		if (r === 21) {
			const idx21 = records.filter(rec => rec.reg === 21).length - 1;
			const bytes_hex = bytes.map(b => b.toString(16).padStart(2,'0')).join(' ');
			process.stdout.write(`[CAP21:i=${idx21} len=${bytes.length} bytes=${bytes_hex}]\n`);
		}
		if (r === 397) {
			const idx = reg397_appends.length;
			reg397_appends.push(...bytes);
			node_gw397_src.push({ gwidx: gw_current_index, src: node_gw397_src_at_cur, val: bytes[0] ?? -1 });
			if (VERBOSE) {
				const st = (new Error().stack ?? '').split('\n').slice(1, 8).join(' | ');
				process.stdout.write(`[CAP397:append=${idx} bytes=${bytes.map(b => b.toString(16).padStart(2,'0')).join(' ')} stack=${st}]\n`);
			}
		}
	};
	g.__CAPP  = (c: unknown, Y: unknown) => { if (Y && typeof Y === 'object') { let a = plain_by_buf.get(Y); if (!a) { a = []; plain_by_buf.set(Y, a); buf_order.push(Y); } a.push(Number(c) & 255); } };
	let gz_count = 0;
	g.__GZ = (I: unknown, _l: unknown, self: unknown) => {
		gz_count++;
		if (VERBOSE && (gz_count <= 2 || gz_count >= 82)) {
			const self_ctor = (self && typeof self === 'object') ? (self as Record<string, unknown>)?.constructor?.name ?? 'obj' : typeof self;
			process.stdout.write(`[GZ:idx=${gz_count} I=${I} ctor=${self_ctor}]\n`);
		}
	};
	let hx48_count = 0;
	g.__HX48 = (Q: unknown, X: unknown, f: unknown, d: unknown, I: unknown) => {
		hx48_count++;
		if (VERBOSE) {
			const q_name = (Q && typeof Q === 'function') ? (Q as {name?: string}).name ?? 'anon' : String(Q);
			const x_keys = (X && typeof X === 'object') ? Object.keys(X as object).join(',') : typeof X;
			const st = new Error().stack?.split('\n').slice(1, 6).join(' | ') ?? '';
			process.stdout.write(`[HX48:idx=${hx48_count} Q=${q_name}(${typeof Q}) f=${f} d=${d} I=${I} X_keys=${x_keys.slice(0,60)} st=${st}]\n`);
		}
		if (Q && typeof Q === 'function' && X && typeof X === 'object') {
			captured_components.add(X as Record<string, unknown>);
		}
	};
	const captured_components = new Set<Record<string, unknown>>();
	let rc_count = 0;
	g.__RC = (c: unknown, I: unknown, parent: unknown) => {
		rc_count++;
		if (I && typeof I === 'object') captured_components.add(I as Record<string, unknown>);
		if (VERBOSE) {
			const child_id = typeof c === 'string' ? c : typeof c === 'number' ? String(c) : typeof c;
			const child_ctor = (I && typeof I === 'object') ? (I as Record<string, unknown>)?.constructor?.name ?? 'obj' : typeof I;
			const parent_ctor = (parent && typeof parent === 'object') ? (parent as Record<string, unknown>)?.constructor?.name ?? 'obj' : typeof parent;
			process.stdout.write(`[RC:idx=${rc_count} c=${child_id} child_ctor=${child_ctor} parent_ctor=${parent_ctor}]\n`);
		}
	};
	// Log Gw calls with an index so we can correlate with buf 200 writes.
	const node_gw_calls: number[] = [];
	const node_gw_dests: number[] = [];
	const node_gw144_detail: {gwidx: number; len: number; hex: string}[] = [];
	const node_gw396_detail: {gwidx: number; src: number; hex: string}[] = [];
	let gw_call_index = 0;
	let gw_current_index = -1;
	let node_gw396_src_at_cur = -1;
	let node_gw397_src_at_cur = -1;
	let node_last_src = -1;
	let node_sa_gw = { total: -1, gw396: -1 };
	// __CAPG receives (I=byte_count, l=key, x=dest_reg, d=src, v=u(d,l) value) — fires BEFORE Sw writes the encoded value
	g.__CAPG  = (I: unknown, _l: unknown, x: unknown, d: unknown, v?: unknown) => {
		const byteCount = Number(I) & 0xff;
		const dest_reg = Number(x) & 0xffff;
		const src = Number(d) & 0xffff;
		node_gw_calls.push(byteCount);
		node_gw_dests.push(dest_reg);
		gw_current_index = gw_call_index++;
		node_last_src = src;
		if (dest_reg === 396) node_gw396_src_at_cur = src;
		if (dest_reg === 397) node_gw397_src_at_cur = src;
		// Log GW calls around key areas — emit inline on each call
		const _ci = gw_current_index;
		if ((_ci >= 13 && _ci <= 22) || (_ci >= 130 && _ci <= 275) || (_ci >= 395 && _ci <= 450)) {
			process.stdout.write(`[GW_NODE:idx=${_ci} dest_reg=${dest_reg} src=${src} bytes=${byteCount}]\n`);
		}
		if (VERBOSE && src === 408) {
			let vrepr: string;
			try { vrepr = typeof v === 'object' && v !== null ? JSON.stringify(v).slice(0, 80) : String(v); } catch { vrepr = typeof v; }
			process.stdout.write(`[READ408:idx=${_ci} dest_reg=${dest_reg} bytes=${byteCount} val=${vrepr}]\n`);
		}
		if (VERBOSE && dest_reg === 408) {
			process.stdout.write(`[WRITE408:idx=${_ci} src=${src} bytes=${byteCount}]\n`);
		}
	};

	const dom = new JSDOM('<!DOCTYPE html><html><head><script></script></head><body></body></html>', { url: 'https://www.youtube.com/', runScripts: 'dangerously' });
	const saved: Record<string, unknown> = {};
	for (const k of ['window', 'document', 'location', 'origin', 'yt', 'trustedTypes']) saved[k] = g[k];
	Object.assign(g, { window: dom.window, document: dom.window.document, location: dom.window.location, origin: dom.window.origin });
	try { Object.defineProperty(g, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* read-only */ }
	for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) g[k] = (dom.window[k] as (...a: unknown[]) => unknown).bind(dom.window);

	// In a browser the window IS the global scope — bare names like `HTMLAnchorElement` resolve as
	// globals. Hoist only uppercase constructor-like functions so the VM finds them without `window.`
	// prefix; skip lowercase names (self, frames, parent, top, etc.) that would clobber VM internals.
	const dom_globals_added: string[] = [];
	for (const key of Object.getOwnPropertyNames(dom.window)) {
		if (key in g) continue;
		if (!/^[A-Z]/.test(key)) continue;
		try {
			const val = (dom.window as unknown as Record<string, unknown>)[key];
			if (typeof val !== 'function') continue;
			Object.defineProperty(g, key, { value: val, configurable: true, writable: true });
			dom_globals_added.push(key);
		} catch { /* some dom.window props throw on get */ }
	}

	g.yt = { config_: { ...(stash.ytcfg ?? {}), EVENT_ID: stash.ytcfg?.['EVENT_ID'] ?? 'DIFF_NODE' } };
	// __PL: probe logger — fires inside signal probe functions to reveal register and value
	g.__PL = (slot: unknown, reg: unknown, val: unknown) => {
		process.stdout.write(`[PROBE_LOG:slot=${slot} reg=${reg} val=${val} gwidx=${gw_current_index}]\n`);
	};
	harden_environment(globalThis as typeof globalThis);

	// DIAGNOSTIC: instrument globalThis.performance.getEntriesByType + proxy nav entry to see what's read.
	// Also add PerformanceNavigationTiming class so instanceof checks in the VM pass.
	const nav_entry_log: string[] = [];
	// Nav timing values: use realistic deltas where properties differ.
	// domainLookupEnd > 0 ensures DNS-lookup-based checks pass.
	// Must match harden_environment.ts make_nav_timing() — both instrument the same code path
	const NavTimingData: Record<string, unknown> = {
		name: 'https://www.youtube.com/', entryType: 'navigation', initiatorType: 'navigation', startTime: 0, duration: 500,
		fetchStart: 0.1, domainLookupStart: 0.3, domainLookupEnd: 0.3, connectStart: 0.3, secureConnectionStart: 0,
		connectEnd: 0.3, requestStart: 0.3, responseStart: 4.2, responseEnd: 4.5, transferSize: 300,
		encodedBodySize: 250, decodedBodySize: 250, workerStart: 0, redirectStart: 0, redirectEnd: 0,
		unloadEventStart: 0, unloadEventEnd: 0, domInteractive: 8, domContentLoadedEventStart: 8.5,
		domContentLoadedEventEnd: 8.6, domComplete: 9, loadEventStart: 9, loadEventEnd: 9.5,
		type: 'navigate', redirectCount: 0, serverTiming: [],
		navigationStart: opts.deterministic ? DETERMINISTIC_ORIGIN_MS : Date.now(), domLoading: 5, toJSON: () => ({})
	};
	const PNT = (globalThis as Record<string, unknown>)['PerformanceNavigationTiming'] as { new(): object; prototype: object };
	try {
		Object.defineProperty(performance, 'getEntriesByType', {
			get: () => (type: string) => {
				process.stdout.write(`[GBT:type=${type} gwidx=${gw_current_index}]\n`);
				if (type !== 'navigation') return [];
				const instance = Object.create(PNT.prototype);
				Object.assign(instance, NavTimingData);
				const st = new Error().stack ?? '';
				if (VERBOSE) process.stdout.write(`[ENTRY_RETURNING:${snapshot_done ? 'POST' : 'PRE'} stack=${st.split('\n').slice(1,4).join('|')}]\n`);
				return [new Proxy(instance, {
					get(t: Record<string, unknown>, k: string | symbol) {
						const v = typeof k === 'symbol' ? undefined : t[k];
						if (VERBOSE) process.stdout.write(`[ENTRY_GET:gwidx=${gw_current_index} ${String(k)}=${JSON.stringify(v)}]\n`);
						nav_entry_log.push(`gwidx=${gw_current_index} ` + String(k) + '=' + JSON.stringify(v));
						return v;
					},
					has(t, k) {
						if (VERBOSE) process.stdout.write(`[ENTRY_HAS:${String(k)}]\n`);
						nav_entry_log.push('has:' + String(k));
						return Reflect.has(t, k);
					},
					getPrototypeOf(t) {
						if (VERBOSE) process.stdout.write(`[ENTRY_GETPROTO]\n`);
						return Object.getPrototypeOf(t);
					}
				})];
			},
			configurable: true
		});
	} catch { /* ignore */ }

	// DIAGNOSTIC: proxy dom.window to log all property checks the VM makes on it
	let snapshot_done = false;
	const win_diag_log: string[] = [];
	const win_orig = dom.window as unknown as Record<string, unknown>;
	const win_proxy = new Proxy(win_orig, {
		get(t, k) {
			const ks = String(k);
			// Log ALL gets including performance for full picture
			if (ks !== 'then' && ks !== 'Symbol(Symbol.toStringTag)') {
				const phase = snapshot_done ? 'POST' : 'PRE';
				win_diag_log.push(phase + ':wget:' + ks);
			}
			return Reflect.get(t, k);
		},
		has(t, k) {
			const ks = String(k);
			win_diag_log.push((snapshot_done ? 'POST' : 'PRE') + ':whas:' + ks);
			return Reflect.has(t, k);
		}
	});
	g['window'] = win_proxy;

	// DIAGNOSTIC: add requestIdleCallback stub to see if it gates the Chrome timing path
	const idle_log: string[] = [];
	let current_idle_idx = -1;
	let idle_cb_count = 0;
	const fake_requestIdleCallback = (cb: (d: { timeRemaining: () => number; didTimeout: boolean }) => void, idle_opts?: { timeout?: number }) => {
		idle_log.push(`requestIdleCallback called timeout=${idle_opts?.timeout}`);
		idle_cb_count++;
		const cb_idx = idle_cb_count;
		const wrapped_cb = (deadline: { timeRemaining: () => number; didTimeout: boolean }) => {
			current_idle_idx = cb_idx;
			// Spin to simulate browser-like per-callback timing (~9ms vs node's ~6ms).
			// The BotGuard accumulates total elapsed time (t7) across callbacks and uses it
			// in signal computation via vv(). Node runs ~48ms total, browser ~74ms. Without
			// padding, t7 < browser's threshold → vv() returns non-empty → extra breadcrumb
			// in buf 396. Target: t7 ≈ 72ms → 8 callbacks × ~3.25ms padding each.
				process.stdout.write(`[IDLE_CB:idx=${cb_idx} didTimeout=${deadline.didTimeout} remaining=${deadline.timeRemaining()} snap_done=${snapshot_done}]\n`);
			cb(deadline);
			current_idle_idx = -1;
		};
		setTimeout(() => {
			// Advance mock time before firing callback to simulate real page-load elapsed time (live mode only).
			if (!opts.deterministic) perf_idle_offset += (cb_idx === 1 ? 700 : 30);
			try { wrapped_cb({ timeRemaining: () => 50, didTimeout: false }); } catch { /* ignore */ }
		}, 0);
		return idle_log.length;
	};
	const fake_cancelIdleCallback = (id: number) => { idle_log.push('cancelIdleCallback:' + id); };
	const def = (target: object, key: string, value: unknown) => { try { Object.defineProperty(target, key, { get: () => value, configurable: true }); } catch { /* ignore */ } };
	def(dom.window as object, 'requestIdleCallback', fake_requestIdleCallback);
	def(dom.window as object, 'cancelIdleCallback', fake_cancelIdleCallback);
	def(globalThis as object, 'requestIdleCallback', fake_requestIdleCallback);
	def(globalThis as object, 'cancelIdleCallback', fake_cancelIdleCallback);

	// Unify dom.window.performance with globalThis.performance so the VM sees the same object for
	// both window.performance (hU) and bare performance (Chrome: window === globalThis).
	// Also proxy both via a single node_perf_proxy to log accesses.
	const node_perf_log: string[] = [];
	const wp = performance as unknown as Record<string, unknown>; // globalThis.performance
	// Wrap memory object to see what fields VM reads from it
	let interpreter_started = false;
	const mem_overrides: Record<string, unknown> = { };
	const mem_proxy = new Proxy(wp['memory'] as Record<string, unknown>, {
		get(t, k) {
			const ks = String(k);
			const v = ks in mem_overrides ? mem_overrides[ks] : t[ks];
			const phase = interpreter_started ? 'VM' : 'INIT';
			if (VERBOSE) process.stdout.write(`[MEM_GET:${phase}:gwidx=${gw_current_index}:${String(k)}=${JSON.stringify(v)}]\n`);
			return v;
		}
	});
	const node_perf_proxy = new Proxy(wp, {
		get(t, k) {
			const ks = String(k);
			const v = ks === 'memory' ? mem_proxy : t[ks];
			const entry = 'get:' + ks + '=' + (typeof v === 'function' ? '[fn]' : JSON.stringify(v));
			node_perf_log.push(entry);
			if (gw_current_index < 0 && ks !== 'now') process.stdout.write(`[PERF_GET:${ks} gwidx=${gw_current_index}]\n`);
		else if (VERBOSE && ks !== 'now') process.stdout.write(`[PERF_GET:${ks} gwidx=${gw_current_index}]\n`);
			return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
		},
		has(t, k) {
			const r = Reflect.has(t, k);
			node_perf_log.push('has:' + String(k) + '=' + r);
			if (VERBOSE) process.stdout.write(`[PERF_HAS:${String(k)}=${r}]\n`);
			return r;
		}
	});
	// Make window.performance === performance (same object), mirroring Chrome.
	try { Object.defineProperty(dom.window, 'performance', { get: () => node_perf_proxy, configurable: true }); } catch { /* read-only */ }
	// Also redirect bare performance to the same proxy (harden_environment already patched globalThis.performance).
	try { Object.defineProperty(globalThis, 'performance', { get: () => node_perf_proxy, configurable: true }); } catch { /* read-only */ }

	// Clamp performance.now() deltas so the VM's anti-debug timing probe doesn't penalise our hooks.
	// Also inject a fake time offset that advances before each idle callback to simulate the real browser's
	// t7 timer (which accumulates ~200-300ms of page-load time before BotGuard's first idle callback fires).
	// Without this, t7 ≈ 0 and a timing-dependent branch in the BotGuard takes a different path, causing
	// the signal ordering in buf 396 to differ from browser, which causes vv() to return non-empty.
	const perf_origin = performance.now();
	const real_perf_now = performance.now.bind(performance);
	const orig_perf_time_origin_desc = Object.getOwnPropertyDescriptor(performance, 'timeOrigin');
	let perf_idle_offset = 0;
	let det_perf_ms = 10;
	const date_origin = Date.now();
	const real_date_now = Date.now.bind(Date);
	const real_math_random = Math.random;
	if (opts.deterministic) {
		let seed = 0x12345678;
		Math.random = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		try { Object.defineProperty(performance, 'timeOrigin', { get: () => DETERMINISTIC_ORIGIN_MS, configurable: true }); } catch { /* ignore */ }
		Object.defineProperty(performance, 'now', { value: () => { det_perf_ms += 0.01; return det_perf_ms; }, configurable: true });
		Date.now = () => DETERMINISTIC_ORIGIN_MS + Math.floor(det_perf_ms);
	} else {
		Object.defineProperty(performance, 'now', { value: () => perf_origin + Math.min(real_perf_now() - perf_origin + perf_idle_offset, 2000), configurable: true });
		Date.now = () => date_origin + Math.min(real_date_now() - date_origin, 2000);
	}

	const unmask = mask_function_to_string(globalThis);
	try { const cw = Object.getOwnPropertyDescriptor(dom.window.HTMLIFrameElement.prototype, 'contentWindow'); if (cw?.get) Object.defineProperty(dom.window.HTMLIFrameElement.prototype, 'contentWindow', { get(this: unknown) { const r = cw.get!.call(this); try { mask_function_to_string(r as typeof globalThis); } catch { /* cross-realm */ } return r; }, configurable: true }); } catch { /* no iframe */ }

	// Intercept dom.window.eval to capture inner scripts that bypass trustedTypes
	// The depth-4 inner script (containing c, Gw, Sw at cols 67/107/443) is eval'd this way
	const inner_scripts: string[] = [];
	const orig_dom_eval = dom.window.eval.bind(dom.window);
	let dom_eval_count = 0;
	const eval_hook = function eval_hook(src: string): unknown {
		dom_eval_count++;
		inner_scripts.push(src);
		if (VERBOSE) process.stdout.write(`[DOM_EVAL:call=${dom_eval_count} len=${src.length}]: ${JSON.stringify(src.slice(0, 100))}\n`);
		return orig_dom_eval(src);
	};
	try {
		Object.defineProperty(dom.window, 'eval', { value: eval_hook, configurable: true, writable: true });
	} catch { /* ignore */ }
	// NOTE: do NOT hook globalThis.eval — the BotGuard's inner evals use direct eval in closure scope,
	// and hooking globalThis.eval converts them to indirect eval (global scope), breaking signal probes.
	// Track addEventListener calls to see what the BotGuard registers
	let ael_call_count = 0;
	const orig_ael = (dom.window as unknown as { EventTarget: { prototype: { addEventListener: (...a: unknown[]) => void } } }).EventTarget.prototype.addEventListener;
	(dom.window as unknown as { EventTarget: { prototype: { addEventListener: (...a: unknown[]) => void } } }).EventTarget.prototype.addEventListener = function ael_hook(this: unknown, type: unknown, ...rest: unknown[]) {
		ael_call_count++;
		const idx = ael_call_count;
		const el = this as Record<string, unknown>;
		const tag = el?.tagName ?? el?.constructor?.name ?? typeof el;
		if (VERBOSE) process.stdout.write(`[AEL:idx=${idx} type=${type} el=${tag}]\n`);
		return orig_ael.call(this, type, ...rest);
	};
	let rel_call_count = 0;
	const orig_rel = (dom.window as unknown as { EventTarget: { prototype: { removeEventListener: (...a: unknown[]) => void } } }).EventTarget.prototype.removeEventListener;
	(dom.window as unknown as { EventTarget: { prototype: { removeEventListener: (...a: unknown[]) => void } } }).EventTarget.prototype.removeEventListener = function rel_hook(this: unknown, type: unknown, ...rest: unknown[]) {
		rel_call_count++;
		if (VERBOSE) {
			const idx = rel_call_count;
			const el = this as Record<string, unknown>;
			const tag = el?.tagName ?? el?.constructor?.name ?? typeof el;
			const st = new Error().stack?.split('\n').slice(1, 6).join(' | ') ?? '';
			process.stdout.write(`[REL:idx=${idx} type=${type} el=${tag} st=${st}]\n`);
		}
		return orig_rel.call(this, type, ...rest);
	};

	g.trustedTypes = { createPolicy: () => ({ createScript: (s: string) => apply_hooks(String(s)), createHTML: (s: string) => String(s), createScriptURL: (s: string) => String(s) }) };

	// Keep harden_environment's chrome surface unmodified in Node unless already present.
	void VERBOSE;

	// Log accesses to Chrome-specific global APIs not covered by harden_environment.ts
	const make_api_logger = (name: string, ret?: unknown) => new Proxy({} as Record<string, unknown>, {
		get(_t, k) { if (VERBOSE) process.stdout.write(`[API_${name}:${String(k)} gwidx=${gw_current_index}]\n`); return typeof ret === 'object' && ret !== null ? (ret as Record<string, unknown>)[String(k)] : ret; },
		apply(_t, _this, args) { if (VERBOSE) process.stdout.write(`[API_${name}:CALL(${args.map(a => JSON.stringify(a)).join(',')}) gwidx=${gw_current_index}]\n`); return ret; }
	});
	const def2 = (key: string, val: unknown) => {
		try { Object.defineProperty(dom.window as unknown as Record<string, unknown>, key, { get: () => val, configurable: true }); } catch { /* ignore */ }
		try { Object.defineProperty(g, key, { get: () => val, configurable: true }); } catch { /* ignore */ }
	};
	def2('speechSynthesis', make_api_logger('speechSynthesis'));
	def2('eventCounts', make_api_logger('eventCounts'));
	def2('launchQueue', make_api_logger('launchQueue'));
	def2('cookieStore', make_api_logger('cookieStore'));

	// TEST: shadow setImmediate (Node.js-only global) to see if that's the extra-idle-callback trigger
	const saved_setImmediate = g.setImmediate;
	delete g.setImmediate;
	process.stdout.write(`[SETIMMEDIATE_SHADOWED:was=${typeof saved_setImmediate}]\n`);

	// Broad dom.window Proxy: log every property accessed before the first GW call (init phase).
	// This reveals what the BotGuard init phase reads from window — including whatever populates reg[408].
	const win_init_seen = new Set<string>();
	const dom_window_base = dom.window as unknown as Record<string, unknown>;
	const win_init_proxy = new Proxy(dom_window_base, {
		get(t, k) {
			const key = String(k);
			if (gw_current_index < 0 && key.length < 60 && !win_init_seen.has(key)) {
				win_init_seen.add(key);
				const raw_v = Reflect.get(t, key, t) as unknown;
				const type_v = typeof raw_v;
				const vrepr = type_v === 'function' ? '[fn]' : type_v === 'object' ? (raw_v === null ? 'null' : '[obj]') : String(raw_v);
				if (VERBOSE) process.stdout.write(`[W_INIT:${key}=${vrepr}]\n`);
			}
			const _ci2 = gw_current_index;
			if ((_ci2 < 0 || (_ci2 >= 0 && _ci2 <= 25)) && key.length < 60 && !['performance','chrome','navigator','screen','document','location','history','__CAPG','__CAP','__CAPE','__CAPP','__GZ','__RC','__HX48','Symbol','toString','valueOf','constructor','then','catch','finally','window','self','globalThis','Boolean','Number','String','Array','Object','Function','Math','JSON','Date','RegExp','Error','Promise','Map','Set','WeakMap','WeakSet','Proxy','Reflect','Intl','setTimeout','clearTimeout','setInterval','clearInterval','requestAnimationFrame','cancelAnimationFrame','requestIdleCallback','cancelIdleCallback','trustedTypes','yt','EventTarget'].includes(key)) {
				const raw_v = Reflect.get(t, key, t) as unknown;
				const type_v = typeof raw_v;
				const vrepr = type_v === 'function' ? '[fn]' : type_v === 'object' ? (raw_v === null ? 'null' : '[obj]') : String(raw_v);
				process.stdout.write(`[W_VM:gwidx=${_ci2} ${key}=${vrepr}]\n`);
			} else if (VERBOSE && gw_current_index >= 0 && gw_current_index <= 160 && key.length < 60) {
				const raw_v = Reflect.get(t, key, t) as unknown;
				const type_v = typeof raw_v;
				const vrepr = type_v === 'function' ? '[fn]' : type_v === 'object' ? (raw_v === null ? 'null' : '[obj]') : String(raw_v);
				process.stdout.write(`[W_VM:gwidx=${gw_current_index} ${key}=${vrepr}]\n`);
			}
			return Reflect.get(t, key, t);
		}
	});
	try { Object.defineProperty(g, 'window', { get: () => win_init_proxy, configurable: true }); } catch { /* ignore */ }
	// Also route dom.window.window back to proxy so self-referential lookups work
	try { Object.defineProperty(dom_window_base, 'window', { get: () => win_init_proxy, configurable: true }); } catch { /* ignore */ }

	// Wrap navigator to log accesses during gwidx 0-160 (probe fire window)
	const nav_base = dom.window.navigator as unknown as Record<string, unknown>;
	const nav_seen_at = new Map<string, number>();
	const nav_proxy = new Proxy(nav_base, {
		get(t, k) {
			const key = String(k);
			const v = Reflect.get(t, key, t) as unknown;
			if ((gw_current_index < 0 || gw_current_index <= 160) && typeof k === 'string') {
				if (!nav_seen_at.has(key)) nav_seen_at.set(key, gw_current_index);
				const type_v = typeof v;
				const vrepr = type_v === 'function' ? '[fn]' : type_v === 'object' ? (v === null ? 'null' : '[obj]') : String(v);
				const _ci3 = gw_current_index;
				if (_ci3 < 0 || _ci3 <= 25) process.stdout.write(`[NAV_VM:gwidx=${_ci3} ${key}=${vrepr}]\n`);
				else if (VERBOSE) process.stdout.write(`[NAV_VM:gwidx=${_ci3} ${key}=${vrepr}]\n`);
			}
			return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
		}
	});
	try { Object.defineProperty(dom.window, 'navigator', { get: () => nav_proxy, configurable: true }); } catch { /* ignore */ }
	try { Object.defineProperty(g, 'navigator', { get: () => nav_proxy, configurable: true }); } catch { /* ignore */ }

	// Wrap screen to log accesses during gwidx 0-160 (without overriding harden_environment values)
	const screen_base = dom.window.screen as unknown as Record<string, unknown>;
	const screen_proxy = new Proxy(screen_base, {
		get(t, k) {
			const key = String(k);
			const v = Reflect.get(t, key, t) as unknown;
			if (gw_current_index >= 0 && gw_current_index <= 160 && typeof k === 'string' && !['Symbol','toString','valueOf','constructor'].includes(key)) {
				const vrepr = typeof v === 'function' ? '[fn]' : typeof v === 'object' ? (v === null ? 'null' : '[obj]') : String(v);
				if (VERBOSE) process.stdout.write(`[SCR_VM:gwidx=${gw_current_index} ${key}=${vrepr}]\n`);
			}
			return v;
		}
	});
	try { Object.defineProperty(dom.window, 'screen', { get: () => screen_proxy, configurable: true }); } catch { /* ignore */ }
	try { Object.defineProperty(g, 'screen', { get: () => screen_proxy, configurable: true }); } catch { /* ignore */ }

	// Drain jsdom's pending events before running the interpreter so DOMContentLoaded fires early.
	// In Chrome, DOMContentLoaded/load fire before the BotGuard runs — the BotGuard's ready-listener
	// (q at col 27212) adds both listeners but neither event fires again (page already complete), so
	// the BotGuard's H() callback (which adds an item to the component's D-queue) is never called.
	// In jsdom with runScripts:'dangerously', these events fire asynchronously AFTER the BotGuard
	// adds its listener, triggering H() and one extra idle callback chain (chain B).
	// Fix: drain the pending events THEN suppress 'load'/'DOMContentLoaded' on dom.window so the
	// BotGuard's listeners see a complete page and H() is never called.
	process.stdout.write(`[BEFORE_DRAIN readyState=${dom.window.document.readyState}]\n`);
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	process.stdout.write(`[AFTER_DRAIN readyState=${dom.window.document.readyState}]\n`);
	// After drain, page is complete. Override addEventListener on globalThis (where BotGuard's `b`
	// resolves via `g[k] = dom.window[k].bind(dom.window)` done above) to no-op 'load'/
	// 'DOMContentLoaded' so the BotGuard's ready-handler q is registered but neither event fires
	// → H() never called → no Chain B → 7 idle callbacks instead of 8.
	const orig_g_ael = g['addEventListener'] as ((...a: unknown[]) => void);
	g['addEventListener'] = function(type: unknown, listener: unknown, options: unknown) {
		if (type === 'DOMContentLoaded' || type === 'load') {
			process.stdout.write(`[SUPPRESSED_G_LISTENER:${type}]\n`);
			return;
		}
		return orig_g_ael.call(this, type, listener, options);
	};
	// Also patch document.addEventListener (BotGuard uses b.document.addEventListener("DOMContentLoaded"...))
	const orig_doc_ael = (dom.window.document.addEventListener as (...a: unknown[]) => void).bind(dom.window.document);
	dom.window.document.addEventListener = function(type: unknown, listener: unknown, options: unknown) {
		if (type === 'DOMContentLoaded' || type === 'load') {
			process.stdout.write(`[SUPPRESSED_DOC_LISTENER:${type}]\n`);
			return;
		}
		return orig_doc_ael.call(dom.window.document, type, listener, options);
	} as typeof dom.window.document.addEventListener;

	// Broad trap: log ALL globalThis property accesses before gwidx=14 to find what populates reg[176]
	const global_access_before14 = new Set<string>();
	const trap_handler: ProxyHandler<Record<string, unknown>> = {
		get(t, k) {
			if (typeof k === 'string' && gw_current_index < 15 && !global_access_before14.has(k)) {
				global_access_before14.add(k);
				if (VERBOSE) process.stdout.write(`[G_PRE14:${k}]\n`);
			}
			return Reflect.get(t, k);
		}
	};
	// Install a one-shot proxy trap on globalThis itself via __proto__ override is too broad —
	// instead just log what dom.window (W) has that we haven't already proxied
	const W = (dom.window as unknown as Record<string, unknown>);
	const unproxied = ['speechSynthesis', 'eventCounts', 'sessionStorage', 'localStorage', 'indexedDB',
		'caches', 'crypto', 'BroadcastChannel', 'FontFace', 'CSS', 'MediaSource', 'PerformanceEntry',
		'PerformanceMark', 'PerformanceMeasure', 'PerformanceResourceTiming', 'EventCounts'];
	for (const key of unproxied) {
		const orig_desc = Object.getOwnPropertyDescriptor(W, key);
		const orig_val = orig_desc ? (orig_desc.get ? orig_desc.get.call(W) : orig_desc.value) : W[key];
		try {
			Object.defineProperty(W, key, { get: () => { if (VERBOSE && gw_current_index < 15) process.stdout.write(`[W_PRE14:${key} gwidx=${gw_current_index}]\n`); return orig_val; }, configurable: true });
		} catch { /* ignore */ }
		try {
			const g_desc = Object.getOwnPropertyDescriptor(g, key);
			const g_val = g_desc ? (g_desc.get ? g_desc.get.call(g) : g_desc.value) : g[key];
			Object.defineProperty(g, key, { get: () => { if (VERBOSE && gw_current_index < 15) process.stdout.write(`[G_PRE14_G:${key} gwidx=${gw_current_index}]\n`); return g_val; }, configurable: true });
		} catch { /* ignore */ }
	}
	void trap_handler; // suppress unused warning

	// Wrap document to log accesses at gwidx 140-160/245-260
	const doc_base = dom.window.document as unknown as Record<string, unknown>;
	const doc_proxy = new Proxy(doc_base, {
		get(t, k) {
			const key = String(k);
			const v = Reflect.get(t, key, t) as unknown;
			if ((gw_current_index >= 140 && gw_current_index <= 160) || (gw_current_index >= 245 && gw_current_index <= 260)) {
				if (!['addEventListener','removeEventListener','dispatchEvent','Symbol','toString','valueOf','constructor'].includes(key)) {
					const vrepr = typeof v === 'function' ? '[fn]' : typeof v === 'object' ? (v === null ? 'null' : '[obj]') : String(v);
					if (VERBOSE) process.stdout.write(`[DOC_VM:gwidx=${gw_current_index} ${key}=${vrepr}]\n`);
				}
			}
			return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
		}
	});
	try { Object.defineProperty(dom.window, 'document', { get: () => doc_proxy, configurable: true }); } catch { /* ignore */ }
	try { Object.defineProperty(g, 'document', { get: () => doc_proxy, configurable: true }); } catch { /* ignore */ }

	// Add logging getters for bare globals that could return small integers — fired when BotGuard
	// accesses them without the "window." prefix, bypassing our proxy logging.
	const bare_global_candidates = ['name', 'closed', 'length', 'screenX', 'screenY', 'scrollX', 'scrollY', 'devicePixelRatio', 'crossOriginIsolated', 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'opener', 'parent', 'top', 'frameElement', 'frames', 'visualViewport'];
	for (const prop of bare_global_candidates) {
		const orig_desc = Object.getOwnPropertyDescriptor(g, prop);
		const get_orig = () => { const d = Object.getOwnPropertyDescriptor(g, prop); return d?.get ? d.get.call(g) : d?.value; };
		try {
			Object.defineProperty(g, prop, {
				get() {
					const v = orig_desc ? (orig_desc.get ? orig_desc.get.call(g) : orig_desc.value) : (dom.window as unknown as Record<string, unknown>)[prop];
					if (VERBOSE && gw_current_index >= 140 && gw_current_index <= 260) process.stdout.write(`[BARE_G:gwidx=${gw_current_index} ${prop}=${typeof v === 'function' ? '[fn]' : v === null ? 'null' : String(v)}]\n`);
					return v;
				},
				configurable: true
			});
		} catch { /* read-only */ }
		void get_orig;
	}

	process.stdout.write(`[BEFORE_INTERPRETER]\n`);
	let response: string | undefined;
	try {
		interpreter_started = true;
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		new Function(stash.interpreter)();
		process.stdout.write(`[AFTER_INTERPRETER]\n`);
		const vm = g[stash.global_name] as { a: (p: string, cb: (...a: unknown[]) => void, ...rest: unknown[]) => void } | undefined;
		if (vm) {
			const noop = () => { /* logger */ };
			const snapshot = await new Promise<(cb: (r: unknown) => void, args: unknown[]) => void>((resolve, reject) => {
				vm.a(stash.program, (a: unknown) => resolve(a as (cb: (r: unknown) => void, args: unknown[]) => void), true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]);
				setTimeout(() => reject(new Error('vm.a timeout')), 10000);
			});
			response = await new Promise<string | undefined>(resolve => {
				const timer = setTimeout(() => resolve(undefined), 10000);
				snapshot((r: unknown) => { snapshot_done = true; clearTimeout(timer); resolve(typeof r === 'string' ? r : undefined); }, [undefined, undefined, [], undefined]);
			});
		}
	} catch (e) { console.error('  node run error:', e instanceof Error ? e.message : e); } finally {
		g.setImmediate = saved_setImmediate; // restore setImmediate
		// Drain any pending VM timers before restoring globals — the VM sets short timeouts
		// that fire after the snapshot callback; if we restore window=undefined first,
		// those callbacks crash on `window.performance`.
		await new Promise(resolve => setTimeout(resolve, 150));
		// Log component state and first 64 bytes of n1 for signal comparison
		for (const comp of captured_components) {
			const cv_val = comp[''];
			const cv_len = Array.isArray(cv_val) ? cv_val.length : typeof cv_val;
			const n1_val = comp['n1'];
			const n1_len = Array.isArray(n1_val) ? (n1_val as unknown[]).length : typeof n1_val;
			const ctor = (comp as unknown as {constructor?: {name?: string}})?.constructor?.name ?? '?';
			const num_props = Object.entries(comp).filter(([,v]) => typeof v === 'number' && v > 40 && v < 200).map(([k,v]) => `${k}=${v}`).join(',');
			const n1_hex = Array.isArray(n1_val) ? (n1_val as number[]).slice(0,64).map(b => (b&0xff).toString(16).padStart(2,'0')).join(' ') : '?';
			const x3_val = comp['x3'];
			process.stdout.write(`[COMP:cv_len=${cv_len} n1_len=${n1_len} ctor=${ctor} x3=${x3_val} t7=${comp['t7']}]\n`);
			process.stdout.write(`[N1_BYTES:${n1_hex}]\n`);
		}
		// Restore saved globals, using defineProperty for any that became getter-only (e.g. window via win_init_proxy)
		for (const [k, v] of Object.entries(saved)) {
			try { const d = Object.getOwnPropertyDescriptor(g, k); if (d && !d.writable && d.configurable) { Object.defineProperty(g, k, { value: v, writable: true, configurable: true }); } else { (g as Record<string, unknown>)[k] = v; } } catch { /* ignore */ }
		}
		unmask();
		delete g.__CAP; delete g.__CAPE; delete g.__CAPP;
		for (const key of dom_globals_added) { try { delete g[key]; } catch { /* non-configurable */ } }
		Object.defineProperty(performance, 'now', { value: real_perf_now, configurable: true });
		if (orig_perf_time_origin_desc) { try { Object.defineProperty(performance, 'timeOrigin', orig_perf_time_origin_desc); } catch { /* ignore */ } }
		Date.now = real_date_now;
		Math.random = real_math_random;
	}

	const by_reg = new Map<number, number[]>();
	for (const r of records) { const bytes = (r.tag === null ? [] : [r.tag]).concat(r.data); by_reg.set(r.reg, (by_reg.get(r.reg) ?? []).concat(bytes)); }

	const raw = response ? base64_to_u8(response.startsWith('$') ? response.slice(1) : response) : new Uint8Array();
	return {
		response_bytes: raw.length,
		response_hex_prefix: Array.from(raw.subarray(0, 16)).map(b => b.toString(16).padStart(2, '0')).join(' '),
		errors,
		buffers: [...by_reg.entries()].sort((a, b) => a[0] - b[0]).map(([reg, b]) => ({ reg, bytes: b.length })),
		k0_stripped: buf_order.map((Y, i) => { const bytes = plain_by_buf.get(Y)!; return { idx: i, bytes, hex: bytes.map(b => b.toString(16).padStart(2, '0')).join(' ') }; }),
		appends: records,
		buf200_stacks: g.__BUF200_STACKS as string[] | undefined,
		perf_log: node_perf_log,
		win_diag: [...new Set(win_diag_log.filter(e => !e.includes(':wget:performance')))].slice(0, 300),
		rel_count: rel_call_count,
		nav_entry_log: [...new Set(nav_entry_log)],
		gw_calls: node_gw_calls,
		gw144_detail: node_gw144_detail,
		gw396_detail: node_gw396_detail,
		gw397_src: node_gw397_src,
		sa_gw: node_sa_gw
	};
}

// ── Browser run (Playwright, stash injected inline — zero network requests) ───────────────────────
async function run_browser(stash: StashedProgram, opts: DiffOptions): Promise<RunResult> {
	const browser = await chromium.launch({ headless: !opts.headed, args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-dev-shm-usage'] });
	const context = await browser.newContext({
		locale: 'en-US',
		timezoneId: 'America/Phoenix',
		viewport: opts.headed ? null : { width: 1512, height: 982 },
		userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
	});

	// Build an init script that runs before the page — before the native `trustedTypes` is accessible —
	// so Object.defineProperty wins the race and the interpreter sees our mock on first use.
	const hooks_json = JSON.stringify([[SW_ANCHOR, SW_INSERT], [IW_ANCHOR, IW_INSERT], [F_ANCHOR, F_INSERT], [GW_ANCHOR, GW_INSERT]]);
	const ytcfg_json = JSON.stringify(stash.ytcfg ?? {});
	await context.addInitScript(`
(function() {
	const HOOKS = ${hooks_json};
	function apply_h(s) { for (const [a, i] of HOOKS) s = s.split(a).join(a + i); return s; }
	function strip_h(s) { for (const [, i] of HOOKS) s = s.split(i).join(''); return s; }

	const mock_tt = { createPolicy: function() { return {
		createScript:    function(s) { return apply_h(String(s)); },
		createHTML:      function(s) { return String(s); },
		createScriptURL: function(s) { return String(s); }
	}; } };
	try { Object.defineProperty(globalThis, 'trustedTypes', { get: function() { return mock_tt; }, configurable: true }); }
	catch(e) { try { globalThis.trustedTypes = mock_tt; } catch(e2) {} }

	var orig_ts = Function.prototype.toString;
	Function.prototype.toString = function() {
		var src = orig_ts.call(this);
		if (typeof src === 'string' && src.indexOf('globalThis.__CAP') !== -1) src = strip_h(src);
		return src;
	};

	// Keep same-origin probe iframes free of harness globals so iframe.contentWindow keys match cleanly.
	if (window !== window.top) return;

	if (${opts.deterministic ? 'true' : 'false'}) {
		var __seed = 0x12345678;
		Math.random = function() {
			__seed |= 0; __seed = (__seed + 0x6D2B79F5) | 0;
			var t = Math.imul(__seed ^ (__seed >>> 15), 1 | __seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		var __det_perf_ms = 10;
		var __det_origin = ${DETERMINISTIC_ORIGIN_MS};
		try { Object.defineProperty(performance, 'timeOrigin', { get: function() { return __det_origin; }, configurable: true }); } catch(e) {}
		try { Object.defineProperty(performance, 'now', { value: function() { __det_perf_ms += 0.01; return __det_perf_ms; }, configurable: true }); } catch(e) {}
		Date.now = function() { return __det_origin + Math.floor(__det_perf_ms); };
	}

	const records = []; const errors_ = []; const k0_plain = []; const gw_calls = []; const gw_detail = []; const gw144_detail = [];
	const k0_idx = new WeakMap(); let k0_n = 0;
	var gw_index = 0; var gw_cur = -1; var buf200_gw = [];
	var gw396_detail = []; var sa_gw_total = -1; var sa_gw396 = -1; var r175_count = 0;
	globalThis.__CAP   = function(reg, data, tag) {
		var r = reg & 0xffff;
		var bytes = Array.from(data).map(function(n) { return n & 255; });
		records.push({ reg: r, tag: typeof tag === 'number' ? tag & 0xff : null, data: bytes });
		if (r === 200) buf200_gw.push({ gw: gw_cur, bytes: bytes });
		if (r === 144) gw144_detail.push({ gwidx: gw_cur, len: bytes.length, hex: bytes.map(function(b) { return ('0' + b.toString(16)).slice(-2); }).join(' ') });
		if (r === 396) gw396_detail.push({ gwidx: gw_cur, hex: bytes.map(function(b) { return ('0' + b.toString(16)).slice(-2); }).join(' ') });
		if (r === 175) { r175_count++; if (r175_count === 12) { sa_gw_total = gw_index; sa_gw396 = gw396_detail.length; } }
	};
	globalThis.__CAPE  = function(err) { if (err && typeof err === 'object') errors_.push({ message: String(err.message || ''), stack: String(err.stack || '') }); };
	globalThis.__CAPP  = function(c, Y) { if (Y && typeof Y === 'object') { var idx = k0_idx.get(Y); if (idx === undefined) { idx = k0_n++; k0_idx.set(Y, idx); k0_plain.push([]); } k0_plain[idx].push(c & 255); } };
	var gw396_src = []; // {gwidx, src} for all GW calls to dest_reg=396
	var gw397_src = []; // {gwidx, src, val} for all GW calls to dest_reg=397
	var gw_branch_detail = []; // ALL GW calls in range 230-290 (to find the branch trigger)
	globalThis.__CAPG  = function(I, l, x, d, v) { gw_calls.push(I & 0xff); var gi = gw_index++; gw_cur = gi; if (gi >= 13 && gi <= 22) gw_detail.push({idx: gi, reg: (x & 0xffff), src: (d & 0xffff), bytes: I & 0xff, val: (typeof v === 'number' ? v : typeof v === 'object' && v !== null ? JSON.stringify(v).slice(0,80) : String(v))}); var reg = (x & 0xffff); if (reg === 396) gw396_src.push({gwidx: gi, src: (d & 0xffff)}); if (reg === 397) gw397_src.push({gwidx: gi, src: (d & 0xffff), val: (typeof v === 'number' ? v : -1)}); if (gi >= 230 && gi <= 290) gw_branch_detail.push({gwidx: gi, reg: reg, src: (d & 0xffff), bytes: I & 0xff}); };
	globalThis.__GW396_SRC = gw396_src;
	globalThis.__GW397_SRC = gw397_src;
	globalThis.__GW_BRANCH_DETAIL = gw_branch_detail;
	globalThis.__RECORDS = records; globalThis.__ERRORS = errors_; globalThis.__K0PLAIN = k0_plain; globalThis.__GW_CALLS = gw_calls; globalThis.__BUF200_GW = buf200_gw; globalThis.__GW_DETAIL = gw_detail; globalThis.__GW144_DETAIL = gw144_detail; globalThis.__GW396_DETAIL = gw396_detail; globalThis.__SA_GW = {total: sa_gw_total, gw396: sa_gw396};

	// Wrap window.chrome to log which properties are accessed during buf 200 writes
	var __chrome_log = [];
	var __real_chrome = globalThis.chrome;
	globalThis.__CHROME_LOG = __chrome_log;
	try {
		function makeProxy(obj, path) {
			if (!obj || typeof obj !== 'object' && typeof obj !== 'function') return obj;
			return new Proxy(obj, {
				get: function(t, k) {
					var v = t[k];
					var vr = typeof v === 'function' ? '[fn]' : typeof v === 'object' && v !== null ? '[obj]' : String(v);
					__chrome_log.push(path + '.' + String(k) + '=' + vr);
					if (typeof v === 'function') return function() { var r2 = v.apply(t, arguments); var rr = typeof r2 === 'number' ? r2 : (typeof r2 === 'object' && r2 !== null ? '[obj]' : String(r2)); __chrome_log.push(path + '.' + String(k) + '()=' + rr); return makeProxy(r2, path + '.' + String(k) + '()'); };
					return makeProxy(v, path + '.' + String(k));
				}
			});
		}
		if (__real_chrome) Object.defineProperty(globalThis, 'chrome', { get: function() { return makeProxy(__real_chrome, 'chrome'); }, configurable: true });
	} catch(e) { __chrome_log.push('proxy-err:' + e); }

	var ytcfg_data = ${ytcfg_json};
	globalThis.yt = { config_: Object.assign({}, ytcfg_data) };

	var __pre14_log = [];
	var __probe_log = []; // API accesses during gwidx 10-25 probe window
	globalThis.__PRE14_LOG = __pre14_log;
	globalThis.__PROBE_LOG = __probe_log;

	// Wrap navigator to log accesses during the probe window (gwidx 10-25)
	var __real_nav = navigator;
	try {
		Object.defineProperty(globalThis, 'navigator', { get: function() { return new Proxy(__real_nav, { get: function(t, k) { if (gw_cur < 0 || (gw_cur >= 10 && gw_cur <= 25)) __probe_log.push('nav[' + gw_cur + '].' + String(k) + '=' + (typeof t[k] === 'function' ? '[fn]' : String(t[k]))); return t[k]; } }); }, configurable: true });
	} catch(e) {}

	// Wrap window to log non-standard property accesses during probe window
	var __win_probe_seen = {};
	var __orig_win_get = function(k) { try { return globalThis[k]; } catch(e) { return undefined; } };
	// Intercept bare global reads during probe phase by wrapping specific known candidates
	var __probe_candidates = ['history','visualViewport','external','crypto','caches','indexedDB','sessionStorage','localStorage','speechSynthesis','eventCounts','devicePixelRatio','innerWidth','innerHeight','outerWidth','outerHeight','screenX','screenY','scrollX','scrollY','opener','frameElement','frames','length','closed','name'];
	for (var __pi = 0; __pi < __probe_candidates.length; __pi++) {
		(function(__key) {
			var __orig_desc = Object.getOwnPropertyDescriptor(globalThis, __key);
			var __orig_get = function() { return __orig_desc ? (__orig_desc.get ? __orig_desc.get.call(globalThis) : __orig_desc.value) : undefined; };
			try {
				Object.defineProperty(globalThis, __key, { get: function() { var v = __orig_get(); if (gw_cur < 0 || (gw_cur >= 10 && gw_cur <= 25)) __probe_log.push('win[' + gw_cur + '].' + __key + '=' + (typeof v === 'function' ? '[fn]' : String(v))); return v; }, configurable: true });
			} catch(e) {}
		})(__probe_candidates[__pi]);
	}

	// Log the actual performance.timeOrigin value the VM will see
	globalThis.__PERF_ORIGIN_VALUE = performance.timeOrigin;

	// Wrap window.performance to log accesses and proxy nav entries + memory
	var __perf_log = []; var __nav_entry_log = []; var __mem_log = [];
	globalThis.__PERF_LOG = __perf_log; globalThis.__NAV_ENTRY_LOG = __nav_entry_log; globalThis.__MEM_LOG = __mem_log;
	var __real_perf = performance;
	try {
		var perfProxy = new Proxy(__real_perf, {
			get: function(t, k) {
				var ks = String(k);
				var v = t[k];
				if (ks === 'memory') {
					var mem = v;
					var memProxy = new Proxy(mem, {
						get: function(mt, mk) {
							var mv = mt[mk];
							__mem_log.push(String(mk) + '=' + JSON.stringify(mv));
							return mv;
						}
					});
					__perf_log.push(ks + '=PROXIED');
					return memProxy;
				}
				__perf_log.push(ks + '=' + (typeof v === 'function' ? '[fn]' : JSON.stringify(v)));
				if (ks === 'getEntriesByType') {
					return function(type) {
						var entries = t.getEntriesByType.call(t, type);
						if (type === 'navigation' && entries.length > 0) {
							return [new Proxy(entries[0], {
								get: function(et, ek) {
									var ev = et[ek];
									__nav_entry_log.push(String(ek) + '=' + JSON.stringify(ev));
									return ev;
								}
							})];
						}
						return entries;
					};
				}
				return typeof v === 'function' ? v.bind(t) : v;
			}
		});
		Object.defineProperty(globalThis, 'performance', { get: function() { return perfProxy; }, configurable: true });
	} catch(e) { __perf_log.push('perf-proxy-err:' + e); }

	// Clamp performance.now / Date.now deltas — prevents the VM's anti-debug timing probe from
	// seeing the overhead our hooks add and suppressing signals as a result (live mode only).
	if (!${opts.deterministic ? 'true' : 'false'}) {
		var __perf_origin = performance.now();
		var __real_now = performance.now.bind(performance);
		try { Object.defineProperty(performance, 'now', { value: function() { return __perf_origin + Math.min(__real_now() - __perf_origin, 2000); }, configurable: true }); } catch(e) {}
		var __date_origin = Date.now();
		var __real_date_now = Date.now.bind(Date);
		Date.now = function() { return __date_origin + Math.min(__real_date_now() - __date_origin, 2000); };
	}
})();
`);

	// Bare page at the youtube.com origin, no CSP — eval/new Function work, TrustedTypes not enforced.
	await context.route('https://www.youtube.com/__bgdiff__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>' }));
	const page = await context.newPage();
	await page.goto('https://www.youtube.com/__bgdiff__', { waitUntil: 'domcontentloaded', timeout: 30000 });

	// Inject interpreter inline (no network).
	await page.addScriptTag({ content: stash.interpreter });

	// Run the program and collect results.
	const raw_result = await page.evaluate(async ({ program, global_name }: { program: string; global_name: string }) => {
		const g = globalThis as Record<string, unknown>;
		const vm = g[global_name] as { a?: (...a: unknown[]) => void };
		if (!vm || typeof vm.a !== 'function') return { error: 'vm unavailable' };
		const noop = () => { /* logger */ };
		let snapshot_fn: ((cb: (r: unknown) => void, args: unknown[]) => void) | undefined;
		vm.a(program, (fn: unknown) => { snapshot_fn = fn as (cb: (r: unknown) => void, args: unknown[]) => void; }, true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]);
		const response = await new Promise<string | undefined>(resolve => {
			const timer = setTimeout(() => resolve(undefined), 10000);
			const try_run = () => {
				if (!snapshot_fn) { setTimeout(try_run, 50); return; }
				snapshot_fn((r: unknown) => { clearTimeout(timer); resolve(typeof r === 'string' ? r : undefined); }, [undefined, undefined, [], undefined]);
			};
			try_run();
		});

		const records = g.__RECORDS as { reg: number; tag: number | null; data: number[] }[];
		const errors_  = g.__ERRORS  as { message: string; stack: string }[];
		const k0_plain = g.__K0PLAIN as number[][];

		const by_reg: Record<number, number[]> = {};
		for (const r of records) { const bytes = (r.tag === null ? [] : [r.tag]).concat(r.data); by_reg[r.reg] = (by_reg[r.reg] ?? []).concat(bytes); }

		return { response, errors: errors_, by_reg, k0_plain, appends: records, chrome_log: (g.__CHROME_LOG as string[] | undefined) ?? [], perf_origin: g.__PERF_ORIGIN_VALUE as number, perf_log: (g.__PERF_LOG as string[] | undefined) ?? [], nav_entry_log: (g.__NAV_ENTRY_LOG as string[] | undefined) ?? [], gw_calls: (g.__GW_CALLS as number[] | undefined) ?? [], mem_log: (g.__MEM_LOG as string[] | undefined) ?? [], buf200_gw: (g.__BUF200_GW as {gw: number; bytes: number[]}[] | undefined) ?? [], gw_detail: (g.__GW_DETAIL as {idx: number; reg: number; src: number; bytes: number; val?: unknown}[] | undefined) ?? [], gw144_detail: (g.__GW144_DETAIL as {gwidx: number; len: number; hex: string}[] | undefined) ?? [], gw396_detail: (g.__GW396_DETAIL as {gwidx: number; hex: string}[] | undefined) ?? [], sa_gw: g.__SA_GW as {total: number; gw396: number}, gw396_src: (g.__GW396_SRC as {gwidx: number; src: number}[] | undefined) ?? [], gw397_src: (g.__GW397_SRC as {gwidx: number; src: number; val: number}[] | undefined) ?? [], gw_branch_detail: (g.__GW_BRANCH_DETAIL as {gwidx: number; reg: number; src: number; bytes: number}[] | undefined) ?? [], pre14_log: (g.__PRE14_LOG as string[] | undefined) ?? [], probe_log: (g.__PROBE_LOG as string[] | undefined) ?? [] };
	}, { program: stash.program, global_name: stash.global_name });

	await browser.close();

	if ('error' in raw_result) throw new Error(`browser run failed: ${raw_result.error}`);

	const raw = raw_result.response ? base64_to_u8(raw_result.response.startsWith('$') ? raw_result.response.slice(1) : raw_result.response) : new Uint8Array();
	const buffers = Object.entries(raw_result.by_reg).sort((a, b) => Number(a[0]) - Number(b[0])).map(([reg, b]) => ({ reg: Number(reg), bytes: b.length }));
	const k0_stripped = raw_result.k0_plain.map((bytes, i) => ({ idx: i, bytes, hex: bytes.map(b => b.toString(16).padStart(2, '0')).join(' ') }));

	return {
		response_bytes: raw.length,
		response_hex_prefix: Array.from(raw.subarray(0, 16)).map(b => b.toString(16).padStart(2, '0')).join(' '),
		errors: raw_result.errors, buffers, k0_stripped,
		appends: raw_result.appends as { reg: number; tag: number | null; data: number[] }[],
		chrome_log: raw_result.chrome_log as string[],
		perf_origin: raw_result.perf_origin as number,
		perf_log: raw_result.perf_log as string[],
		nav_entry_log: raw_result.nav_entry_log as string[],
		gw_calls: raw_result.gw_calls as number[],
		mem_log: raw_result.mem_log as string[],
		buf200_gw: raw_result.buf200_gw as {gw: number; bytes: number[]}[],
		gw_detail: raw_result.gw_detail as {idx: number; reg: number; src: number; bytes: number; val?: unknown}[],
		gw144_detail: raw_result.gw144_detail as {gwidx: number; len: number; hex: string}[],
		gw396_detail: raw_result.gw396_detail as {gwidx: number; hex: string}[],
		sa_gw: raw_result.sa_gw as {total: number; gw396: number},
		gw396_src: raw_result.gw396_src as {gwidx: number; src: number}[],
		gw397_src: (raw_result.gw397_src ?? []) as {gwidx: number; src: number; val: number}[],
		gw_branch_detail: (raw_result.gw_branch_detail ?? []) as {gwidx: number; reg: number; src: number; bytes: number}[],
		pre14_log: (raw_result.pre14_log ?? []) as string[],
		probe_log: (raw_result.probe_log ?? []) as string[]
	};
}

// ── diff + report ─────────────────────────────────────────────────────────────────────────────────
function hex_diff(a_bytes: number[], b_bytes: number[]): string {
	const len = Math.max(a_bytes.length, b_bytes.length);
	let diffs = 0;
	for (let i = 0; i < len; i++) if ((a_bytes[i] ?? -1) !== (b_bytes[i] ?? -1)) diffs++;
	return `${diffs}/${len} bytes differ`;
}

async function main(): Promise<void> {
	const raw_args = process.argv.slice(2);
	const flags = new Set(raw_args.filter(a => a.startsWith('--')));
	const opts: DiffOptions = {
		deterministic: flags.has('--deterministic'),
		headed: flags.has('--headed')
	};
	const arg = raw_args.find(a => !a.startsWith('--'));
	let file: string;
	if (arg) file = arg.endsWith('.json') ? (existsSync(arg) ? arg : join(STORE_DIR, arg)) : join(STORE_DIR, `${arg}.json`);
	else { const files = existsSync(STORE_DIR) ? readdirSync(STORE_DIR).filter(f => f.endsWith('.json')) : []; if (!files.length) { console.error('no stash; run tools/stash_program.ts'); process.exit(1); } file = join(STORE_DIR, files[0]); }
	if (!existsSync(file)) { console.error(`not found: ${file}`); process.exit(1); }
	const stash = JSON.parse(readFileSync(file, 'utf8')) as StashedProgram;
	console.log(`stash   : ${stash.interpreter_hash} (${stash.global_name})`);
	console.log(`mode    : ${opts.deterministic ? 'deterministic' : 'live'} / ${opts.headed ? 'headed Chrome' : 'headless Chromium'}\n`);

	console.log('running Node…');
	const node = await run_node(stash, opts);
	console.log('running browser…');
	const browser = await run_browser(stash, opts);

	console.log('\n── response bytes ──────────────────────────────────────────────────────────────────────────────');
	const ratio = node.response_bytes > 0 && browser.response_bytes > 0 ? (node.response_bytes / browser.response_bytes).toFixed(2) : 'n/a';
	console.log(`  node    : ${node.response_bytes} bytes  (${node.response_hex_prefix}…)`);
	console.log(`  browser : ${browser.response_bytes} bytes  (${browser.response_hex_prefix}…)`);
	console.log(`  ratio   : node/browser = ${ratio}x`);
	console.log(`  content : ${node.response_hex_prefix === browser.response_hex_prefix ? 'IDENTICAL prefix (first 16B match)' : 'DIFFERENT prefix'}`);

	console.log('\n── error signals ───────────────────────────────────────────────────────────────────────────────');
	const node_text_errs    = node.errors.filter(e    => e.message.trim().length > 0);
	const browser_text_errs = browser.errors.filter(e => e.message.trim().length > 0);
	console.log(`  node    : ${node.errors.length} total (${node_text_errs.length} with message text)`);
	for (const e of node_text_errs)    console.log(`    [node   ] ${e.message.slice(0, 120)} | stack: ${e.stack.split('\n').slice(1, 4).join(' | ').slice(0, 300)}`);
	console.log(`  browser : ${browser.errors.length} total (${browser_text_errs.length} with message text)`);
	for (const e of browser_text_errs) console.log(`    [browser] ${e.message.slice(0, 120)}`);

	console.log('\n── encoded buffers (Sw appends, post-encrypt) ──────────────────────────────────────────────────');
	const all_regs = [...new Set([...node.buffers.map(b => b.reg), ...browser.buffers.map(b => b.reg)])].sort((a, b) => a - b);
	const node_buf_map    = new Map(node.buffers.map(b    => [b.reg, b.bytes]));
	const browser_buf_map = new Map(browser.buffers.map(b => [b.reg, b.bytes]));
	for (const reg of all_regs) {
		const n = node_buf_map.get(reg) ?? 0;
		const br = browser_buf_map.get(reg) ?? 0;
		const delta = br - n;
		const flag = n !== br ? (delta > 0 ? `  ← browser +${delta}B` : `  ← node +${Math.abs(delta)}B`) : '  ← same';
		console.log(`  buf ${String(reg).padEnd(5)} node=${n}B  browser=${br}B${flag}`);
	}

	console.log('\n── K0-stripped buffers (plaintext before K0 encryption) ────────────────────────────────────────');
	const k0_count = Math.max(node.k0_stripped.length, browser.k0_stripped.length);
	for (let i = 0; i < k0_count; i++) {
		const n  = node.k0_stripped[i];
		const br = browser.k0_stripped[i];
		if (!n && br)  { console.log(`  [${i}] node=(absent)   browser=${br.bytes.length}B`); continue; }
		if (n  && !br) { console.log(`  [${i}] node=${n.bytes.length}B  browser=(absent)`); continue; }
		if (!n && !br) continue;
		const diff = hex_diff(n!.bytes, br!.bytes);
		console.log(`  [${i}] node=${n!.bytes.length}B  browser=${br!.bytes.length}B  diff: ${diff}`);
		if (n!.bytes.length !== br!.bytes.length || n!.hex !== br!.hex) {
			console.log(`    node    hex: ${n!.hex.slice(0, 160)}`);
			console.log(`    browser hex: ${br!.hex.slice(0, 160)}`);
		}
	}

	// Show individual Sw() appends for buffers that differ (excluding the large error buf 144)
	const TRACE_REGS = [...new Set([...node.appends.map(a => a.reg), ...browser.appends.map(a => a.reg)])].filter(r => r !== 144 && node_buf_map.get(r) !== browser_buf_map.get(r)).sort((a, b) => a - b);
	if (TRACE_REGS.length) {
		console.log('\n── Sw() append trace (differing non-144 buffers) ──────────────────────────────────────────────');
		for (const reg of TRACE_REGS) {
			const na = node.appends.filter(a => a.reg === reg);
			const ba = browser.appends.filter(a => a.reg === reg);
			console.log(`  buf ${reg}  node=${na.length} appends  browser=${ba.length} appends`);
			const count = Math.max(na.length, ba.length);
			for (let i = 0; i < count; i++) {
				const n = na[i]; const b = ba[i];
				const nd = n ? `tag=${n.tag ?? '-'} data=[${n.data.map(x => x.toString(16).padStart(2,'0')).join(' ')}]` : '(absent)';
				const bd = b ? `tag=${b.tag ?? '-'} data=[${b.data.map(x => x.toString(16).padStart(2,'0')).join(' ')}]` : '(absent)';
				const mark = (!n || !b || n.tag !== b.tag || n.data.join() !== b.data.join()) ? '≠' : '=';
				console.log(`    [${i}] ${mark}  node: ${nd}`);
				console.log(`         ${mark}  browser: ${bd}`);
			}
		}
	}

	if (node.buf200_stacks?.length) {
		console.log('\n── Node buf 200 write stacks (first 4 frames each) ─────────────────────────────────────────────');
		for (let i = 0; i < node.buf200_stacks.length; i++) console.log(`  [${i}] ${node.buf200_stacks[i]}`);
	}
	const uniq_node_perf = [...new Set(node.perf_log ?? [])];
	console.log(`\n── node performance property accesses (${uniq_node_perf.length} unique, ${(node.perf_log ?? []).length} total):`);
	for (const e of uniq_node_perf.slice(0, 50)) console.log(`  ${e}`);
	const win_diag = (node as RunResult & { win_diag?: string[] }).win_diag ?? [];
	console.log(`\n── node window property accesses (unique): total=${win_diag.length}`);
	for (const e of win_diag.slice(0, 100)) console.log(`  ${e}`);
	const nav_entry_log = (node as RunResult & { nav_entry_log?: string[] }).nav_entry_log ?? [];
	console.log(`\n── nav entry property reads from getEntriesByType: ${nav_entry_log.length}`);
	for (const e of nav_entry_log) console.log(`  ${e}`);
	const uniq_perf = [...new Set(browser.perf_log ?? [])];
	console.log(`\n── browser performance property accesses (${uniq_perf.length} unique):`);
	for (const e of uniq_perf.slice(0, 30)) console.log(`  ${e}`);
	const browser_nav_log = browser.nav_entry_log ?? [];
	console.log(`\n── browser nav entry property reads: ${browser_nav_log.length}`);
	for (const e of browser_nav_log) console.log(`  ${e}`);
	const browser_mem_log = browser.mem_log ?? [];
	console.log(`\n── browser memory property reads: ${browser_mem_log.length}`);
	for (const e of browser_mem_log) console.log(`  ${e}`);
	// Find first divergence in GW call sequence
	const br_gw = browser.gw_calls ?? [];
	const nd_gw = node.gw_calls ?? [];
	let gw_first_diff = -1;
	for (let i = 0; i < Math.min(br_gw.length, nd_gw.length); i++) { if (br_gw[i] !== nd_gw[i]) { gw_first_diff = i; break; } }
	console.log(`\n── GW call comparison: browser=${br_gw.length} node=${nd_gw.length} first_diff_idx=${gw_first_diff}`);
	if (gw_first_diff >= 0) {
		const lo = Math.max(0, gw_first_diff - 2);
		const hi = Math.min(Math.max(br_gw.length, nd_gw.length), gw_first_diff + 5);
		console.log(`  browser[${lo}..${hi}]: ${br_gw.slice(lo, hi).join(',')}`);
		console.log(`  node   [${lo}..${hi}]: ${nd_gw.slice(lo, hi).join(',')}`);
	}
	const pre14 = browser.pre14_log ?? [];
	if (pre14.length > 0) {
		console.log(`\n── browser pre-gwidx=15 API accesses (what populates reg[176]/reg[493]):`);
		for (const e of pre14) console.log(`  ${e}`);
	}
	console.log(`\n── GW detail around idx 13-22 (browser)`);
	for (const d of (browser.gw_detail ?? [])) { const v = (d as {val?: unknown}).val; console.log(`  browser idx=${d.idx} dest_reg=${d.reg} src=${d.src} bytes=${d.bytes} val=${v ?? '?'}`); }
	console.log(`\n── GW node detail around idx 13-22`);
	console.log(`  (see [GW_NODE:...] log lines above)`);
	const probe = browser.probe_log ?? [];
	if (probe.length > 0) {
		console.log(`\n── browser probe window (gwidx 10-25) API accesses:`);
		for (const e of probe) console.log(`  ${e}`);
	}

	// Compare reg=144 write bytes at each GW call index
	const nd_144 = node.gw144_detail ?? [];
	const br_144 = browser.gw144_detail ?? [];
	let first_144_diff = -1;
	for (let i = 0; i < Math.min(nd_144.length, br_144.length); i++) {
		if (nd_144[i].hex !== br_144[i].hex || nd_144[i].len !== br_144[i].len) { first_144_diff = i; break; }
	}
	console.log(`\n── reg=144 write comparison: node=${nd_144.length} browser=${br_144.length} first_diff=${first_144_diff}`);
	if (first_144_diff >= 0) {
		const lo = Math.max(0, first_144_diff - 2);
		const hi = Math.min(Math.max(nd_144.length, br_144.length), first_144_diff + 5);
		for (let i = lo; i < hi; i++) {
			const n = nd_144[i]; const b = br_144[i];
			const mark = i === first_144_diff ? ' ← FIRST DIFF' : '';
			console.log(`  [${i}] gwidx=${n?.gwidx ?? '?'} node: len=${n?.len ?? '-'} hex=${n?.hex ?? '-'}${mark}`);
			console.log(`      gwidx=${b?.gwidx ?? '?'} browser: len=${b?.len ?? '-'} hex=${b?.hex ?? '-'}${mark}`);
		}
	}
	// Compare gw396 detail: show SA capture point and last few pre/post-SA writes
	const nd_396 = node.gw396_detail ?? [];
	const br_396 = browser.gw396_detail ?? [];
	const nd_sa = node.sa_gw;
	const br_sa = browser.sa_gw;
	console.log(`\n── reg=396 writes: node=${nd_396.length} browser=${br_396.length}`);
	console.log(`   node SA captured at gw_total=${nd_sa?.total} gw396_pre_sa=${nd_sa?.gw396}`);
	console.log(`   browser SA captured at gw_total=${br_sa?.total} gw396_pre_sa=${br_sa?.gw396}`);
	const nd_last5 = nd_396.slice(Math.max(0, nd_396.length - 15));
	const br_last5 = br_396.slice(Math.max(0, br_396.length - 15));
	const br_src = browser.gw396_src ?? [];
	const br_src_map = new Map(br_src.map(s => [s.gwidx, s.src]));
	console.log('   node last 5 reg=396 writes:');
	nd_last5.forEach((e, i) => console.log(`     [${nd_396.length - nd_last5.length + i}] gwidx=${e.gwidx} src=${e.src ?? '?'} hex=${e.hex}`));
	console.log('   browser last 5 reg=396 writes:');
	br_last5.forEach((e, i) => { const src = br_src_map.get(e.gwidx) ?? '?'; console.log(`     [${br_396.length - br_last5.length + i}] gwidx=${e.gwidx} src=${src} hex=${e.hex}`); });
	// buf 397 signal source comparison
	const nd_397 = node.gw397_src ?? [];
	const br_397 = browser.gw397_src ?? [];
	console.log(`\n── buf 397 signal sources: node=${nd_397.length} browser=${br_397.length}`);
	const count_397 = Math.max(nd_397.length, br_397.length);
	for (let i = 0; i < count_397; i++) {
		const n = nd_397[i]; const b = br_397[i];
		const mark = (!n || !b || n.src !== b.src || n.val !== b.val) ? '≠' : '=';
		const nd_s = n ? `gwidx=${n.gwidx} src=${n.src} val=0x${(n.val & 0xff).toString(16).padStart(2,'0')}(${n.val})` : '(absent)';
		const br_s = b ? `gwidx=${b.gwidx} src=${b.src} val=0x${(b.val & 0xff).toString(16).padStart(2,'0')}(${b.val})` : '(absent)';
		console.log(`  [${i}] ${mark}  node: ${nd_s}`);
		console.log(`       ${mark}  browser: ${br_s}`);
	}

	const br_branch = browser.gw_branch_detail ?? [];
	if (br_branch.length > 0) {
		console.log(`\n── browser GW branch detail (reg=144/175/396 at gwidx 230-280):`);
		for (const e of br_branch) console.log(`  browser gwidx=${e.gwidx} dest_reg=${e.reg} src=${e.src} bytes=${e.bytes}`);
	}
	console.log(`\n── browser Gw byte-count call log (${br_gw.length} total calls):`);
	console.log(`  ${JSON.stringify(br_gw)}`);
	const br_buf200_gw = browser.buf200_gw ?? [];
	console.log(`\n── browser buf 200 writes with Gw call index:`);
	for (const e of br_buf200_gw) console.log(`  gw=${e.gw} bytes=[${e.bytes.map(b => b.toString(16).padStart(2,'0')).join(' ')}]`);
	console.log(`\n── node Gw byte-count call log (${nd_gw.length} total calls):`);
	console.log(`  ${JSON.stringify(nd_gw)}`);
	console.log(`\n── browser performance.timeOrigin = ${browser.perf_origin}`);
	const buf = Buffer.allocUnsafe(8); buf.writeDoubleBE(browser.perf_origin ?? 0, 0);
	console.log(`   float64 BE: ${buf.toString('hex')}`);
	if (browser.chrome_log?.length) {
		console.log('\n── Browser chrome property access log ──────────────────────────────────────────────────────────');
		for (const entry of browser.chrome_log.slice(0, 50)) console.log(`  ${entry}`);
		if (browser.chrome_log.length > 50) console.log(`  ... (${browser.chrome_log.length - 50} more)`);
	}
	console.log('');
}

if (require.main === module) void main();
