import type { ImageWebp } from '@native/image_webp/image_webp.base';
import { illrusti_result } from '@native/tauri/tauri_bridge';

export const tauri_image_webp: ImageWebp = {
	to_square_webp: async (input_path, size, quality) => {
		const base64 = await illrusti_result<string>('image_to_square_webp', { input_path, size, quality }, 'to_square_webp failed', 'LOW', { input_path, size, quality });
		return typeof base64 === 'string' ? { base64 } : base64;
	}
};
