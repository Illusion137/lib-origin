import { beforeEach, describe, expect, it, vi } from 'vitest';
import { illusi_search, illusi_search_continuation } from './search';

const api = vi.hoisted(() => ({ search: vi.fn() }));

vi.mock('@origin/index', () => ({}));
vi.mock('./parsers/apple_music_parser', () => ({}));
vi.mock('./parsers/soundcloud_parser', () => ({}));
vi.mock('./parsers/youtube_music_parser', () => ({}));
vi.mock('./parsers/youtube_parser', () => ({}));
vi.mock('./parsers/spotify_parser', () => ({}));
vi.mock('./parsers/track_parser', () => ({}));
vi.mock('./parsers/audiomack_parser', () => ({}));
vi.mock('./parsers/deezer_parser', () => ({}));
vi.mock('./parsers/pandora_parser', () => ({}));
vi.mock('./parsers/tidal_parser', () => ({}));
vi.mock('./illusive_utils', () => ({}));
vi.mock('./prefs', () => ({ Prefs: { get_pref: () => '' } }));
vi.mock('./globals', () => ({ GLOBALS: { global_var: { sql_tracks: [] } } }));
vi.mock('./db/sync/illusi_account', () => ({ IllusiAccount: { is_logged_in: () => true } }));
vi.mock('./illusi_views', () => ({
	IllusiViews: {
		track: (t: { id: string }) => ({ uid: t.id }),
		album: (a: { id: string }) => ({ title: { name: a.id, uri: `illusi:album:${a.id}` } }),
		artist: (a: { id: string }) => ({ name: { name: a.id, uri: `illusi:artist:${a.id}` } }),
		playlist: (p: { id: string }) => ({ title: { name: p.id, uri: `illusi:playlist:${p.id}` } }),
		prefer_local: <T>(tracks: T[]) => tracks
	}
}));
vi.mock('@origin/illusi/illusi', () => ({
	Illusi: { is_error: (result: unknown) => typeof result === 'object' && result !== null && 'error' in result, search: api.search }
}));

const page = (ids: string[], next_cursor: string | null = null) => ({ items: ids.map(id => ({ id })), next_cursor });

beforeEach(() => {
	api.search.mockReset();
});

describe('illusi search continuations', () => {
	it('keeps a cursor for each section with more results, and pages only those sections', async () => {
		api.search.mockResolvedValueOnce({ tracks: page(['t1'], 'tc1'), albums: page(['a1']), artists: page(['r1'], 'rc1'), playlists: page([]) });
		const first = await illusi_search('skatez', { limit: 20 });
		expect(first.tracks).toEqual([{ uid: 't1' }]);
		expect(first.continuation).toEqual({ query: 'skatez', limit: 20, cursors: { track: 'tc1', artist: 'rc1' } });

		api.search.mockImplementation(async (_q: string, opts: { types: string[]; cursor: string }) => (opts.types[0] === 'track'
			? { tracks: page(['t2'], 'tc2') }
			: { artists: page(['r2']) }));
		const second = await illusi_search_continuation(first.continuation as Parameters<typeof illusi_search_continuation>[0]);
		expect(api.search).toHaveBeenCalledWith('skatez', { types: ['track'], cursor: 'tc1', limit: 20 });
		expect(api.search).toHaveBeenCalledWith('skatez', { types: ['artist'], cursor: 'rc1', limit: 20 });
		expect(second.tracks).toEqual([{ uid: 't2' }]);
		expect(second.artists).toEqual([{ name: { name: 'r2', uri: 'illusi:artist:r2' } }]);
		expect(second.continuation).toEqual({ query: 'skatez', limit: 20, cursors: { track: 'tc2' } });

		api.search.mockResolvedValueOnce({ tracks: page(['t3']) });
		const last = await illusi_search_continuation(second.continuation as Parameters<typeof illusi_search_continuation>[0]);
		expect(last.tracks).toEqual([{ uid: 't3' }]);
		expect(last.continuation).toBeNull();
	});

	it('a section whose page fails stops paging, the others carry on', async () => {
		api.search.mockImplementation(async (_q: string, opts: { types: string[] }) => (opts.types[0] === 'track' ? { error: new Error('503') } : { albums: page(['a2'], 'ac2') }));
		const next = await illusi_search_continuation({ query: 'q', limit: 10, cursors: { track: 'tc', album: 'ac' } });
		expect(next.albums).toHaveLength(1);
		expect(next.continuation).toEqual({ query: 'q', limit: 10, cursors: { album: 'ac2' } });

		api.search.mockResolvedValue({ error: new Error('503') });
		const failed = await illusi_search_continuation({ query: 'q', limit: 10, cursors: { track: 'tc' } });
		expect(failed.error).toBeDefined();
		expect(failed.continuation).toBeNull();
	});
});
