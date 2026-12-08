import type { BotGuardSolver, BotGuardInnerData } from './botguard_solver.base';
import { botguard_response_fields, botguard_solver_config } from './botguard_solver.base';
import { VirtualConsole, JSDOM } from 'jsdom';
import { BotGuardClient } from 'bgutils-js/botguard';
import { extract_inner_key_from_program } from './extract_inner_key.node';
import { install_env_capture } from './capture_env.node';
import { CHROME_USER_AGENT, harden_environment } from './harden_environment.node';

function interpreter_url_of(botguard_challenge: Parameters<NonNullable<BotGuardSolver['extract_inner_key']>>[0]): string {
	let url = botguard_challenge.interpreter_url.private_do_not_access_or_else_safe_script_wrapped_value ?? botguard_challenge.interpreter_url.private_do_not_access_or_else_trusted_resource_url_wrapped_value ?? '';
	if (url.startsWith('//')) url = `https:${url}`;
	return url;
}

function track_ytcfg_reads(ytcfg: Record<string, unknown>, reads: Set<string>): Record<string, unknown> {
	return new Proxy(ytcfg, {
		get(target, prop) { if (typeof prop === 'string') reads.add(prop); return target[prop as string]; },
		ownKeys(target) { reads.add('<enumerate>'); return Reflect.ownKeys(target); },
		getOwnPropertyDescriptor(target, prop) { if (typeof prop === 'string') reads.add(prop); return Reflect.getOwnPropertyDescriptor(target, prop); }
	});
}

let solve_lock: Promise<void> = Promise.resolve();

export const node_botguard_solver: BotGuardSolver = {
	solve: (botguard_challenge, binding) => {
		const run = solve_lock.then(async () => {
			const virtual_console = new VirtualConsole();
			const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>', { url: 'https://www.youtube.com', referrer: 'https://www.youtube.com/', userAgent: CHROME_USER_AGENT, resources: 'usable', runScripts: 'dangerously', virtualConsole: virtual_console });

			const ytcfg_reads = new Set<string>();
			if (botguard_challenge.ytcfg) dom.window.yt = { config_: track_ytcfg_reads(botguard_challenge.ytcfg, ytcfg_reads) };

			Object.assign(globalThis, { ...(botguard_challenge.ytcfg ? { yt: dom.window.yt } : {}), window: dom.window, document: dom.window.document, location: dom.window.location, origin: dom.window.origin });
			for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) {
				(globalThis as Record<string, unknown>)[k] = (dom.window[k] as (...a: unknown[]) => unknown).bind(dom.window);
			}

			if (!('navigator' in globalThis)) {
				Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
			}

			Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null, writable: true });

			const bg_script = dom.window.document.createElement('script');
			const bg_src = interpreter_url_of(botguard_challenge);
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

			const interpreter_javascript = await fetch(interpreter_url_of(botguard_challenge)).then(response => response.text());

			const env_capture = botguard_solver_config.capture_environment && 'webPoSignalOutput' in binding ? install_env_capture(globalThis) : undefined;
			try {
				// eslint-disable-next-line @typescript-eslint/no-implied-eval
				new Function(interpreter_javascript)();

				const botguard = await BotGuardClient.create({ program: botguard_challenge.program, globalName: botguard_challenge.global_name, globalObject: globalThis });

				const botguard_response = 'webPoSignalOutput' in binding
					? await botguard.snapshot(binding)
					: await botguard.snapshot({ contentBinding: binding });
				if ('webPoSignalOutput' in binding) {
					const inner_data: BotGuardInnerData = { response: botguard_response_fields(botguard_response), ytcfg_reads: [...ytcfg_reads] };
					if (env_capture) inner_data.environment = env_capture.reads;
					(binding.webPoSignalOutput as unknown as { innerData?: BotGuardInnerData }).innerData = inner_data;
				}
				return botguard_response;
			} finally {
				env_capture?.restore();
			}
		});
		solve_lock = run.then(() => undefined, () => undefined);
		return run;
	},
	extract_inner_key: async (botguard_challenge) => {
		const interpreter_javascript = await fetch(interpreter_url_of(botguard_challenge)).then(response => response.text()).catch(() => undefined);
		if (interpreter_javascript === undefined) return undefined;
		return await extract_inner_key_from_program(botguard_challenge.program, botguard_challenge.global_name, interpreter_javascript);
	}
};
