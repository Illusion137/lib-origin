import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';
import { YouTubeSession } from '@origin/youtube/session';
import { load_native_botguard } from '@native/botguard_solver/botguard_solver';
import { botguard_solver_config } from '@native/botguard_solver/botguard_solver.base';
import type { BotGuardWebPo, BotGuardInnerData, EnvReads } from '@native/botguard_solver/botguard_solver.base';

const REAL_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const STORE_DIR = join(__dirname, 'fingerprints');
const DYNAMIC = new Set(['timeOrigin', 'now', 'getTimezoneOffset']);

interface StoredRecord {
	interpreter_hash: string;
	content_hash: string;
	captured_at: string;
	bg_response_length: { node: number; real: number | null };
	environment_comparison: { identical: number; equivalent: number; differ: number; total: number };
	node_environment: EnvReads;
	real_environment: EnvReads;
}

interface Challenge { interpreter_url: string; program: string; global_name: string; interpreter_hash: string; }
interface NodeSide { environment: EnvReads; bg_response: string; challenge: Challenge; }

function interpreter_url_of(bg: { interpreter_url: { private_do_not_access_or_else_safe_script_wrapped_value?: string; private_do_not_access_or_else_trusted_resource_url_wrapped_value?: string } }): string {
	let url = bg.interpreter_url.private_do_not_access_or_else_safe_script_wrapped_value ?? bg.interpreter_url.private_do_not_access_or_else_trusted_resource_url_wrapped_value ?? '';
	if (url.startsWith('//')) url = `https:${url}`;
	return url;
}

// Runs the Node solver against a real challenge and returns the environment values the VM read into the
// snapshot body, the raw botguard response it produced, and the challenge needed to reproduce it in a browser.
async function node_fingerprint(): Promise<NodeSide> {
	botguard_solver_config.capture_environment = true;
	YouTubeSession.preload_cookies();
	const botguard = await YouTubeSession.get_botguard({});
	const solver = await load_native_botguard();
	const out: WebPoSignalOutput = [];
	const response = await botguard.run<BotGuardWebPo>(solver, { content_binding: () => ({ webPoSignalOutput: out }), atn_page_url: 'https://www.youtube.com', engagement_type: 'ENGAGEMENT_TYPE_UNKNOWN', ids: [] });
	const bg = response.challenge.bg_challenge;
	return {
		environment: (out as unknown as { innerData?: BotGuardInnerData }).innerData?.environment ?? {},
		bg_response: response.web_response,
		challenge: { interpreter_url: interpreter_url_of(bg), program: bg.program, global_name: bg.global_name, interpreter_hash: bg.interpreter_hash }
	};
}

