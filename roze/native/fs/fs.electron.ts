import type { FileSystem } from '@native/fs/fs.base';
import { load_electron_native } from '@native/electron/electron_renderer';

export async function create_electron_fs(): Promise<FileSystem> {
	return await load_electron_native<FileSystem>('fs', {
		sync: ['download_resumable'],
		overrides: remote => ({
			file_blob: async (path, type) => {
				const buffer = await remote.read_as_buffer(path);
				if ('error' in buffer) throw buffer.error;
				return new Blob([buffer], { type });
			},
			download_resumable: (opts) => {
				const download = remote.download_resumable(opts);
				let resume_data = opts.resume_data;
				return {
					start: download.start,
					pause: async () => (resume_data = await download.pause()),
					savable: () => ({ url: opts.uri, to_path: opts.to_path, headers: opts.headers, resume_data })
				};
			}
		})
	});
}
