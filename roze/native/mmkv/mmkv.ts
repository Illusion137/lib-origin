import type { MMKVModule } from '@native/mmkv/mmkv.base';
import { define_native_module } from '@native/native_module';

const mmkv_module = define_native_module<MMKVModule>('mmkv/MMKVModule', {
	WEB: async () => (await import('./mmkv.web.ts')).web_mmkv,
	NODE: async () => (await import('./mmkv.node.ts')).node_mmkv,
	REACT_NATIVE: async () => (await import('./mmkv.mobile.ts')).mobile_mmkv,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<MMKVModule>('mmkv'),
	TAURI: async () => (await import('./mmkv.tauri.ts')).tauri_mmkv
});

export async function load_native_mmkv(): Promise<MMKVModule> {
	return await mmkv_module.load();
}

export function mmkv(): MMKVModule {
	return mmkv_module.get();
}
