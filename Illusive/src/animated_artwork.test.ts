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

		const updates: (ReturnType<typeof peek_track_animated_artwork>)[] = [];
		const unsub = subscribe_track_animated_artwork(make_track(), art => updates.push(art));

		await vi.waitFor(() => {
			const last = updates.at(-1);
			expect(last?.tall?.is_local).toBe(true);
			expect(last?.square?.is_local).toBe(true);
		});

		unsub();
		expect(albums_get).toHaveBeenCalledWith(UUID_1);
		const peeked = peek_track_animated_artwork(make_track());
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
		const t3 = make_track({ uid: 'track-3', album: { name: 'A3', uri: 'illusi:album.33333333-3333-4333-8333-333333333333' } });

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
});
