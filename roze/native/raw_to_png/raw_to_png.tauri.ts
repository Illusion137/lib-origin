import { Buffer } from 'buffer';
import type { RawToPng } from '@native/raw_to_png/raw_to_png.base';
import { illrusti, raw_body } from '@native/tauri/tauri_bridge';

export const tauri_raw_to_png: RawToPng = {
	raw_to_png: async (data, width, height, channels) => {
		const png = await illrusti<ArrayBuffer>('image_raw_to_png', raw_body(data), { 'x-width': String(width), 'x-height': String(height), 'x-channels': String(channels) });
		return Buffer.from(png);
	},
	decode_to_raw: async (encoded) => {
		const framed = await illrusti<ArrayBuffer>('image_decode_to_raw', raw_body(encoded));
		const header = new DataView(framed, 0, 12);
		return {
			data: new Uint8Array(framed, 12),
			width: header.getUint32(0, true),
			height: header.getUint32(4, true),
			channels: header.getUint32(8, true)
		};
	}
};
