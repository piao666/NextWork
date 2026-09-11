import { normalizeMimeType } from "@openclaw/media-core/mime";
/** Combines selected audio/video codec facts without letting unknown facts hide incompatibility. */
export function resolveNativePlaybackCodecCompatibility(kind, mimeType, probe) {
    if (kind === "audio") {
        const codec = probe.audioCodec;
        if (probe.audioStreamIndex === undefined || !codec) {
            return undefined;
        }
        if (/^audio\/(?:x-wav|wav|wave)$/.test(normalizeMimeType(mimeType) ?? "")) {
            return codec === "pcm_s16le" || codec === "pcm_u8";
        }
        return codec === "mp3" || (normalizeMimeType(mimeType) !== "audio/mpeg" && codec === "aac");
    }
    const audioCompatible = probe.audioStreamIndex === undefined
        ? probe.audioCodec
            ? undefined
            : true
        : probe.audioCodec
            ? probe.audioCodec === "aac" || probe.audioCodec === "mp3"
            : undefined;
    let videoCompatible;
    if (probe.videoCodec && probe.videoStreamIndex !== undefined) {
        const portableProfile = probe.videoProfile === "baseline" ||
            probe.videoProfile === "constrained baseline" ||
            probe.videoProfile === "main" ||
            probe.videoProfile === "high";
        const portablePixelFormat = probe.videoPixelFormat === "yuv420p" || probe.videoPixelFormat === "yuvj420p";
        videoCompatible =
            probe.videoCodec === "h264" && probe.videoProfile && probe.videoPixelFormat
                ? portableProfile && portablePixelFormat
                : probe.videoCodec === "h264"
                    ? undefined
                    : false;
    }
    return audioCompatible === false || videoCompatible === false
        ? false
        : audioCompatible === true && videoCompatible === true
            ? true
            : undefined;
}
