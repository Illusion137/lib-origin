import type { PdfReader } from '@native/pdf_reader/pdf_reader.base';
import { define_native_module } from '@native/native_module';

const pdf_reader_module = define_native_module<PdfReader>('pdf_reader/PdfReader', {
	WEB: null,
	NODE: async () => (await import('./pdf_reader.node.ts')).node_pdf_reader,
	REACT_NATIVE: async () => (await import('./pdf_reader.mobile.ts')).mobile_pdf_reader,
	ELECTRON_RENDERER: async () => (await import('./pdf_reader.mobile.ts')).mobile_pdf_reader,
	TAURI: async () => (await import('./pdf_reader.mobile.ts')).mobile_pdf_reader
});

export async function load_native_pdf_reader(): Promise<PdfReader> {
	return await pdf_reader_module.load();
}

export function pdf_reader_native(): PdfReader {
	return pdf_reader_module.get();
}
