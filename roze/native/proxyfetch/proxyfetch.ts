import type { ProxyFetch } from '@native/proxyfetch/proxyfetch.base';
import { define_native_module } from '@native/native_module';

const proxyfetch_module = define_native_module<ProxyFetch>('proxyfetch/ProxyFetch', {
	WEB: async () => (await import('./proxyfetch.fallback.ts')).fallback_proxyfetch,
	NODE: async () => (await import('./proxyfetch.node.ts')).node_proxyfetch,
	REACT_NATIVE: async () => (await import('./proxyfetch.mobile.ts')).mobile_proxyfetch,
	ELECTRON_RENDERER: async () => (await import('./proxyfetch.electron.ts')).electron_proxyfetch,
	TAURI: async () => (await import('./proxyfetch.tauri.ts')).tauri_proxyfetch
});

export async function load_native_proxyfetch(): Promise<ProxyFetch> {
	return await proxyfetch_module.load();
}

export function proxyfetch(): ProxyFetch {
	return proxyfetch_module.get();
}
