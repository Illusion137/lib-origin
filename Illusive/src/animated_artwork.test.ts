import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Illusi } from '@origin/illusi/illusi';
import type { AnimatedArtwork } from '@origin/illusi/types';
import type { Track } from './types';
import { Wifi } from './wifi_utils';

const { mock_files, mock_fs, pref_values, pref_listeners } = vi.hoisted(() => {
	const mock_files = new Map<string, string>();
	const mock_fs = {
		get_info: vi.fn(async (path: string) => {
			const content = mock_files.get(path);
			if (path === 'file:///docs/animated_artwork_archive/' && mock_files.has('__dir__')) {
				return { exists: true, is_directory: true, size: 0, file_modified_ms: 0 };
			}
			if (content === undefined) return { exists: false, is_directory: false, size: 0, file_modified_ms: 0 };
			return { exists: true, is_directory: false, size: content.length, file_modified_ms: 1000 };
		}),
		make_directory: vi.fn(async () => {
			mock_files.set('__dir__', '1');
		}),
		read_directory: vi.fn(async () => [] as string[]),
		read_as_string: vi.fn(async (path: string) => mock_files.get(path) ?? ''),
		write_file_as_string: vi.fn(async (path: string, data: string) => {
			mock_files.set(path, data);
		}),
		download_to_file: vi.fn(async (url: string, dest: string) => {
			mock_files.set(dest, `video:${url}`);
			return dest;
		}),
		remove: vi.fn(async (path: string) => {
			mock_files.delete(path);
		}),
		move: vi.fn(async (src: string, dest: string) => {
			const data = mock_files.get(src) ?? '';
			mock_files.delete(src);
			mock_files.set(dest, data);
		})
	};
	const pref_values = {
		animated_artwork: true,
		animated_artwork_wifi_only: false
	};
	const pref_listeners = new Set<(key: string) => void>();
	return { mock_files, mock_fs, pref_values, pref_listeners };
});

vi.mock('@native/fs/fs', () => ({
	fs: () => mock_fs,
	load_native_fs: vi.fn(async () => undefined)
}));

vi.mock('./sql/sql_fs', () => ({
	SQLfs: {
		animated_artwork_directory: (item: string) => `file:///docs/animated_artwork_archive/${item}`
	}
}));

vi.mock('./prefs', () => ({
	Prefs: {
		get_pref: (key: 'animated_artwork' | 'animated_artwork_wifi_only') => pref_values[key],
		subscribe_pref_changes: (listener: (key: string) => void) => {
			pref_listeners.add(listener);
			return () => pref_listeners.delete(listener);
		}
	}
}));

vi.mock('./wifi_utils', () => ({
	Wifi: {
		wifi_connected: vi.fn(async () => true)
	}
}));

import {
	album_id_of_track,
	is_synced_animated_artwork,
	peek_track_animated_artwork,
	resolve_track_animated_artwork,
	subscribe_track_animated_artwork
} from './animated_artwork';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const FILE_SQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.mp4';
const FILE_TL = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4';

function make_track(overrides: Partial<Track> = {}): Track {
	return {
		uid: 'track-1',
		illusi_id: 'illusi-track-1',
		title: 'Track One',
		artists: [{ name: 'Artist', uri: null }],
		album: { name: 'Album', uri: `illusi:album.${UUID_1}` },
		duration: 180,
		...overrides
	};
}

function set_pref(key: 'animated_artwork' | 'animated_artwork_wifi_only', val: boolean) {
	pref_values[key] = val;
	for (const l of pref_listeners) l(key);
}

