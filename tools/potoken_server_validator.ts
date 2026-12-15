import 'dotenv/config';
import express from 'express';
import { TimeLog } from "@common/time_log";
import { red, green, yellow } from "colors";
import { SabrStream } from "googlevideo/sabr-stream";
import { EnabledTrackTypes } from "googlevideo/utils";
import { YouTubeDL } from "@origin/youtube/youtube_dl";
import { PoTokenInspect } from "@origin/youtube/potoken_inspect";
import { WebPoCodec } from "@origin/youtube/webpo_codec";
import { milliseconds_of } from "@common/utils/util";

const app = express();
app.use(express.json());
const port = 3000;

const PROBE_TIMEOUT_MS = milliseconds_of({ seconds: 5 });
const PROBE_MAX_BYTES = 256 * 1024;
interface ValidateBody { po_token: string }

async function probe(video_id: string, po_token: string): Promise<number | undefined> {
    const sabr_params = await TimeLog.log_fn_async(
        green("RESOLVED SABR URL"),
        async () => await YouTubeDL.resolve_sabr_info(video_id)
    );
    if ("error" in sabr_params) {
        console.error(red("FAILED TO RESOLVE SABR URL"), sabr_params.error);
        return undefined;
    }

    const sabrFormats = sabr_params.formats;
    const audioFormats = sabrFormats.filter(format => format.mimeType?.startsWith("audio/"));
    const videoFormats = sabrFormats.filter(format => format.mimeType?.startsWith("video/"));
    console.log(green(`Formats count: ${sabrFormats.length}`));
    console.log(green(`Audio formats: ${audioFormats.length}, Video formats: ${videoFormats.length}`));
    if (audioFormats.length > 0) {
        console.log(green(`Sample audio format: itag=${audioFormats[0].itag} mimeType=${audioFormats[0].mimeType} audioQuality=${audioFormats[0].audioQuality}`));
    } else if (sabrFormats.length > 0) {
        console.log(red(`First format sample: ${JSON.stringify(sabrFormats[0])}`));
    }
    console.log(green(`SABR URL: ${sabr_params.serverAbrStreamingUrl.substring(0, 80)}...`));
    console.log(green(`FEXP: ${new URL(sabr_params.serverAbrStreamingUrl).searchParams.get("fexp")}`));
    console.log(green(`Ustreamer config length: ${sabr_params.videoPlaybackUstreamerConfig.length}`));
    console.log(green(`ClientInfo: clientName=${sabr_params.clientInfo?.clientName} version=${sabr_params.clientInfo?.clientVersion}`));
    console.log(green(`Cookie present: ${!!sabr_params.cookie}`));

    const sabr_stream = new SabrStream({ ...sabr_params, poToken: po_token, callbacks: { ...sabr_params.callbacks, onMintPoToken: undefined } });
    return await new Promise<number | undefined>(resolve => {
        let finished = false;
        const finish = (status?: number) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            sabr_stream.abort();
            resolve(status);
        };
        const timer = setTimeout(() => {
            if (!finished) console.log(yellow(`[probe ${video_id}] timed out after ${PROBE_TIMEOUT_MS}ms`));
            finish(undefined);
        }, PROBE_TIMEOUT_MS);
        sabr_stream.on('streamProtectionStatusUpdate', (sps: { status?: number }) => {
            console.log((sps.status === 1 ? green : red)(`[probe ${video_id}] StreamProtectionStatus: ${sps.status ?? "none"}`));
            finish(sps.status);
        });

        (async () => {
            const { audioStream } = await sabr_stream.start({
                isPostLiveDvr: false,
                enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
                audioFormat: formats => formats
                    .filter(format => format.mimeType?.startsWith('audio/'))
                    .sort((a, b) => a.bitrate - b.bitrate)[0]
            });
            const reader = audioStream.getReader();
            console.log(green(`[probe ${video_id}] stream started, waiting for status`));
            let received = 0;
            while (!finished && received < PROBE_MAX_BYTES) {
                const { done, value } = await reader.read();
                if (done) break;
                received += value.byteLength;
            }
        })()
            .catch((error: unknown) => { if (!finished) console.error(`[probe ${video_id}]`, error instanceof Error ? error.message : error); })
            .finally(() => finish(undefined));
    });
}

app.get('/validate_potoken/:id', async (req, res) => {
    const video_id = req.params.id;
    const body = req.body as Partial<ValidateBody> | undefined;
    console.log(req.body);
    console.log(video_id);
    if (typeof body?.po_token !== "string") {
        console.log(red("BAD: missing po_token"));
        res.status(400).send("BAD");
        return;
    }

    const precheck_error = PoTokenInspect.inspect(body.po_token, video_id);
    if (precheck_error !== undefined) {
        console.log(red(`PRECHECK FAILED: ${precheck_error}`));
        res.status(422).send(`PRECHECK FAILED: ${precheck_error}`);
        return;
    }

    const validation = WebPoCodec.validate_token(body.po_token);
    if (!validation.ok || !validation.decoded) {
        console.log(red(`PRECHECK FAILED: ${validation.error ?? "unparseable"}`));
        res.status(422).send(`PRECHECK FAILED: ${validation.error ?? "unparseable"}`);
        return;
    }
    console.log(green(`DECODED: integrityToken=${validation.decoded.integrityToken.length}B (identifier not verifiable server-side: per-session key)`));

    const status = await probe(video_id, body.po_token);
    if (status === 1) {
        console.log(green("GOOD"));
        res.status(200).send("GOOD");
        return;
    }
    console.log(red(`FAILED: sps ${status ?? "none"}`));
    res.status(401).send(`FAILED: sps ${status ?? "none"}`);
});

app.listen(port, () => {
    console.log(`PoTokenServerValidator app listening on port ${port}`);
});
