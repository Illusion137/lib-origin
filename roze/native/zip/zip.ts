import type { Zip } from '@native/zip/zip.base';
import { define_native_module } from '@native/native_module';

const zip_module = define_native_module<Zip>('zip/Zip', {
	WEB: null,
	NODE: async () => (await import('./zip.node.ts')).node_zip,
	REACT_NATIVE: async () => (await import('./zip.mobile.ts')).mobile_zip,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<Zip>('zip'),
	TAURI: async () => (await import('./zip.tauri.ts')).tauri_zip
});

export async function load_native_zip(): Promise<Zip> {
	return await zip_module.load();
}

export function zip(): Zip {
	return zip_module.get();
}
