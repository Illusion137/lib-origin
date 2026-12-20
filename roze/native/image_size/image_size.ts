import type { ImageSize } from '@native/image_size/image_size.base';
import { define_native_module } from '@native/native_module';

const image_size_module = define_native_module<ImageSize>('image_size/ImageSize', {
	WEB: async () => (await import('./image_size.mobile.ts')).mobile_image_size_module,
	NODE: async () => (await import('./image_size.node.ts')).node_image_size_module,
	REACT_NATIVE: async () => (await import('./image_size.mobile.ts')).mobile_image_size_module,
	ELECTRON_RENDERER: async () => (await import('./image_size.mobile.ts')).mobile_image_size_module,
	TAURI: async () => (await import('./image_size.mobile.ts')).mobile_image_size_module
});

export async function load_native_image_size(): Promise<ImageSize> {
	return await image_size_module.load();
}

export function image_size(): ImageSize {
	return image_size_module.get();
}
