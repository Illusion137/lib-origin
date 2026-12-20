import type { BotGuardSolver } from '@native/botguard_solver/botguard_solver.base.ts';
import { define_native_module } from '@native/native_module';

const botguard_solver_module = define_native_module<BotGuardSolver>('botguard_solver/BotGuardSolver', {
	WEB: async () => (await import('./botguard_solver.web.ts')).web_botguard_solver,
	NODE: async () => (await import('./botguard_solver.node.ts')).node_botguard_solver,
	REACT_NATIVE: async () => (await import('./botguard_solver.mobile.ts')).mobile_botguard_solver,
	ELECTRON_RENDERER: async () => (await import('./botguard_solver.web.ts')).web_botguard_solver,
	TAURI: async () => (await import('./botguard_solver.web.ts')).web_botguard_solver
});

export async function load_native_botguard(): Promise<BotGuardSolver> {
	return await botguard_solver_module.load();
}

export async function preload_native_botguard(): Promise<void> {
	const solver = await botguard_solver_module.load();
	await solver?.preload?.();
}

export function botguard_solver(): BotGuardSolver {
	return botguard_solver_module.get();
}
