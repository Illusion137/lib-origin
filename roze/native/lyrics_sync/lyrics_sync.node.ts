import { LetterSync, LyricsAlign } from 'react-native-everything-player/lyrics';
import type { LyricsSync } from '@native/lyrics_sync/lyrics_sync.base';

export const node_lyrics_sync: LyricsSync = {
	letter_line_sync: async (plain, alignment) => LetterSync.line_sync(plain, alignment),
	letter_word_sync: async (plain, alignment) => LetterSync.word_sync(plain, alignment),
	letter_word_sync_lines: async (lyrics, alignment) => LetterSync.word_sync_lines(lyrics, alignment),
	can_hear: async (plain, vocals) => LyricsAlign.can_hear(plain, vocals),
	heard_line_sync: async (plain, vocals) => LyricsAlign.heard_line_sync(plain, vocals)?.lyrics ?? null,
	vocal_line_sync: async (plain, vocals) => LyricsAlign.line_sync(plain, vocals),
	vocal_word_sync: async (lyrics, vocals) => LyricsAlign.word_sync(lyrics, vocals),
	syllable_word_sync: async lyrics => LyricsAlign.syllable_word_sync(lyrics)
};
