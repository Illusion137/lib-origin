import type { BotGuardSolver } from './botguard_solver.base';
import { BotGuardClient } from 'bgutils-js/botguard';

function load_script(url: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const script = document.createElement('script');
		script.src = url;
		script.async = true;
		script.onload = () => {
			script.remove();
			resolve();
		};
		script.onerror = () => {
			script.remove();
			reject(new Error(`Failed to load BotGuard interpreter from ${url}`));
		};
		document.head.appendChild(script);
	});
}

export const web_botguard_solver: BotGuardSolver = {
	solve: async (botguard_challenge, binding) => {
		if (botguard_challenge.ytcfg) {
			const global_yt = (globalThis as { yt?: Record<string, unknown> }).yt;
			Object.assign(globalThis, { yt: { ...global_yt, config_: botguard_challenge.ytcfg } });
		}

		let interpreter_url = botguard_challenge.interpreter_url.private_do_not_access_or_else_safe_script_wrapped_value ?? botguard_challenge.interpreter_url.private_do_not_access_or_else_trusted_resource_url_wrapped_value ?? '';

		if (interpreter_url.startsWith('//')) interpreter_url = `https:${interpreter_url}`;

		await load_script(interpreter_url);

		const botguard = await BotGuardClient.create({ program: botguard_challenge.program, globalName: botguard_challenge.global_name, globalObject: globalThis });

		const botguard_response = 'webPoSignalOutput' in binding
			? await botguard.snapshot(binding)
			: await botguard.snapshot({ contentBinding: binding });
		return botguard_response;
	}
};
