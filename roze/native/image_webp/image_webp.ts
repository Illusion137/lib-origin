import type { ImageWebp } from '@native/image_webp/image_webp.base';
import { define_native_module } from '@native/native_module';

const image_webp_module = define_native_module<ImageWebp>('image_webp/ImageWebp', {
	WEB: null,
	NODE: async () => (await import('./image_webp.node.ts')).node_image_webp,
	REACT_NATIVE: async () => (await import('./image_webp.mobile.ts')).mobile_image_webp,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<ImageWebp>('image_webp'),
	TAURI: async () => (await import('./image_webp.tauri.ts')).tauri_image_webp
});

export async function load_native_image_webp(): Promise<ImageWebp> {
	return await image_webp_module.load();
}

export function image_webp(): ImageWebp {
	return image_webp_module.get();
}
