import { generror_catch } from '@common/utils/error_util';
import type { FileExtension } from '@common/types';
import type { DocumentPicker, DocumentPickerSelectedDirectory, DocumentPickerSelectedFile, DocumentPickerSaveDocumentResponse } from '@native/document_picker/document_picker.base';
import { illrusti } from '@native/tauri/tauri_bridge';

const uti_extensions: Record<string, string[]> = {
	'public.audio': ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'alac'],
	'public.movie': ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv'],
	'public.image': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'heic'],
	'com.adobe.pdf': ['pdf'],
	'org.idpf.epub-container': ['epub'],
	'public.zip-archive': ['zip'],
	'public.plain-text': ['txt']
};

function to_extensions(types: string[]): string[] {
	return types.flatMap(type => uti_extensions[type] ?? [type.replace(/^\./, '')]);
}

interface Filter {
	name: string;
	extensions: string[];
}

async function pick_files(multiple: boolean, filters: Filter[]) {
	return await illrusti<DocumentPickerSelectedFile[]>('dialog_pick_files', { multiple, filters });
}

export const tauri_document_picker: DocumentPicker = {
	save_document: async () => {
		try {
			return await illrusti<DocumentPickerSaveDocumentResponse>('dialog_save_document', {});
		} catch (e) {
			return generror_catch(e, 'Failed to save_document', 'INFO', {});
		}
	},
	pick_image: async () => {
		try {
			const [image] = await pick_files(false, [{ name: 'Images', extensions: uti_extensions['public.image'] }]);
			return image ?? null;
		} catch (e) {
			if ((e as Error).message.includes('canceled')) return null;
			return generror_catch(e, 'Failed to pick_image', 'INFO', {});
		}
	},
	pick_file: async () => {
		try {
			const [file] = await pick_files(false, []);
			return file;
		} catch (e) {
			return generror_catch(e, 'Failed to pick_file', 'INFO', {});
		}
	},
	pick_multiple_files: async (types?: string[]) => {
		try {
			const filters = types?.length ? [{ name: 'Files', extensions: to_extensions(types) }] : [];
			return await pick_files(true, filters);
		} catch (e) {
			return generror_catch(e, 'Failed to pick_multiple_files', 'INFO', {});
		}
	},
	pick_directory: async () => {
		try {
			return await illrusti<DocumentPickerSelectedDirectory>('dialog_pick_directory', {});
		} catch (e) {
			return generror_catch(e, 'Failed to pick_directory', 'INFO', {});
		}
	},
	get_types: (extensions: FileExtension[]) => to_extensions(extensions)
};
