import type { RawToPng } from '@native/raw_to_png/raw_to_png.base';
import { Buffer } from 'buffer';

function to_rgba(data: Uint8Array, width: number, height: number, channels: number): Uint8ClampedArray<ArrayBuffer> {
	const rgba = new Uint8ClampedArray(width * height * 4);
	for (let i = 0, j = 0; i < width * height; i++, j += channels) {
		const o = i * 4;
		if (channels <= 2) {
			rgba[o] = rgba[o + 1] = rgba[o + 2] = data[j];
			rgba[o + 3] = channels === 2 ? data[j + 1] : 255;
		} else {
			rgba[o] = data[j];
			rgba[o + 1] = data[j + 1];
			rgba[o + 2] = data[j + 2];
			rgba[o + 3] = channels === 4 ? data[j + 3] : 255;
		}
	}
	return rgba;
}

export const web_raw_to_png: RawToPng = {
	raw_to_png: async (data: Uint8Array, width: number, height: number, channels: number): Promise<Buffer> => {
		const canvas = new OffscreenCanvas(width, height);
		canvas.getContext('2d')!.putImageData(new ImageData(to_rgba(data, width, height, channels), width, height), 0, 0);
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		return Buffer.from(await blob.arrayBuffer());
	},
	decode_to_raw: async (encoded: Uint8Array) => {
		const bitmap = await createImageBitmap(new Blob([new Uint8Array(encoded)]));
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const context = canvas.getContext('2d')!;
		context.drawImage(bitmap, 0, 0);
		bitmap.close();
		const image_data = context.getImageData(0, 0, canvas.width, canvas.height);
		return { data: new Uint8Array(image_data.data.buffer), width: canvas.width, height: canvas.height, channels: 4 };
	}
};
