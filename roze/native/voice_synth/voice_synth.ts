import type { VoiceSynth } from '@native/voice_synth/voice_synth.base';
import { define_native_module } from '@native/native_module';

// Install more voices for windows with https://github.com/gexgd0419/NaturalVoiceSAPIAdapter
const voice_synth_module = define_native_module<VoiceSynth>('voice_synth/VoiceSynth', {
	WEB: null,
	NODE: async () => (await import('./voice_synth.node.ts')).node_voice_synth,
	REACT_NATIVE: async () => (await import('./voice_synth.mobile.ts')).mobile_voice_synth,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<VoiceSynth>('voice_synth', { sync: ['set_engine'] }),
	TAURI: async () => (await import('./voice_synth.tauri.ts')).tauri_voice_synth
});

export async function load_native_voice_synth(): Promise<VoiceSynth> {
	return await voice_synth_module.load();
}

export function voice_synth(): VoiceSynth {
	return voice_synth_module.get();
}
