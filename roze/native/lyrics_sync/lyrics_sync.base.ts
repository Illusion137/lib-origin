/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
import type { LyricsLine, ParsedLyrics, TrackAlignment, TrackVocals } from '@origin/illusi/types';
import type { LyricsAlign } from 'react-native-everything-player/lyrics';

/** Unsynced → synced lyrics: native (off the JS thread) on mobile, in the main process on Electron */
export interface LyricsSync {
	letter_line_sync: (plain: string, alignment: TrackAlignment) => Promise<ParsedLyrics | null>;
	letter_word_sync: (plain: string, alignment: TrackAlignment) => Promise<ParsedLyrics | null>;
	letter_word_sync_lines: <L extends LyricsLine>(lyrics: LyricsAlign.Lined<L>, alignment: TrackAlignment) => Promise<LyricsAlign.Lined<L> | null>;
	can_hear: (plain: string, vocals: TrackVocals) => Promise<boolean>;
	heard_line_sync: (plain: string, vocals: TrackVocals) => Promise<ParsedLyrics | null>;
	vocal_line_sync: (plain: string, vocals: TrackVocals) => Promise<ParsedLyrics | null>;
	vocal_word_sync: <L extends LyricsLine>(lyrics: LyricsAlign.Lined<L>, vocals: TrackVocals) => Promise<LyricsAlign.Lined<L> | null>;
	syllable_word_sync: <L extends LyricsLine>(lyrics: LyricsAlign.Lined<L>) => Promise<LyricsAlign.Lined<L> | null>;
}
