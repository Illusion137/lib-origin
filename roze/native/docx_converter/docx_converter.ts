import type { DocxConverter } from '@native/docx_converter/docx_converter.base';
import { define_native_module } from '@native/native_module';

const docx_converter_module = define_native_module<DocxConverter>('docx_converter/DocxConverter', {
	WEB: async () => (await import('./docx_converter.mobile.ts')).mobile_docx_converter,
	NODE: async () => (await import('./docx_converter.node.ts')).node_docx_converter,
	REACT_NATIVE: async () => (await import('./docx_converter.mobile.ts')).mobile_docx_converter,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<DocxConverter>('docx_converter'),
	TAURI: async () => (await import('./docx_converter.mobile.ts')).mobile_docx_converter
});

export async function load_native_docx_converter(): Promise<DocxConverter> {
	return await docx_converter_module.load();
}

export function docx_converter(): DocxConverter {
	return docx_converter_module.get();
}
