import type { FileInfo, FileSystem, ResumableDownloadOpts } from '@native/fs/fs.base';
import { illrusti, illrusti_result, TauriChannel } from '@native/tauri/tauri_bridge';
import { gen_uuid } from '@common/utils/util';

interface DownloadProgress {
	written: number;
	total: number;
}

const header_list = (headers?: Record<string, string>) => Object.entries(headers ?? {});

async function download(id: string | undefined, uri: string, to_path: string | undefined, headers: Record<string, string> | undefined, resume_data: string | undefined, on_progress?: (written: number, total: number) => void) {
	return await illrusti_result<string>('download_start', {
		id,
		uri,
		to_path,
		headers: header_list(headers),
		resume_data,
		on_progress: new TauriChannel<DownloadProgress>(progress => on_progress?.(progress.written, progress.total))
	}, 'Failed to download_to_file', 'MEDIUM', { uri, to_path });
}

export const tauri_fs: FileSystem = {
	temp_directory: async (...paths) => await illrusti<string>('fs_temp_directory', { paths }),
	document_directory: async (...paths) => await illrusti<string>('fs_document_directory', { paths }),
	read_as_string: async (path, opts) => await illrusti_result<string>('fs_read_string', { path, encoding: opts.encoding }, 'Failed to read file as string', 'MEDIUM', { path, opts }),
	read_as_buffer: async path => await illrusti_result<ArrayBuffer>('fs_read_buffer', { path }, 'Failed to read file as buffer', 'MEDIUM', { path }),
	file_blob: async (path, type) => new Blob([await illrusti<ArrayBuffer>('fs_read_buffer', { path })], { type }),
	read_as_buffer_range: async (path, position, length) => {
		const buffer = await illrusti_result<ArrayBuffer>('fs_read_range', { path, position, length }, 'Failed to read file range', 'MEDIUM', { path, position, length });
		return buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
	},
	read_directory: async path => await illrusti_result<string[]>('fs_read_directory', { path }, 'Failed to read directory', 'MEDIUM', { path }),
	get_info: async path => await illrusti<FileInfo>('fs_get_info', { path }),
	write_file_as_string: async (path, contents, opts) => {
		const result = await illrusti_result<null>('fs_write_string', { path, contents, encoding: opts.encoding }, 'Failed to write file', 'MEDIUM', { path, opts, contents: contents.slice(0, 50) });
		return result === null ? undefined : result;
	},
	move: async (from_path, to_path, opts) => await illrusti_result('fs_move', { from_path, to_path, no_overwrite: opts.no_overwrite }, 'Failed to move file/directory', 'MEDIUM', { from_path, to_path, opts }),
	copy: async (from_path, to_path, opts) => await illrusti_result('fs_copy', { from_path, to_path, no_overwrite: opts.no_overwrite }, 'Failed to copy file/directory', 'MEDIUM', { from_path, to_path, opts }),
	make_directory: async path => await illrusti_result('fs_make_directory', { path }, 'Failed to make directory', 'MEDIUM', { path }),
	remove: async path => await illrusti_result('fs_remove', { path }, 'Failed to remove file/directory', 'MEDIUM', { path }),
	remove_dir: async path => await illrusti_result('fs_remove_dir', { path }, 'Failed to remove file/directory', 'MEDIUM', { path }),
	download_to_file: async (uri, to_path, headers) => await download(undefined, uri, to_path, headers, undefined),
	download_resumable: (opts: ResumableDownloadOpts) => {
		const id = gen_uuid();
		let resume_data = opts.resume_data;
		return {
			start: async () => await download(id, opts.uri, opts.to_path, opts.headers, resume_data, opts.on_progress),
			pause: async () => (resume_data = (await illrusti<string | null>('download_pause', { id, to_path: opts.to_path })) ?? undefined),
			savable: () => ({ url: opts.uri, to_path: opts.to_path, headers: opts.headers, resume_data })
		};
	}
};
