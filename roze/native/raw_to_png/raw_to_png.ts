import type { RawToPng } from '@native/raw_to_png/raw_to_png.base';
import { define_native_module } from '@native/native_module';

const raw_to_png_module = define_native_module<RawToPng>('raw_to_png/RawToPng', {
	WEB: async () => (await import('./raw_to_png.web.ts')).web_raw_to_png,
	NODE: async () => (await import('./raw_to_png.node.ts')).node_raw_to_png,
	REACT_NATIVE: async () => (await import('./raw_to_png.mobile.ts')).mobile_raw_to_png,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<RawToPng>('raw_to_png'),
	TAURI: async () => (await import('./raw_to_png.tauri.ts')).tauri_raw_to_png
});

export async function load_native_raw_to_png(): Promise<RawToPng> {
	return await raw_to_png_module.load();
}

export function raw_to_png_native(): RawToPng {
	return raw_to_png_module.get();
}
