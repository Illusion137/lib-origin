import { LyricsSync as NativeLyricsSync } from 'react-native-everything-player';
import type { LyricsSync } from '@native/lyrics_sync/lyrics_sync.base';

export const mobile_lyrics_sync: LyricsSync = {
	letter_line_sync: async (plain, alignment) => await NativeLyricsSync.letterLineSync(plain, alignment),
	letter_word_sync: async (plain, alignment) => await NativeLyricsSync.letterWordSync(plain, alignment),
	letter_word_sync_lines: async (lyrics, alignment) => await NativeLyricsSync.letterWordSyncLines(lyrics, alignment),
	can_hear: async (plain, vocals) => NativeLyricsSync.canHear(plain, vocals),
	heard_line_sync: async (plain, vocals) => (await NativeLyricsSync.heardLineSync(plain, vocals))?.lyrics ?? null,
	vocal_line_sync: async (plain, vocals) => await NativeLyricsSync.vocalLineSync(plain, vocals),
	vocal_word_sync: async (lyrics, vocals) => await NativeLyricsSync.vocalWordSync(lyrics, vocals),
	syllable_word_sync: async lyrics => await NativeLyricsSync.syllableWordSync(lyrics)
};