// Reads the SAME keys the VM read AND produces a real botguard response, all from one stealthy Chromium on
// youtube.com. The interpreter is loaded as YouTube's own <script> (so page CSP allows it, no eval needed),
// then the same program is snapshotted exactly as BotGuardClient would, so the two response lengths line up.
async function browser_fingerprint(keys: { category: string; key: string }[], challenge: Challenge): Promise<{ reads: EnvReads; bg_response?: string; bg_error?: string }> {
	const browser = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-dev-shm-usage'] });
	const context = await browser.newContext({ locale: 'en-US', timezoneId: 'America/Phoenix', viewport: { width: 1512, height: 982 }, userAgent: REAL_UA });
	await context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
	const page = await context.newPage();
	await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
	await page.waitForTimeout(2000);

	const reads = await page.evaluate((keys: { category: string; key: string }[]) => {
		const serialize = (v: unknown): unknown => { try { return typeof v === 'function' ? '[fn]' : v && typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : v; } catch { return '[unserializable]'; } };
		const roots: Record<string, unknown> = { navigator, document, screen, performance, location, window };
		const out: Record<string, Record<string, unknown>> = {};
		for (const { category, key } of keys) {
			(out[category] = out[category] ?? {});
			let value: unknown;
			try {
				if (category === 'date' && key === 'getTimezoneOffset') value = new Date().getTimezoneOffset();
				else if (category === 'intl') value = (Intl.DateTimeFormat().resolvedOptions() as unknown as Record<string, unknown>)[key];
				else { const root = roots[category] as Record<string, unknown> | undefined; value = root ? root[key] : undefined; }
			} catch { value = '[throws]'; }
			out[category][key] = serialize(value);
		}
		return out;
	}, keys);

	let bg_response: string | undefined;
	let bg_error: string | undefined;
	try {
		// youtube.com enforces TrustedTypes CSP, which blocks injecting the interpreter <script>. Serve a
		// bare, CSP-free page on the SAME www.youtube.com origin via route interception, so the VM runs with
		// a real browser's navigator/screen and the right origin, but we can load its own script freely.
		await context.route('https://www.youtube.com/__bgcheck__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>' }));
		await page.goto('https://www.youtube.com/__bgcheck__', { waitUntil: 'domcontentloaded', timeout: 30000 });
		await page.addScriptTag({ url: challenge.interpreter_url });
		const result = await page.evaluate(async ({ program, globalName }: { program: string; globalName: string }) => {
			const vm = (globalThis as Record<string, unknown>)[globalName] as { a?: (...a: unknown[]) => unknown[] } | undefined;
			if (!vm || typeof vm.a !== 'function') return { error: 'vm unavailable' };
			let fns: { asyncSnapshotFunction?: (cb: (r: unknown) => void, args: unknown[]) => void } | undefined;
			const noop = () => { /* logger */ };
			try { vm.a(program, (async_fn: unknown, shutdown: unknown, pass_event: unknown, check_camera: unknown) => { fns = { asyncSnapshotFunction: async_fn as (cb: (r: unknown) => void, args: unknown[]) => void }; void shutdown; void pass_event; void check_camera; }, true, undefined, noop, [[], []], undefined, false, [noop, noop, noop, noop, noop]); }
			catch (e) { return { error: `load: ${(e as Error).message}` }; }
			const response = await new Promise<unknown>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('snapshot timeout')), 8000);
				const run = () => { if (!fns?.asyncSnapshotFunction) { setTimeout(run, 50); return; } fns.asyncSnapshotFunction((r: unknown) => { clearTimeout(timer); resolve(r); }, [undefined, undefined, [], undefined]); };
				run();
			}).catch((e: Error) => ({ error: e.message }));
			if (response && typeof response === 'object' && 'error' in response) return response as { error: string };
			return { response: typeof response === 'string' ? response : String(response) };
		}, { program: challenge.program, globalName: challenge.global_name });
		if ('error' in result) bg_error = result.error;
		else bg_response = result.response;
	} catch (e) { bg_error = e instanceof Error ? e.message : String(e); }

	await browser.close();
	return { reads, bg_response, bg_error };
}

function show(value: unknown): string {
	if (value === undefined) return '(absent)';
	const s = typeof value === 'string' ? value : JSON.stringify(value);
	return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

// Flattens env reads to a { "category.key": shown-value } map, dropping dynamic clocks so two captures of the
// same build line up property-for-property.
function flatten_stable(reads: EnvReads): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [category, values] of Object.entries(reads)) for (const [key, value] of Object.entries(values)) if (!DYNAMIC.has(key)) out[`${category}.${key}`] = show(value);
	return out;
}

// Prints the property-level diff between a previously stored capture and the current one: which fingerprint
// properties the VM newly probes, which it stopped probing, and which changed value.
function diff_env(prev: EnvReads, now: EnvReads, side: string): void {
	const a = flatten_stable(prev), b = flatten_stable(now);
	const added = Object.keys(b).filter(k => !(k in a));
	const removed = Object.keys(a).filter(k => !(k in b));
	const changed = Object.keys(b).filter(k => k in a && a[k] !== b[k]);
	if (added.length === 0 && removed.length === 0 && changed.length === 0) { console.log(`  ${side}: unchanged`); return; }
	for (const k of added) console.log(`  ${side} + ${k} = ${b[k]} (new)`);
	for (const k of removed) console.log(`  ${side} - ${k} (no longer read; was ${a[k]})`);
	for (const k of changed) console.log(`  ${side} ~ ${k}: ${a[k]} → ${b[k]}`);
}

