import type { DocumentPicker } from '@native/document_picker/document_picker.base';
import { define_native_module } from '@native/native_module';

const document_picker_module = define_native_module<DocumentPicker>('document_picker/DocumentPicker', {
	WEB: null,
	NODE: null,
	REACT_NATIVE: async () => (await import('./document_picker.mobile.ts')).mobile_document_picker,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<DocumentPicker>('document_picker', { sync: ['get_types'] }),
	TAURI: async () => (await import('./document_picker.tauri.ts')).tauri_document_picker
});

export async function load_native_document_picker(): Promise<DocumentPicker> {
	return await document_picker_module.load();
}

export function document_picker(): DocumentPicker {
	return document_picker_module.get();
}
