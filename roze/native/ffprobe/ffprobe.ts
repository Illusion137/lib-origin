import type { FFPROBE } from '@native/ffprobe/ffprobe.base';
import { define_native_module } from '@native/native_module';

const ffprobe_module = define_native_module<FFPROBE>('ffprobe/FFPROBE', {
	WEB: null,
	NODE: async () => (await import('./ffprobe.node.ts')).node_ffprobe,
	REACT_NATIVE: async () => (await import('./ffprobe.mobile.ts')).mobile_ffprobe,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<FFPROBE>('ffprobe'),
	TAURI: async () => (await import('./ffprobe.tauri.ts')).tauri_ffprobe
});

export async function load_native_ffprobe(): Promise<FFPROBE> {
	return await ffprobe_module.load();
}

export function ffprobe(): FFPROBE {
	return ffprobe_module.get();
}