// Persists this run keyed by the interpreter hash so builds can be diffed over time. The filename is the
// build identity (interpreter_hash); the record carries a content_hash of the stable fingerprint surface plus
// the full data. On a repeat of a build already on disk it prints a property-level diff against the stored
// capture (what the VM newly probes / stopped probing / reads differently) and the response-length delta —
// the signal worth watching when YouTube ships a new build.
function persist_and_diff(node: NodeSide, snapshot: Omit<StoredRecord, 'interpreter_hash' | 'content_hash' | 'captured_at'>): void {
	mkdirSync(STORE_DIR, { recursive: true });
	const safe_hash = node.challenge.interpreter_hash.replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown';
	const content_hash = createHash('sha256').update(JSON.stringify({ node: flatten_stable(snapshot.node_environment), real: flatten_stable(snapshot.real_environment) })).digest('hex').slice(0, 16);
	const file = join(STORE_DIR, `${safe_hash}.json`);
	const record: StoredRecord = { interpreter_hash: node.challenge.interpreter_hash, content_hash, captured_at: new Date().toISOString(), ...snapshot };

	console.log(`\n── store (build ${node.challenge.interpreter_hash}) ──`);
	if (existsSync(file)) {
		try {
			const prev = JSON.parse(readFileSync(file, 'utf8')) as StoredRecord;
			console.log(`  vs capture ${prev.captured_at} (content_hash ${prev.content_hash} → ${content_hash})`);
			diff_env(prev.node_environment, snapshot.node_environment, 'node');
			diff_env(prev.real_environment, snapshot.real_environment, 'real');
			console.log(`  bg_response length: node ${prev.bg_response_length.node} → ${snapshot.bg_response_length.node}, real ${prev.bg_response_length.real ?? '(n/a)'} → ${snapshot.bg_response_length.real ?? '(n/a)'}`);
		} catch { console.log('  (previous record unreadable; overwriting)'); }
	} else {
		console.log(`  first capture of this build — content_hash ${content_hash}`);
	}
	writeFileSync(file, JSON.stringify(record, null, 2));
	console.log(`  wrote ${file}`);
}

async function main(): Promise<void> {
	console.log('fetching Node solver fingerprint…');
	const node = await node_fingerprint();
	const keys = Object.entries(node.environment).flatMap(([category, values]) => Object.keys(values).map(key => ({ category, key })));
	console.log(`VM read ${keys.length} properties; interpreter ${node.challenge.interpreter_hash}`);
	console.log(`reading the same from a real browser + generating a browser botguard response…\n`);
	const browser = await browser_fingerprint(keys, node.challenge);

	const is_objectish = (v: unknown) => typeof v === 'string' && (v.startsWith('{') || v.startsWith('['));
	let match = 0, equivalent = 0, differ = 0;
	for (const category of Object.keys(node.environment)) {
		console.log(`── ${category} ──`);
		for (const key of Object.keys(node.environment[category])) {
			const n = node.environment[category][key], r = browser.reads[category]?.[key];
			let status: '✓' | '≈' | '✗';
			if (show(n) === show(r)) { status = '✓'; match++; }
			else if (DYNAMIC.has(key)) { status = '≈'; equivalent++; }
			else if (n !== undefined && r !== undefined && is_objectish(n) && is_objectish(r)) { status = '≈'; equivalent++; }
			else { status = '✗'; differ++; }
			console.log(`  ${status} ${key}`);
			console.log(`      node: ${show(n)}`);
			console.log(`      real: ${show(r)}`);
		}
	}

	const node_len = node.bg_response.length;
	const real_len = browser.bg_response?.length;
	console.log(`\n── botguard response length ──`);
	console.log(`  node: ${node_len}`);
	console.log(`  real: ${real_len ?? `(unavailable: ${browser.bg_error ?? 'unknown'})`}`);
	if (real_len !== undefined) console.log(`  delta: ${real_len - node_len} (${((Math.abs(real_len - node_len) / node_len) * 100).toFixed(1)}%)`);

	console.log(`\n✓ ${match} identical, ≈ ${equivalent} equivalent (object present / dynamic value), ✗ ${differ} genuinely differ — of ${keys.length} properties the VM reads.`);

	persist_and_diff(node, {
		bg_response_length: { node: node_len, real: real_len ?? null },
		environment_comparison: { identical: match, equivalent, differ, total: keys.length },
		node_environment: node.environment,
		real_environment: browser.reads
	});
	process.exit(0);
}

if (require.main === module) void main().catch((e: unknown) => { console.error('ERR', e instanceof Error ? e.message : e); process.exit(1); });