beforeEach(() => {
	mock_files.clear();
	pref_values.animated_artwork = true;
	pref_values.animated_artwork_wifi_only = false;
	vi.clearAllMocks();
	vi.spyOn(Illusi, 'get_session').mockReturnValue({ access_token: 'tok', refresh_token: 'ref' } as Illusi.Session);
	vi.spyOn(Wifi, 'wifi_connected').mockResolvedValue(true);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('animated_artwork', () => {
	it('extracts album_id from an illusi album uri', () => {
		expect(album_id_of_track(make_track())).toBe(UUID_1);
		expect(album_id_of_track(make_track({ album: { name: 'Other', uri: 'spotify:123' } }))).toBeNull();
	});

	it('resolves animated artwork via Illusi.Albums.get, caches mp4 locally, and notifies subscribers', async () => {
		const raw: AnimatedArtwork = {
			square: { file_id: FILE_SQ, width: 1080, height: 1080 },
			tall: { file_id: FILE_TL, width: 900, height: 1200 },
			bg_color: '#112233'
		};
		const albums_get = vi.spyOn(Illusi.Albums, 'get').mockResolvedValue({
			album: { id: UUID_1, animated_artwork: raw }
		} as never);

		const track = make_track({ illusi_id: undefined });
		const updates: (ReturnType<typeof peek_track_animated_artwork>)[] = [];
		const unsub = subscribe_track_animated_artwork(track, art => updates.push(art));

		await vi.waitFor(() => {
			const last = updates.at(-1);
			expect(last?.tall?.is_local).toBe(true);
			expect(last?.square?.is_local).toBe(true);
		});

		unsub();
		expect(albums_get).toHaveBeenCalledWith(UUID_1);
		const peeked = peek_track_animated_artwork(track);
		expect(peeked).toMatchObject({
			album_id: UUID_1,
			bg_color: '#112233',
			square: { file_id: FILE_SQ, uri: `file:///docs/animated_artwork_archive/${FILE_SQ}`, is_local: true },
			tall: { file_id: FILE_TL, uri: `file:///docs/animated_artwork_archive/${FILE_TL}`, is_local: true }
		});
	});

	it('resolves via Illusi.Tracks.get when local track lacks album uri', async () => {
		const track = make_track({
			uid: 'track-no-album',
			illusi_id: 'illusi-track-2',
			album: { name: 'Unknown', uri: null }
		});
		const tracks_get = vi.spyOn(Illusi.Tracks, 'get').mockResolvedValue({
			track: { id: 'illusi-track-2' },
			album: {
				id: UUID_2,
				animated_artwork: {
					square: null,
					tall: { file_id: FILE_TL, width: 720, height: 960 },
					bg_color: '#445566'
				}
			}
		} as never);

		const resolved = await resolve_track_animated_artwork(track, { prefetch_videos: false });
		expect(tracks_get).toHaveBeenCalledWith('illusi-track-2');
		expect(album_id_of_track(track)).toBe(UUID_2);
		expect(resolved?.bg_color).toBe('#445566');
		expect(resolved?.tall?.file_id).toBe(FILE_TL);
	});

	it('respects animated_artwork and animated_artwork_wifi_only preferences', async () => {
		const albums_get = vi.spyOn(Illusi.Albums, 'get').mockResolvedValue({
			album: {
				id: '33333333-3333-4333-8333-333333333333',
				animated_artwork: { square: { file_id: FILE_SQ, width: 1080, height: 1080 }, tall: null, bg_color: null }
			}
		} as never);
		const t3 = make_track({ uid: 'track-3', illusi_id: undefined, album: { name: 'A3', uri: 'illusi:album.33333333-3333-4333-8333-333333333333' } });

		set_pref('animated_artwork', false);
		expect(await resolve_track_animated_artwork(t3)).toBeNull();
		expect(albums_get).not.toHaveBeenCalled();

		set_pref('animated_artwork', true);
		set_pref('animated_artwork_wifi_only', true);
		vi.spyOn(Wifi, 'wifi_connected').mockResolvedValue(false);
		expect(await resolve_track_animated_artwork(t3)).toBeNull();
		expect(albums_get).not.toHaveBeenCalled();

		vi.spyOn(Wifi, 'wifi_connected').mockResolvedValue(true);
		const ok = await resolve_track_animated_artwork(t3, { prefetch_videos: false });
		expect(ok?.album_id).toBe('33333333-3333-4333-8333-333333333333');
		expect(albums_get).toHaveBeenCalledTimes(1);
	});

	it('prefers the track\'s own animated artwork from the track view over its album\'s cover', async () => {
		const albums_get = vi.spyOn(Illusi.Albums, 'get');
		const FILE_OWN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc.mp4';
		const tracks_get = vi.spyOn(Illusi.Tracks, 'get').mockResolvedValue({
			id: 'illusi-own',
			animated_artwork: { file_id: FILE_OWN, width: 1920, height: 1080, duration_ms: 181_000 },
			album: { id: UUID_2, animated_artwork: { square: { file_id: FILE_SQ, width: 1080, height: 1080 }, tall: null, bg_color: null } }
		} as never);
		const track = make_track({ uid: 'track-own', illusi_id: 'illusi-own', album: { name: 'A', uri: `illusi:album.${UUID_2}` } });

		const resolved = await resolve_track_animated_artwork(track, { prefetch_videos: false });
		expect(tracks_get).toHaveBeenCalledWith('illusi-own');
		expect(albums_get).not.toHaveBeenCalled();
		// Landscape: the square slot
		expect(resolved).toMatchObject({ track_id: 'illusi-own', album_id: UUID_2, duration_ms: 181_000, tall: null, square: { file_id: FILE_OWN } });
		expect(is_synced_animated_artwork(resolved, track.duration)).toBe(true);
		expect(peek_track_animated_artwork(track)?.track_id).toBe('illusi-own');

		// Cached: no second request
		await resolve_track_animated_artwork(track, { prefetch_videos: false });
		expect(tracks_get).toHaveBeenCalledTimes(1);
	});

	it('falls back to the album\'s cover when the track has none of its own', async () => {
		vi.spyOn(Illusi.Tracks, 'get').mockResolvedValue({
			id: 'illusi-plain',
			animated_artwork: null,
			album: { id: '44444444-4444-4444-8444-444444444444', animated_artwork: { square: null, tall: { file_id: FILE_TL, width: 900, height: 1200 }, bg_color: null } }
		} as never);
		const track = make_track({ uid: 'track-plain', illusi_id: 'illusi-plain', album: { name: 'A', uri: 'illusi:album.44444444-4444-4444-8444-444444444444' } });
		const resolved = await resolve_track_animated_artwork(track, { prefetch_videos: false });
		expect(resolved).toMatchObject({ track_id: null, album_id: '44444444-4444-4444-8444-444444444444', tall: { file_id: FILE_TL } });
		expect(is_synced_animated_artwork(resolved, track.duration)).toBe(false);
	});

	it('treats a track\'s own artwork as synced only when about as long as the track', () => {
		const own = (duration_ms: number) => ({ track_id: 't', duration_ms });
		expect(is_synced_animated_artwork(own(180_000), 180)).toBe(true);
		expect(is_synced_animated_artwork(own(183_500), 180)).toBe(true);
		expect(is_synced_animated_artwork(own(184_000), 180)).toBe(false);
		expect(is_synced_animated_artwork(own(1_500), 1)).toBe(true);
		expect(is_synced_animated_artwork(own(8_000), 180)).toBe(false);
		expect(is_synced_animated_artwork({ track_id: null, duration_ms: null }, 180)).toBe(false);
		expect(is_synced_animated_artwork(own(180_000), 0)).toBe(false);
		expect(is_synced_animated_artwork(null, 180)).toBe(false);
	});
});
