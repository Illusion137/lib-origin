import { describe, expect, it } from 'vitest';
import type { ParsedLyrics, TrackVocals } from '@origin/illusi/types';
import { LyricsAlign } from 'react-native-everything-player/lyrics';

const LINES = [
	'Morning rises over silver mountains',
	'Rivers carry whispers through the valley',
	'Lanterns flicker gently in the harbor',
	'Shadows wander quietly past midnight',
	'Thunder rolling somewhere far behind us',
	'Painted windows glowing amber golden',
	'Travelers remember every highway',
	'Sparrows gather softly on the rooftops'
];

const start = (i: number) => 5_000 + i * 4_000;

function make_vocals(opts: {
	starts?: number[];
	duration_ms?: number;
	words?: TrackVocals['words']['words'];
	beats?: number[];
	speech?: number[];
	gap_after_line?: { index: number; gap_ms: number };
} = {}): TrackVocals {
	const starts = opts.starts ?? LINES.map((_, i) => start(i));
	const duration_ms = opts.duration_ms ?? (starts[starts.length - 1] + 5_000);
	const voice: number[] = [];
	for (let at = 0; at + 2_048 <= duration_ms; at += 256) {
		const sung = starts.reduce((sum, s, i) => {
			const dur = opts.gap_after_line?.index === i ? 2_500 : 2_800;
			return sum + Math.max(0, Math.min(s + dur, at + 2_048) - Math.max(s, at));
		}, 0);
		voice.push(Math.min(1, sung / 2_048 * 1.6));
	}
	const speech_voice = opts.speech ?? (() => {
		const out: number[] = [];
		for (let at = 0; at < duration_ms; at += 32) {
			const on = starts.some(s => at >= s && at <= s + 2_600);
			out.push(on ? 0.9 : 0.05);
		}
		return out;
	})();
	const default_words = LINES.flatMap((line, i) =>
		line.split(' ').map((text, k) => ({ text: ` ${text}`, start_ms: starts[i] + k * 450, end_ms: starts[i] + k * 450 + 350, probability: 0.9 })));
	return {
		track_id: 't1',
		resource_id: 'r1',
		model: 'm',
		hop_ms: 256,
		window_ms: 2_048,
		duration_ms,
		voice,
		segments: starts.map(s => ({ start_ms: s, end_ms: s + 2_800 })),
		rhythm: opts.beats ? { model: 'r', bpm: 120, confidence: 2, beats_ms: opts.beats, bpm_estimates: [120] } : null,
		words: { model: 'w', words: opts.words ?? default_words },
		speech: { model: 's', hop_ms: 32, voice: speech_voice },
		beat_grid: opts.beats ? { model: 'b', beats_ms: opts.beats, downbeats_ms: opts.beats.filter((_, i) => i % 4 === 0) } : null,
		analyzed_at: ''
	};
}

