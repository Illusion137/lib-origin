import { Buffer } from 'buffer';
import type { Zip } from '@native/zip/zip.base';
import { illrusti_result } from '@native/tauri/tauri_bridge';

export const tauri_zip: Zip = {
	list_entries: async file_path => await illrusti_result<string[]>('zip_list_entries', { file_path }, 'Failed to list zip entries', 'MEDIUM', { file_path }),
	stream_entry: async (file_path, entry) => {
		const bytes = await illrusti_result<ArrayBuffer>('zip_read_entry', { file_path, entry }, 'Failed to stream zip entry', 'MEDIUM', { file_path, entry });
		return bytes instanceof ArrayBuffer ? Buffer.from(bytes) : bytes;
	},
	extract_all: async (file_path, destination_path) => await illrusti_result<boolean>('zip_extract_all', { file_path, destination_path }, 'Failed to extract zip', 'MEDIUM', { file_path, destination_path }),
	create_zip: async (source_path, destination_path) => await illrusti_result<boolean>('zip_create', { source_path, destination_path }, 'Failed to create zip', 'MEDIUM', { source_path, destination_path })
};
