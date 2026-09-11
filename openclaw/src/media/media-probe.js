import fs from "node:fs/promises";
import { asPositiveSafeInteger as parsePositiveInteger, asSafeIntegerInRange, } from "@openclaw/normalization-core/number-coercion";
import { asOptionalRecord as readRecord } from "@openclaw/normalization-core/record-coerce";
import { runFfprobe } from "./ffmpeg-exec.js";
function parseDurationMs(value) {
    if (typeof value !== "number" && typeof value !== "string") {
        return undefined;
    }
    const seconds = typeof value === "number" ? value : Number(value.trim());
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return undefined;
    }
    return parsePositiveInteger(Math.round(seconds * 1000));
}
function normalizeCodecName(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value.trim().toLowerCase();
    return normalized || undefined;
}
function parseStreamIndex(value) {
    return asSafeIntegerInRange(value, { min: 0 });
}
function selectPlaybackStream(streams, codecType) {
    const candidates = streams.filter((stream) => {
        if (stream.codec_type !== codecType) {
            return false;
        }
        const disposition = readRecord(stream.disposition);
        return codecType !== "video" || disposition?.attached_pic !== 1;
    });
    return (candidates.find((stream) => readRecord(stream.disposition)?.default === 1) ?? candidates[0]);
}
function parseFfprobeMediaMetadata(stdout, kind) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        return null;
    }
    const root = readRecord(parsed);
    if (!root) {
        return null;
    }
    const format = readRecord(root.format);
    const streams = (Array.isArray(root.streams) ? root.streams : [])
        .map(readRecord)
        .filter((stream) => Boolean(stream));
    const audioStream = selectPlaybackStream(streams, "audio");
    const videoStream = selectPlaybackStream(streams, "video");
    const selectedDurations = (kind === "video" ? [videoStream, audioStream] : [audioStream])
        .map((stream) => parseDurationMs(stream?.duration))
        .filter((duration) => duration !== undefined);
    const durationMs = (selectedDurations.length > 0 ? Math.max(...selectedDurations) : undefined) ??
        parseDurationMs(format?.duration);
    const width = parsePositiveInteger(videoStream?.width);
    const height = parsePositiveInteger(videoStream?.height);
    const audioCodec = normalizeCodecName(audioStream?.codec_name);
    const videoCodec = normalizeCodecName(videoStream?.codec_name);
    const videoPixelFormat = normalizeCodecName(videoStream?.pix_fmt);
    const videoProfile = normalizeCodecName(videoStream?.profile);
    const audioStreamIndex = parseStreamIndex(audioStream?.index);
    const videoStreamIndex = parseStreamIndex(videoStream?.index);
    return {
        ...(durationMs ? { durationMs } : {}),
        ...(kind === "video" && width && height ? { width, height } : {}),
        ...(audioCodec ? { audioCodec } : {}),
        ...(audioStreamIndex !== undefined ? { audioStreamIndex } : {}),
        ...(videoCodec ? { videoCodec } : {}),
        ...(videoPixelFormat ? { videoPixelFormat } : {}),
        ...(videoProfile ? { videoProfile } : {}),
        ...(videoStreamIndex !== undefined ? { videoStreamIndex } : {}),
    };
}
function buildFfprobeMetadataArgs(protocol) {
    const isFileDescriptor = protocol === "fd";
    return [
        "-v",
        "error",
        "-protocol_whitelist",
        protocol,
        "-show_entries",
        "format=duration:stream=index,codec_type,codec_name,profile,pix_fmt,duration,width,height:stream_disposition=default,attached_pic",
        "-of",
        "json",
        ...(isFileDescriptor ? ["-fd", "0"] : []),
        isFileDescriptor ? "fd:" : "pipe:0",
    ];
}
function isMissingFdProtocolError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const stderr = error.stderr;
    const message = typeof stderr === "string" ? stderr : error instanceof Error ? error.message : "";
    return /(?:fd:.*protocol not found|protocol not found.*fd|unrecognized option ['"]?fd|option fd not found)/is.test(message);
}
async function probeMediaSource(source, kind, options = {}) {
    const runProbe = async (protocol) => await runFfprobe(buildFfprobeMetadataArgs(protocol), source.kind === "buffer"
        ? { input: source.buffer, ...options }
        : { stdinFileDescriptor: source.fd, ...options });
    try {
        const stdout = await runProbe(source.kind === "fileDescriptor" ? "fd" : "pipe");
        return parseFfprobeMediaMetadata(stdout, kind);
    }
    catch (error) {
        if (source.kind === "fileDescriptor" && isMissingFdProtocolError(error)) {
            try {
                return parseFfprobeMediaMetadata(await runProbe("pipe"), kind);
            }
            catch {
                return null;
            }
        }
        return null;
    }
}
function toMediaProbeResult(result, kind) {
    if (!result) {
        return {};
    }
    return {
        ...(result.durationMs ? { durationMs: result.durationMs } : {}),
        ...(kind === "video" && result.width && result.height
            ? { width: result.width, height: result.height }
            : {}),
    };
}
/** Probes a local audio or video file; every failure degrades to absent fields. */
async function probeMediaFile(filePath, kind, options = {}) {
    try {
        const handle = await fs.open(filePath, "r");
        try {
            return toMediaProbeResult(await probeMediaSource({ kind: "fileDescriptor", fd: handle.fd }, kind, options), kind);
        }
        finally {
            await handle.close().catch(() => { });
        }
    }
    catch {
        return {};
    }
}
/** Probes a bounded local-file batch under one shared wall-clock budget. */
export async function probeMediaFilesWithinBudget(inputs, options) {
    const results = inputs.map(() => ({}));
    const deadlineMs = Date.now() + options.budgetMs;
    const probeCount = Math.min(inputs.length, options.maxProbes);
    for (let offset = 0; offset < probeCount; offset += options.concurrency) {
        const timeoutMs = deadlineMs - Date.now();
        if (timeoutMs <= 0) {
            break;
        }
        const batchEnd = Math.min(offset + options.concurrency, probeCount);
        const batch = inputs.slice(offset, batchEnd);
        const batchResults = await Promise.all(batch.map((input) => probeMediaFile(input.filePath, input.kind, { timeoutMs })));
        for (const [batchIndex, metadata] of batchResults.entries()) {
            results[offset + batchIndex] = metadata;
        }
    }
    return results;
}
/** Probes duration and first-stream codecs from an already validated local descriptor. */
export async function probePlaybackMediaFileDescriptor(fd, kind, options = {}) {
    return await probeMediaSource({ kind: "fileDescriptor", fd }, kind, options);
}
/** Probes a video buffer while preserving the existing public media-runtime API. */
export async function probeVideoDimensions(buffer) {
    const { width, height } = (await probeMediaSource({ kind: "buffer", buffer }, "video")) ?? {};
    return width && height ? { width, height } : undefined;
}
