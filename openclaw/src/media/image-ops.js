// Image operation helpers normalize image transforms and adapter calls.
import { createRastermill, isRastermillUnavailableError, RastermillUnavailableError, readImageProbeFromHeader as readRastermillImageProbeFromHeader, } from "rastermill";
import { resolveSystemBin } from "../infra/resolve-system-bin.js";
import { resolvePreferredOpenClawTmpDir } from "../infra/tmp-openclaw-dir.js";
import { createLazyRuntimeModule } from "../shared/lazy-runtime.js";
/** OpenClaw-facing image backend availability error, preserving the failed operation and causes. */
class ImageProcessorUnavailableError extends Error {
    code = "IMAGE_PROCESSOR_UNAVAILABLE";
    operation;
    causes;
    constructor(operation, message, causes = []) {
        super(message ?? `Image processor unavailable for ${operation}`, {
            cause: causes.find((cause) => cause instanceof Error),
        });
        this.name = "ImageProcessorUnavailableError";
        this.operation = operation;
        this.causes = causes;
    }
}
/** Ordered JPEG quality ladder used when shrinking generated or attached images. */
export const IMAGE_REDUCE_QUALITY_STEPS = [85, 75, 65, 55, 45, 35];
/** Shared input/output pixel cap for Rastermill-backed image operations. */
export const MAX_IMAGE_INPUT_PIXELS = 25000000;
const loadPhotonRuntime = createLazyRuntimeModule(() => import("./photon.runtime.js"));
/** Creates a Rastermill processor with OpenClaw temp-dir, pixel-limit, and command trust policy. */
export function createImageProcessor() {
    return createRastermill({
        execution: "auto",
        limits: {
            inputPixels: MAX_IMAGE_INPUT_PIXELS,
            outputPixels: MAX_IMAGE_INPUT_PIXELS,
        },
        temp: {
            rootDir: resolvePreferredOpenClawTmpDir(),
            prefix: "openclaw-img-",
        },
        commandResolver: (command) => resolveSystemBin(command, { trust: command === "powershell" ? "strict" : "standard" }),
    });
}
/** Detects either OpenClaw's wrapper error or Rastermill's native unavailable error. */
export function isImageProcessorUnavailableError(err) {
    return err instanceof ImageProcessorUnavailableError || isRastermillUnavailableError(err);
}
/** Builds a descending, de-duplicated max-side search grid for iterative image resizing. */
export function buildImageResizeSideGrid(maxSide, sideStart) {
    return [sideStart, 1800, 1600, 1400, 1200, 1000, 800]
        .map((value) => Math.min(maxSide, value))
        .filter((value, idx, arr) => value > 0 && arr.indexOf(value) === idx)
        .toSorted((a, b) => b - a);
}
function resolveDisplayImageMetadata(probe) {
    if (!probe) {
        return null;
    }
    // Rastermill reports encoded axes; orientations 5-8 swap the displayed axes.
    if (probe.orientation && probe.orientation >= 5 && probe.orientation <= 8) {
        return { width: probe.height, height: probe.width };
    }
    return { width: probe.width, height: probe.height };
}
/** Reads display dimensions from image header bytes without invoking a full image decode. */
export function readImageMetadataFromHeader(buffer) {
    return resolveDisplayImageMetadata(readRastermillImageProbeFromHeader(buffer));
}
/** Reads image probe data from header bytes without invoking a full image decode. */
export function readImageProbeFromHeader(buffer) {
    return readRastermillImageProbeFromHeader(buffer);
}
function wrapRastermillUnavailable(operation, error) {
    if (error instanceof RastermillUnavailableError) {
        throw new ImageProcessorUnavailableError(operation, error.message, error.causes);
    }
    throw error;
}
/** Fully probes display dimensions through Rastermill when header-only metadata is insufficient. */
export async function getImageMetadata(buffer) {
    return resolveDisplayImageMetadata(await createImageProcessor().probe(buffer));
}
/** Resizes or encodes image bytes as JPEG through the shared image processor. */
export async function resizeToJpeg(params) {
    try {
        return (await createImageProcessor().encode(params.buffer, {
            format: "jpeg",
            resize: {
                maxSide: params.maxSide,
                enlarge: params.withoutEnlargement === false,
            },
            quality: params.quality,
        })).data;
    }
    catch (error) {
        return wrapRastermillUnavailable("resizeToJpeg", error);
    }
}
async function encodeImageToJpeg(buffer, operation) {
    try {
        return (await createImageProcessor().encode(buffer, { format: "jpeg" })).data;
    }
    catch (error) {
        return wrapRastermillUnavailable(operation, error);
    }
}
/** Converts image bytes into JPEG through the shared image processor. */
export async function convertImageToJpeg(buffer) {
    return await encodeImageToJpeg(buffer, "convertImageToJpeg");
}
/** Converts HEIC/HEIF-like image bytes into JPEG through the shared image processor. */
export async function convertHeicToJpeg(buffer) {
    return await encodeImageToJpeg(buffer, "convertHeicToJpeg");
}
/** Converts image bytes to PNG, including BMP fallback unsupported by Rastermill's Photon gate. */
export async function convertImageToPng(buffer) {
    try {
        return (await createImageProcessor().encode(buffer, { format: "png" })).data;
    }
    catch (error) {
        const probe = readRastermillImageProbeFromHeader(buffer);
        const withinPixelLimit = probe &&
            probe.format === "bmp" &&
            probe.width > 0 &&
            probe.height > 0 &&
            probe.width <= MAX_IMAGE_INPUT_PIXELS / probe.height;
        if (!withinPixelLimit) {
            throw error;
        }
        try {
            return (await loadPhotonRuntime()).convertBmpToPngWithPhoton(buffer);
        }
        catch {
            throw error;
        }
    }
}
/** Optimizes PNG bytes under a target size and returns the chosen search parameters. */
export async function optimizeImageToPng(buffer, maxBytes, options) {
    let out;
    try {
        out = await createImageProcessor().encode(buffer, {
            format: "png",
            maxBytes,
            search: options?.sides === undefined ? {} : { maxSide: options.sides },
        });
    }
    catch (error) {
        wrapRastermillUnavailable("optimizeImageToPng", error);
    }
    return {
        buffer: out.data,
        optimizedSize: out.bytes,
        resizeSide: out.chosen.maxSide ?? out.width,
        compressionLevel: out.chosen.compressionLevel ?? 6,
    };
}