describe('LyricsAlign', () => {
	it('anchors word_sync to Whisper heard words and uses Silero speech', () => {
		const starts = LINES.map((_, i) => start(i));
		// Second word in line 0 is sung late (at +1200ms instead of +450ms)
		const custom_words = LINES.flatMap((line, i) =>
			line.split(' ').map((text, k) => {
				const offset = i === 0 && k === 1 ? 1200 : k * 450;
				return { text: ` ${text}`, start_ms: starts[i] + offset, end_ms: starts[i] + offset + 350, probability: 0.92 };
			}));
		const vocals = make_vocals({ starts, words: custom_words });
		const lined: LyricsAlign.Lined = {
			sync_type: 'LINE',
			lines: LINES.map((text, i) => ({ text, start_ms: starts[i], end_ms: starts[i] + 3_000 }))
		};

		const worded = LyricsAlign.word_sync(lined, vocals)!;
		expect(worded).not.toBeNull();
		expect(worded.sync_type).toBe('WORD');
		// Anchored to Whisper word 1 at +1200ms
		expect(worded.lines[0].segments![1].start_ms).toBe(starts[0] + 1200);
		expect(worded.lines[0].segments!.map(s => s.text).join('').trim()).toBe(LINES[0]);
	});

	it('word_sync survives a long instrumental solo between lines without failing rate checks', () => {
		// 25s instrumental gap after line 3
		const starts = LINES.map((_, i) => 5_000 + i * 4_000 + (i >= 4 ? 25_000 : 0));
		const vocals = make_vocals({ starts, duration_ms: starts[starts.length - 1] + 5_000 });
		const lined: LyricsAlign.Lined = {
			sync_type: 'LINE',
			lines: LINES.map((text, i) => ({ text, start_ms: starts[i], end_ms: null }))
		};

		const worded = LyricsAlign.word_sync(lined, vocals)!;
		expect(worded).not.toBeNull();
		expect(worded.sync_type).toBe('WORD');
		expect(worded.lines[3].segments!.at(-1)!.end_ms).toBeLessThan(starts[3] + 5_000);
		expect(worded.lines[7].segments!.map(s => s.text).join('').trim()).toBe(LINES[7]);
	});

	it('syncs plain lyrics with heard_line_sync without beats (via pulled voice/speech) and trims line ends', () => {
		const starts = LINES.map((_, i) => 5_000 + i * 6_000);
		// Sparse anchors: Whisper only hears lines 0, 2, 4, 6 (~50%), no beat grid
		const sparse_words = [0, 2, 4, 6].flatMap(i =>
			LINES[i].split(' ').map((text, k) => ({ text: ` ${text}`, start_ms: starts[i] + k * 450, end_ms: starts[i] + k * 450 + 350, probability: 0.9 })));
		const vocals = make_vocals({ starts, words: sparse_words, duration_ms: starts[7] + 6_000 });

		const res = LyricsAlign.heard_line_sync(LINES.join('\n'), vocals)!;
		expect(res).not.toBeNull();
		expect(res.lyrics.sync_type).toBe('LINE');
		res.lyrics.lines.forEach((line, i) => {
			expect(Math.abs(line.start_ms! - starts[i])).toBeLessThanOrEqual(750);
			expect(line.end_ms).not.toBeNull();
			expect(line.end_ms!).toBeLessThan(starts[i] + 4_500);
		});
	});

	it('matches numeric tokens to Whisper spelled numbers and rejects wrong-song lyrics', () => {
		const lines = ['10 miles away from home', ...LINES.slice(1)];
		const starts = lines.map((_, i) => start(i));
		const words = lines.flatMap((line, i) =>
			line.replace('10', 'ten').split(' ').map((text, k) => ({ text: ` ${text}`, start_ms: starts[i] + k * 450, end_ms: starts[i] + k * 450 + 350, probability: 0.9 })));
		const vocals = make_vocals({ starts, words });

		const anchors = LyricsAlign.anchors(LyricsAlign.sung_lines(lines.join('\n')), vocals.words!.words);
		expect(anchors.some(a => a.line === 0 && a.word === 0)).toBe(true);

		const wrong = LINES.map(() => 'completely unrelated words never sung');
		expect(LyricsAlign.heard_line_sync(wrong.join('\n'), vocals)).toBeNull();
	});

	it('supports pulled line_sync directly even on dense vocal curves', () => {
		const starts = LINES.map((_, i) => 4_000 + i * 3_200);
		const vocals = make_vocals({ starts, duration_ms: starts[7] + 4_000 });
		const synced: ParsedLyrics | null = LyricsAlign.line_sync(LINES.join('\n'), vocals, (line, ms) => Math.exp(-((ms - starts[line]) ** 2) / (2 * 700 ** 2)));
		expect(synced).not.toBeNull();
		synced!.lines.forEach((line, i) => {
			expect(Math.abs(line.start_ms! - starts[i])).toBeLessThanOrEqual(1_000);
		});
	});
});
