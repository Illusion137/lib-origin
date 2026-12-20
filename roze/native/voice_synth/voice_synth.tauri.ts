import { VoiceSynthConstants } from '@native/voice_synth/voice_synth_constants';
import type { VoiceBank, VoiceSynth } from '@native/voice_synth/voice_synth.base';
import { illrusti, illrusti_result, TauriChannel } from '@native/tauri/tauri_bridge';

export const tauri_voice_synth: VoiceSynth = {
	get_voices: async () => {
		try {
			const voices = await illrusti<string[]>('tts_get_voices');
			return voices.map((voice): VoiceBank => ({ id: voice, language: 'en', name: voice, quality: '', installed: true }));
		} catch (_) {
			return [];
		}
	},
	speak: async (text, opts) => await illrusti_result<number>('tts_speak', {
		text,
		voice: opts.voice_bank?.id,
		rate: opts.rate ?? VoiceSynthConstants.default_node_speach_rate
	}, 'Failed to speak tts', 'CRITICAL', { voice: opts.voice_bank?.id }),
	speak_export: async (texts, opts) => await illrusti_result<number>('tts_export', {
		texts,
		voice: opts.voice_bank?.id,
		rate: opts.rate ?? VoiceSynthConstants.default_node_speach_rate,
		on_progress: new TauriChannel<string>(export_path => opts.on_data?.(export_path, export_path))
	}, 'Failed to export tts', 'CRITICAL', { count: texts.length }),
	set_engine: () => undefined
};
