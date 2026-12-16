import type { BotGuardSolver, BotGuardInnerData } from './botguard_solver.base';
import { botguard_response_fields, botguard_solver_config, cached_interpreter, fetch_interpreter, interpreter_url_of } from './botguard_solver.base';
import * as jsdom from 'jsdom';
import { VirtualConsole, JSDOM } from 'jsdom';
import { BotGuardClient } from 'bgutils-js/botguard';
import { extract_inner_key_from_program } from './extract_inner_key.node';
import { install_env_capture } from './capture_env.node';
import { CHROME_USER_AGENT, harden_environment } from './harden_environment.node';
import { create_lock } from '@common/utils/timed_util';

function track_ytcfg_reads(ytcfg: Record<string, unknown>, reads: Set<string>): Record<string, unknown> {
	return new Proxy(ytcfg, {
		get(target, prop) { if (typeof prop === 'string') reads.add(prop); return target[prop as string]; },
		ownKeys(target) { reads.add('<enumerate>'); return Reflect.ownKeys(target); },
		getOwnPropertyDescriptor(target, prop) { if (typeof prop === 'string') reads.add(prop); return Reflect.getOwnPropertyDescriptor(target, prop); }
	});
}

type RequestInterceptor = (handler: (request: Request) => Promise<Response | undefined> | Response | undefined) => unknown;
const { requestInterceptor } = jsdom as unknown as { requestInterceptor: RequestInterceptor };

// * jsdom only reads the UA from resources.userAgent (a top-level userAgent option is ignored), and it's what subresource requests send
const resources = {
	userAgent: CHROME_USER_AGENT,
	interceptors: [
		requestInterceptor(async (request) => {
			const cached = await cached_interpreter(request.url);
			if (typeof cached !== 'string') return undefined;
			return new Response(cached, { headers: { 'Content-Type': 'text/javascript' } });
		})
	]
} as unknown as 'usable';

const with_solve_lock = create_lock();

// * BotGuard reads Date.prototype.toString() and flags a UTC/GMT zone (the default in most containers).
// * Node applies process.env.TZ at runtime, so Date and Intl both switch. This is process-wide.
const FALLBACK_TIMEZONE = 'America/New_York';
function ensure_non_utc_timezone(): void {
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	if (zone && !/^(UTC|GMT|UCT|Etc\/|Universal|Zulu|Greenwich)/i.test(zone)) return;
	process.env.TZ = FALLBACK_TIMEZONE;
}

export const node_botguard_solver: BotGuardSolver = {
	preload: async () => {
		const dom = new JSDOM('<!DOCTYPE html><html><head><script>0</script></head><body></body></html>', { url: 'https://www.youtube.com', runScripts: 'dangerously' });
		dom.window.close();
	},
	solve: (botguard_challenge, binding) => {
		ensure_non_utc_timezone();
		return with_solve_lock(async () => {
			const bg_src = interpreter_url_of(botguard_challenge);
			const interpreter_request = fetch_interpreter(bg_src);
			const virtual_console = new VirtualConsole();
			const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>', { url: 'https://www.youtube.com', referrer: 'https://www.youtube.com/', resources, runScripts: 'dangerously', virtualConsole: virtual_console });

			const diagnostics = botguard_solver_config.deep_diagnostics && 'webPoSignalOutput' in binding;
			const ytcfg_reads = new Set<string>();
			if (botguard_challenge.ytcfg) dom.window.yt = { config_: diagnostics ? track_ytcfg_reads(botguard_challenge.ytcfg, ytcfg_reads) : botguard_challenge.ytcfg };

			Object.assign(globalThis, { ...(botguard_challenge.ytcfg ? { yt: dom.window.yt } : {}), window: dom.window, document: dom.window.document, location: dom.window.location, origin: dom.window.origin });
			for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) {
				(globalThis as Record<string, unknown>)[k] = (dom.window[k] as (...a: unknown[]) => unknown).bind(dom.window);
			}

			Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null, writable: true });

			const bg_script = dom.window.document.createElement('script');
			if (bg_src && !bg_src.startsWith('data:')) bg_script.src = bg_src;
			dom.window.document.head.appendChild(bg_script);

			harden_environment(globalThis);

			const g = globalThis as Record<string, unknown>;
			for (const key of Object.getOwnPropertyNames(dom.window)) {
				if (key in g || !/^[A-Z]/.test(key)) continue;
				try {
					const val = (dom.window as unknown as Record<string, unknown>)[key];
					if (typeof val === 'function') Object.defineProperty(g, key, { value: val, configurable: true, writable: true });
				} catch { /* some dom.window props throw on get */ }
			}

			if (dom.window.document.readyState !== 'complete') {
				await new Promise<void>(resolve => dom.window.addEventListener('load', () => resolve(), { once: true }));
			}

			const interpreter_javascript = await interpreter_request;
			if (typeof interpreter_javascript !== 'string') throw interpreter_javascript.error;

			const env_capture = diagnostics && botguard_solver_config.capture_environment ? install_env_capture(globalThis) : undefined;
			try {
				// eslint-disable-next-line @typescript-eslint/no-implied-eval
				new Function(interpreter_javascript)();

				const botguard = await BotGuardClient.create({ program: botguard_challenge.program, globalName: botguard_challenge.global_name, globalObject: globalThis });

				const botguard_response = 'webPoSignalOutput' in binding
					? await botguard.snapshot({ contentBinding: binding.contentBinding, webPoSignalOutput: binding.webPoSignalOutput })
					: await botguard.snapshot({ contentBinding: binding });
				if (diagnostics && 'webPoSignalOutput' in binding) {
					const inner_data: BotGuardInnerData = { response: botguard_response_fields(botguard_response), ytcfg_reads: [...ytcfg_reads] };
					if (env_capture) inner_data.environment = env_capture.reads;
					(binding.webPoSignalOutput as unknown as { innerData?: BotGuardInnerData }).innerData = inner_data;
				}
				return botguard_response;
			} finally {
				env_capture?.restore();
			}
		});
	},
	extract_inner_key: botguard_challenge => with_solve_lock(async () => {
		const interpreter_javascript = await fetch_interpreter(interpreter_url_of(botguard_challenge));
		if (typeof interpreter_javascript !== 'string') return undefined;
		return await extract_inner_key_from_program(botguard_challenge.program, botguard_challenge.global_name, interpreter_javascript);
	})
};
