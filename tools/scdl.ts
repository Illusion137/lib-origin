import 'dotenv/config';
import { TimeLog } from "@common/time_log";
import { red, green } from "colors";
import path from 'path';
import { SoundCloudDL } from "@origin/soundcloud/scdl";
import { load_native_ffmpeg, ffmpeg } from "@native/ffmpeg/ffmpeg";
import { gen_uuid } from "@common/utils/util";

const is_win = process.platform === "win32";
const output_folder = is_win ? "C:/Users/raygo/Music/ytdl/" : "/Users/illusion/ytdl_out/";
const url = process.argv[2];

async function ytdl_main__() {
    if (url === undefined) {
        console.error(red("NO URL SPECIFIED"));
        return;
    }
    await load_native_ffmpeg();

    const soundcloud_url = await TimeLog.log_fn_async(
        green("RESOLVED SoundCloud URL"),
        async () => await SoundCloudDL.get_download_info_from_permalink(url)
    );
    if (typeof soundcloud_url === 'object') {
        console.error(red("FAILED TO RESOLVE SoundCloud URL"), soundcloud_url.error);
        return;
    }

    const title = url.replace(/[^a-zA-Z0-9]/g, '_');
    const output_path = path.join(output_folder, `${gen_uuid()}_${title}.m4a`);

    console.log(green("DOWNLOADING..."));
    const result = await ffmpeg().execute_args([
        '-y',
        '-i', soundcloud_url,
        '-vn',
        '-c:a', 'aac',
        '-b:a', '128k',
        output_path,
    ]);

    const retcode = await result.retcode;
    if (retcode !== 0) {
        const logs = await result.logs();
        console.error(red(`FFMPEG failed (${retcode}):\n${logs}`));
        return;
    }
    console.log(green(`Saved to: ${output_path}`));
}

TimeLog.log_fn_async(
    green("FINISHED DOWNLOADING MEDIA"),
    async () => await ytdl_main__().catch(console.error)
).catch(console.error);
