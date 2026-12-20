import type { MiscNative } from '@native/miscnative/miscnative.base';
import { define_native_module } from '@native/native_module';

const miscnative_module = define_native_module<MiscNative>('miscnative/MiscNative', {
	WEB: async () => (await import('./miscnative.web.ts')).web_miscnative,
	NODE: async () => (await import('./miscnative.node.ts')).node_miscnative,
	REACT_NATIVE: async () => (await import('./miscnative.mobile.ts')).mobile_miscnative,
	ELECTRON_RENDERER: async () => (await import('./miscnative.web.ts')).web_miscnative,
	TAURI: async () => (await import('./miscnative.web.ts')).web_miscnative
});

export async function load_native_miscnative(): Promise<MiscNative> {
	return await miscnative_module.load();
}

export function miscnative(): MiscNative {
	return miscnative_module.get();
}
