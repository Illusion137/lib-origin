import type { PromiseResult } from '@common/types';
import { generror_catch } from '@common/utils/error_util';
import { SharePlay, SharePlayRole, SharePlayStatus, type Track as EPTrack } from 'react-native-everything-player';

export function shareplay_active(): boolean {
	const { status } = SharePlay.getSnapshot();
	return status === SharePlayStatus.Hosting || status === SharePlayStatus.Joined;
}

export function shareplay_guest(): boolean {
	const { role, status } = SharePlay.getSnapshot();
	return role === SharePlayRole.Guest && status === SharePlayStatus.Joined;
}

export async function shareplay_add(tracks: EPTrack[], insert_before_index?: number): PromiseResult<void> {
	return SharePlay.addToQueue(tracks, insert_before_index).catch((error: unknown) => generror_catch(error, 'SharePlay: failed to add to the shared queue', 'LOW'));
}
