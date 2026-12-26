import { describe, expect, it } from 'vitest';
import { decode_track, encode_track } from './track_codec';
import type { UserTrackRow } from '@illusive/db/schema';

const round_trip = (track: Parameters<typeof encode_track>[0]) => decode_track({ plays: 0, last_played_at: null, deleted: false, edited_at: null, created_at: 0, modified_at: 0, sync_status: null, ...encode_track(track, { now: 0, title_is_catalog: true }) } as unknown as UserTrackRow);

describe('track codec', () => {
	it('keeps a server import\'s imported flag, which has no local imported id', () => {
		const base = { uid: 'u1', title: 'IStaySilly', artists: [{ name: 'Brentlafou', uri: null }], duration: 170 };
		expect(round_trip({ ...base, illusi_id: 'u1', imported: true }).imported).toBe(true);
		expect(round_trip(base).imported).toBeUndefined();
	});
});
