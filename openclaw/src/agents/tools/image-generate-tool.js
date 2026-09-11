/** Runs image generation, persistence, and detached completion. */
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { Type } from "typebox";
import { findCapabilityProviderById } from "../../../packages/media-generation-core/src/capability-model-ref.js";
import { getRuntimeConfig } from "../../config/config.js";
import { resolveImageGenerationMaxInputImages } from "../../image-generation/capabilities.js";
import { generateImage, listRuntimeImageGenerationProviders, } from "../../image-generation/runtime.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { parseImageGenerationModelRef } from "../../media-generation/model-ref.js";
import { resolveCapabilityModelCandidates } from "../../media-generation/runtime-shared.js";
import { resolveGeneratedMediaMaxBytes } from "../../media/configured-max-bytes.js";
import { getImageMetadata } from "../../media/media-services.js";
import { saveMediaBuffer } from "../../media/store.js";
import { readSnakeCaseParamRaw } from "../../param-key.js";
import { formatGeneratedAttachmentLines, sanitizeGeneratedMediaDisplayText, } from "../generated-attachments.js";
import { buildMediaGenerationRequestKey } from "../media-generation-task-status-shared.js";
import { optionalStringEnum } from "../schema/string-enum.js";
import { ToolInputError, readNonNegativeIntegerParam, readPositiveIntegerParam, readToolStringParam, } from "./common.js";
import { persistGeneratedMediaBatch } from "./generated-media-batch-persistence.js";
import { createImageGenerateDuplicateGuardResult, createImageGenerateListActionResult, createImageGenerateStatusActionResult, } from "./image-generate-tool.actions.js";
import { createDefaultMediaGenerateBackgroundScheduler, } from "./media-generate-background-shared.js";
import { imageGenerationTaskLifecycle, runMediaGenerationTask, } from "./media-generate-background.js";
import { applyAgentDefaultModelConfig, buildMediaReferenceDetails, buildTaskRunDetails, createCapabilityProviderRuntimeDeps, hasExplicitMediaModel, hasGenerationToolAvailability, loadMediaToolReferences, normalizeMediaReferenceInputs, readGenerationTimeoutMs, resolveMediaToolSandboxConfig, resolveRemoteMediaSsrfPolicy, resolveCapabilityModelConfigForTool, resolveGenerateAction, resolveSelectedCapabilityProvider, } from "./media-tool-shared.js";
const DEFAULT_COUNT = 1;
const MAX_COUNT = 4;
const GENERATED_IMAGE_MEDIA_SUBDIR = "tool-image-generation";
const DEFAULT_MAX_INPUT_IMAGES = 10;
const MAX_REFERENCE_IMAGE_INPUTS = 14;
const DEFAULT_RESOLUTION = "1K";
const SUPPORTED_QUALITIES = ["low", "medium", "high", "auto"];
const SUPPORTED_OUTPUT_FORMATS = ["png", "jpeg", "webp"];
const SUPPORTED_BACKGROUNDS = ["transparent", "opaque", "auto"];
const SUPPORTED_OPENAI_MODERATIONS = ["low", "auto"];
const SUPPORTED_FAL_CREATIVITY = ["raw", "low", "medium", "high"];
const SUPPORTED_ASPECT_RATIOS = new Set([
    "1:1",
    "2:1",
    "20:9",
    "19.5:9",
    "2:3",
    "3:2",
    "2.35:1",
    "3:4",
    "4:3",
    "4:5",
    "5:4",
    "9:16",
    "9:19.5",
    "9:20",
    "16:9",
    "21:9",
    "1:2",
    "4:1",
    "1:4",
    "8:1",
    "1:8",
]);
const log = createSubsystemLogger("agents/tools/image-generate");
const ImageGenerateToolSchema = Type.Object({
    action: Type.Optional(Type.String({
        description: '"generate" default, "status" active task, "list" providers/models.',
    })),
    prompt: Type.Optional(Type.String({ description: "Image prompt." })),
    image: Type.Optional(Type.String({
        description: "Reference image path/URL for edit.",
    })),
    images: Type.Optional(Type.Array(Type.String(), {
        description: `Reference images for edit or style reference; max ${MAX_REFERENCE_IMAGE_INPUTS}.`,
    })),
    model: Type.Optional(Type.String({
        description: "Provider/model override, e.g. openai/gpt-image-2; transparent OpenAI: openai/gpt-image-1.5.",
    })),
    filename: Type.Optional(Type.String({
        description: "Output filename hint; basename preserved in managed media dir.",
    })),
    size: Type.Optional(Type.String({
        description: "Size hint: 1024x1024, 1536x1024, 1024x1536, 2048x2048, 3840x2160.",
    })),
    aspectRatio: Type.Optional(Type.String({
        description: "Aspect ratio: 1:1, 2:1, 20:9, 19.5:9, 2:3, 3:2, 2.35:1, 3:4, 4:3, 4:5, 5:4, 9:16, 9:19.5, 9:20, 16:9, 21:9, 1:2, 4:1, 1:4, 8:1, 1:8.",
    })),
    resolution: Type.Optional(Type.String({
        description: "Resolution: 1K, 2K, 4K; useful for Google.",
    })),
    quality: optionalStringEnum(SUPPORTED_QUALITIES, {
        description: "Quality: low, medium, high, auto.",
    }),
    outputFormat: optionalStringEnum(SUPPORTED_OUTPUT_FORMATS, {
        description: "Output format: png, jpeg, webp.",
    }),
    background: optionalStringEnum(SUPPORTED_BACKGROUNDS, {
        description: "Background: transparent, opaque, auto. Transparent needs png/webp output.",
    }),
    openai: Type.Optional(Type.Object({
        background: optionalStringEnum(SUPPORTED_BACKGROUNDS, {
            description: "OpenAI background: transparent, opaque, auto. Transparent needs png/webp; default model routes to gpt-image-1.5.",
        }),
        moderation: optionalStringEnum(SUPPORTED_OPENAI_MODERATIONS, {
            description: "OpenAI moderation: low, auto.",
        }),
        outputCompression: Type.Optional(Type.Integer({
            description: "OpenAI jpeg/webp compression 0-100.",
            minimum: 0,
            maximum: 100,
        })),
        user: Type.Optional(Type.String({
            description: "OpenAI stable end-user id.",
        })),
    })),
    fal: Type.Optional(Type.Object({
        creativity: optionalStringEnum(SUPPORTED_FAL_CREATIVITY, {
            description: "fal Krea creativity: raw, low, medium, high.",
        }),
    })),
    count: Type.Optional(Type.Integer({
        description: `Image count 1-${MAX_COUNT}.`,
        minimum: 1,
        maximum: MAX_COUNT,
    })),
    timeoutMs: Type.Optional(Type.Integer({
        description: "Provider timeout ms (300000 tends to be a safe amount).",
        minimum: 1,
    })),
});
function resolveImageGenerationModelConfigForTool(params) {
    return resolveCapabilityModelConfigForTool({
        cfg: params.cfg,
        workspaceDir: params.workspaceDir,
        agentDir: params.agentDir,
        authStore: params.authStore,
        modelConfig: params.cfg?.agents?.defaults?.mediaModels?.image,
        modelOverride: params.modelOverride,
        providers: () => listRuntimeImageGenerationProviders({ config: params.cfg }),
    });
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.imageGenerateToolTestApi")] = {
        resolveImageGenerationModelConfigForTool,
    };
}
function resolveRequestedCount(args) {
    if (readSnakeCaseParamRaw(args, "count") === null) {
        throw new ToolInputError(`count must be between 1 and ${MAX_COUNT}`);
    }
    const count = readPositiveIntegerParam(args, "count", {
        message: `count must be between 1 and ${MAX_COUNT}`,
    });
    if (count === undefined) {
        return DEFAULT_COUNT;
    }
    if (count < 1 || count > MAX_COUNT) {
        throw new ToolInputError(`count must be between 1 and ${MAX_COUNT}`);
    }
    return count;
}
function normalizeResolution(raw) {
    const normalized = raw?.trim().toUpperCase();
    if (!normalized) {
        return undefined;
    }
    if (normalized === "1K" || normalized === "2K" || normalized === "4K") {
        return normalized;
    }
    throw new ToolInputError("resolution must be one of 1K, 2K, or 4K");
}
function normalizeAspectRatio(raw) {
    const normalized = raw?.trim();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_ASPECT_RATIOS.has(normalized)) {
        return normalized;
    }
    throw new ToolInputError("aspectRatio must be one of 1:1, 2:1, 20:9, 19.5:9, 2:3, 3:2, 2.35:1, 3:4, 4:3, 4:5, 5:4, 9:16, 9:19.5, 9:20, 16:9, 21:9, 1:2, 4:1, 1:4, 8:1, or 1:8");
}
function normalizeQuality(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_QUALITIES.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("quality must be one of low, medium, high, or auto");
}
function normalizeOutputFormat(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_OUTPUT_FORMATS.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("outputFormat must be one of png, jpeg, or webp");
}
function normalizeOpenAIBackground(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_BACKGROUNDS.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("openai.background must be one of transparent, opaque, or auto");
}
function normalizeBackground(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_BACKGROUNDS.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("background must be one of transparent, opaque, or auto");
}
function normalizeOpenAIModeration(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_OPENAI_MODERATIONS.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("openai.moderation must be one of low or auto");
}
function normalizeFalCreativity(raw) {
    const normalized = raw?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (SUPPORTED_FAL_CREATIVITY.includes(normalized)) {
        return normalized;
    }
    throw new ToolInputError("fal.creativity must be one of raw, low, medium, or high");
}
function readRecordParam(params, key) {
    const raw = params[key];
    return raw && typeof raw === "object" && !Array.isArray(raw)
        ? raw
        : {};
}
function normalizeOpenAIOptions(args) {
    const raw = readRecordParam(args, "openai");
    const background = normalizeOpenAIBackground(readToolStringParam(raw, "background"));
    const moderation = normalizeOpenAIModeration(readToolStringParam(raw, "moderation"));
    if (readSnakeCaseParamRaw(raw, "outputCompression") === null) {
        throw new ToolInputError("openai.outputCompression must be between 0 and 100");
    }
    const outputCompression = readNonNegativeIntegerParam(raw, "outputCompression", {
        message: "openai.outputCompression must be between 0 and 100",
    });
    const user = readToolStringParam(raw, "user");
    if (outputCompression !== undefined && (outputCompression < 0 || outputCompression > 100)) {
        throw new ToolInputError("openai.outputCompression must be between 0 and 100");
    }
    return {
        ...(background ? { background } : {}),
        ...(moderation ? { moderation } : {}),
        ...(outputCompression !== undefined ? { outputCompression } : {}),
        ...(user ? { user } : {}),
    };
}
function normalizeProviderOptions(args) {
    const falRaw = readRecordParam(args, "fal");
    const falCreativity = normalizeFalCreativity(readToolStringParam(falRaw, "creativity"));
    const openai = normalizeOpenAIOptions(args);
    const fal = falCreativity ? { creativity: falCreativity } : undefined;
    return fal || Object.keys(openai).length > 0
        ? { ...(fal ? { fal } : {}), ...(Object.keys(openai).length > 0 ? { openai } : {}) }
        : undefined;
}
function normalizeReferenceImages(args) {
    return normalizeMediaReferenceInputs({
        args,
        singularKey: "image",
        pluralKey: "images",
        maxCount: MAX_REFERENCE_IMAGE_INPUTS,
        label: "reference images",
    });
}
function resolveSelectedImageGenerationProvider(params) {
    return resolveSelectedCapabilityProvider({
        providers: params.providers,
        modelConfig: params.imageGenerationModelConfig,
        modelOverride: params.modelOverride,
        parseModelRef: parseImageGenerationModelRef,
    });
}
function resolveSelectedImageGenerationModelId(params) {
    const selectedProviderId = params.selectedProvider?.id;
    const explicitModelRef = params.explicitModelRef;
    const primaryModelRef = params.primaryModelRef;
    if (params.modelOverride !== undefined) {
        if (explicitModelRef && explicitModelRef.provider === selectedProviderId) {
            return explicitModelRef.model;
        }
        if (params.selectedProvider?.models?.includes(params.modelOverride)) {
            return params.modelOverride;
        }
        return explicitModelRef?.model ?? params.modelOverride;
    }
    if (primaryModelRef && primaryModelRef.provider === selectedProviderId) {
        return primaryModelRef.model;
    }
    return params.imageGenerationModelConfig.primary ?? params.selectedProvider?.defaultModel;
}
function resolveReachableImageGenerationMaxInputImages(params) {
    const limits = params.candidates.flatMap((candidate) => {
        const provider = findCapabilityProviderById({
            providers: params.providers,
            providerId: candidate.provider,
            normalizeProviderId,
        });
        if (!provider?.capabilities.edit.enabled) {
            return [];
        }
        return [
            resolveImageGenerationMaxInputImages({
                provider,
                model: candidate.model,
            }) ?? DEFAULT_MAX_INPUT_IMAGES,
        ];
    });
    return limits.length > 0 ? Math.max(...limits) : undefined;
}
function modelDisablesImageResolution(provider, modelId) {
    if (!provider || !modelId) {
        return false;
    }
    return provider.capabilities.geometry?.resolutionsByModel?.[modelId]?.length === 0;
}
function formatIgnoredImageGenerationOverride(override) {
    return `${sanitizeGeneratedMediaDisplayText(override.key)}=${sanitizeGeneratedMediaDisplayText(override.value)}`;
}
function validateImageGenerationCapabilities(params) {
    const provider = params.provider;
    if (!provider) {
        return;
    }
    const isEdit = params.inputImageCount > 0;
    const modeCaps = isEdit ? provider.capabilities.edit : provider.capabilities.generate;
    const maxCount = modeCaps.maxCount ?? MAX_COUNT;
    if (params.count > maxCount) {
        throw new ToolInputError(`${provider.id} ${isEdit ? "edit" : "generate"} supports at most ${maxCount} output image${maxCount === 1 ? "" : "s"}.`);
    }
    if (isEdit) {
        if (!provider.capabilities.edit.enabled) {
            throw new ToolInputError(`${provider.id} does not support reference-image edits.`);
        }
        const maxInputImages = params.maxInputImages ??
            provider.capabilities.edit.maxInputImages ??
            DEFAULT_MAX_INPUT_IMAGES;
        if (params.inputImageCount > maxInputImages) {
            throw new ToolInputError(`${provider.id} edit supports at most ${maxInputImages} reference image${maxInputImages === 1 ? "" : "s"}.`);
        }
    }
}
async function loadReferenceImages(params) {
    const loaded = await loadMediaToolReferences({
        inputs: params.imageInputs,
        toolName: "image_generate",
        expectedKind: "image",
        sandbox: params.sandboxConfig,
        workspaceDir: params.workspaceDir,
        maxBytes: params.maxBytes,
        ssrfPolicy: params.ssrfPolicy,
        signal: params.signal,
        mapMedia: (media) => ({
            buffer: media.buffer,
            mimeType: ("contentType" in media && media.contentType) ||
                ("mimeType" in media && media.mimeType) ||
                "image/png",
        }),
    });
    return loaded.map(({ source, resolvedInput, rewrittenFrom }) => Object.assign({ sourceImage: source, resolvedImage: resolvedInput }, rewrittenFrom ? { rewrittenFrom } : {}));
}
async function inferResolutionFromInputImages(images, signal) {
    let maxDimension = 0;
    for (const image of images) {
        signal?.throwIfAborted();
        const meta = await getImageMetadata(image.buffer);
        signal?.throwIfAborted();
        const dimension = Math.max(meta?.width ?? 0, meta?.height ?? 0);
        maxDimension = Math.max(maxDimension, dimension);
    }
    if (maxDimension >= 3000) {
        return "4K";
    }
    if (maxDimension >= 1500) {
        return "2K";
    }
    return DEFAULT_RESOLUTION;
}
const defaultScheduleImageGenerateBackgroundWork = createDefaultMediaGenerateBackgroundScheduler({
    toolName: "image_generate",
    onCrash: (message, meta) => log.error(message, meta),
});
async function executeImageGenerationJob(params) {
    if (params.taskHandle) {
        imageGenerationTaskLifecycle.recordTaskProgress({
            handle: params.taskHandle,
            progressSummary: "Generating image",
        });
    }
    const result = await generateImage({
        cfg: params.effectiveCfg,
        prompt: params.prompt,
        agentDir: params.agentDir,
        modelOverride: params.model,
        autoProviderFallback: params.autoProviderFallback,
        size: params.size,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        inferredResolution: params.inferredResolution,
        quality: params.quality,
        outputFormat: params.outputFormat,
        background: params.background,
        count: params.count,
        inputImages: params.inputImages,
        timeoutMs: params.timeoutMs,
        providerOptions: params.providerOptions,
        ssrfPolicy: params.ssrfPolicy,
    }, createCapabilityProviderRuntimeDeps(params.providers));
    if (params.taskHandle) {
        imageGenerationTaskLifecycle.recordTaskProgress({
            handle: params.taskHandle,
            progressSummary: "Saving generated image",
        });
    }
    const ignoredOverrides = result.ignoredOverrides ?? [];
    const displayProvider = sanitizeGeneratedMediaDisplayText(result.provider);
    const displayModel = sanitizeGeneratedMediaDisplayText(result.model);
    const warning = ignoredOverrides.length > 0
        ? `Ignored unsupported overrides for ${displayProvider}/${displayModel}: ${ignoredOverrides.map(formatIgnoredImageGenerationOverride).join(", ")}.`
        : undefined;
    const normalizedSize = result.normalization?.size?.applied ??
        (typeof result.metadata?.normalizedSize === "string" && result.metadata.normalizedSize.trim()
            ? result.metadata.normalizedSize
            : undefined);
    const normalizedAspectRatio = result.normalization?.aspectRatio?.applied ??
        (typeof result.metadata?.normalizedAspectRatio === "string" &&
            result.metadata.normalizedAspectRatio.trim()
            ? result.metadata.normalizedAspectRatio
            : undefined);
    const normalizedResolution = result.normalization?.resolution?.applied ??
        (typeof result.metadata?.normalizedResolution === "string" &&
            result.metadata.normalizedResolution.trim()
            ? result.metadata.normalizedResolution
            : undefined);
    const appliedResolution = result.appliedResolution ?? normalizedResolution;
    const sizeTranslatedToAspectRatio = result.normalization?.aspectRatio?.derivedFrom === "size" ||
        (!normalizedSize &&
            typeof result.metadata?.requestedSize === "string" &&
            result.metadata.requestedSize === params.size &&
            Boolean(normalizedAspectRatio));
    const mediaMaxBytes = resolveGeneratedMediaMaxBytes(params.effectiveCfg, "image");
    const savedImages = await persistGeneratedMediaBatch({
        subdir: GENERATED_IMAGE_MEDIA_SUBDIR,
        mode: "concurrent",
        saves: result.images.map((image) => async () => {
            const savedMedia = await saveMediaBuffer(image.buffer, image.mimeType, GENERATED_IMAGE_MEDIA_SUBDIR, mediaMaxBytes, params.filename || image.fileName);
            return { value: savedMedia, savedMedia };
        }),
    });
    const revisedPrompts = result.images
        .map((image) => image.revisedPrompt?.trim())
        .filter((entry) => Boolean(entry));
    const attachments = savedImages.map((image) => ({
        type: "image",
        path: image.path,
        mimeType: image.contentType,
        name: image.id,
        sizeBytes: image.size,
    }));
    const lines = [
        `Generated ${savedImages.length} image${savedImages.length === 1 ? "" : "s"} with ${displayProvider}/${displayModel}.`,
        ...(warning ? [`Warning: ${warning}`] : []),
        ...formatGeneratedAttachmentLines(attachments),
    ];
    return {
        provider: result.provider,
        model: result.model,
        count: savedImages.length,
        attachments,
        contentText: lines.join("\n"),
        wakeResult: lines.join("\n"),
        details: {
            provider: result.provider,
            model: result.model,
            count: savedImages.length,
            media: {
                mediaUrls: savedImages.map((image) => image.path),
                attachments,
            },
            attachments,
            paths: savedImages.map((image) => image.path),
            ...buildTaskRunDetails(params.taskHandle),
            ...buildMediaReferenceDetails({
                entries: params.loadedReferenceImages,
                singleKey: "image",
                pluralKey: "images",
                getResolvedInput: (entry) => entry.resolvedImage,
            }),
            ...(appliedResolution ? { resolution: appliedResolution } : {}),
            ...(normalizedSize || (params.size && !sizeTranslatedToAspectRatio)
                ? { size: normalizedSize ?? params.size }
                : {}),
            ...(normalizedAspectRatio || params.aspectRatio
                ? { aspectRatio: normalizedAspectRatio ?? params.aspectRatio }
                : {}),
            ...(params.quality ? { quality: params.quality } : {}),
            ...(params.outputFormat ? { outputFormat: params.outputFormat } : {}),
            ...(params.background ? { background: params.background } : {}),
            ...(params.filename ? { filename: params.filename } : {}),
            ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
            attempts: result.attempts,
            ...(result.normalization ? { normalization: result.normalization } : {}),
            metadata: result.metadata,
            ...(warning ? { warning } : {}),
            ...(ignoredOverrides.length > 0 ? { ignoredOverrides } : {}),
            ...(revisedPrompts.length > 0 ? { revisedPrompts } : {}),
        },
    };
}
export function createImageGenerateTool(options) {
    const cfg = options?.config ?? getRuntimeConfig();
    const preparedProviders = options?.preparedModelRuntime?.mediaCapabilityProviders
        ?.imageGenerationProviders
        ? [...options.preparedModelRuntime.mediaCapabilityProviders.imageGenerationProviders]
        : undefined;
    if (!hasGenerationToolAvailability({
        cfg,
        agentDir: options?.agentDir,
        workspaceDir: options?.workspaceDir,
        authStore: options?.authProfileStore,
        modelConfig: cfg.agents?.defaults?.mediaModels?.image,
        providerKey: "imageGenerationProviders",
        providers: preparedProviders,
    })) {
        return null;
    }
    const sandboxConfig = resolveMediaToolSandboxConfig(options?.sandbox, options?.fsPolicy?.workspaceOnly);
    const scheduleBackgroundWork = options?.scheduleBackgroundWork ?? defaultScheduleImageGenerateBackgroundWork;
    return {
        label: "Image Generation",
        name: "image_generate",
        description: 'Create/edit images. Batch via count; aspectRatio and resolution up to 4K. Session chat runs background: call once/request, await completion, then visible reply with structured media attachment. Transparent: outputFormat png|webp + background="transparent"; OpenAI also openai.background, default gpt-image-1.5. action=list providers/models/readiness/auth; status active task.',
        parameters: ImageGenerateToolSchema,
        execute: async (_toolCallId, args, signal) => {
            const params = args;
            const action = resolveGenerateAction(params);
            if (action === "list") {
                return createImageGenerateListActionResult({
                    cfg,
                    workspaceDir: options?.workspaceDir,
                    agentDir: options?.agentDir,
                    authStore: options?.authProfileStore,
                });
            }
            if (action === "status") {
                return createImageGenerateStatusActionResult(options?.agentSessionKey, options?.requesterAgentId);
            }
            const model = readToolStringParam(params, "model");
            const imageGenerationModelConfig = resolveImageGenerationModelConfigForTool({
                cfg,
                workspaceDir: options?.workspaceDir,
                agentDir: options?.agentDir,
                authStore: options?.authProfileStore,
                modelOverride: model,
            });
            if (!imageGenerationModelConfig) {
                throw new ToolInputError("No image-generation model configured.");
            }
            const explicitModelConfig = hasExplicitMediaModel(cfg.agents?.defaults?.mediaModels?.image);
            const effectiveCfg = applyAgentDefaultModelConfig(cfg, "image", imageGenerationModelConfig) ?? cfg;
            const remoteMediaSsrfPolicy = resolveRemoteMediaSsrfPolicy(effectiveCfg);
            const prompt = readToolStringParam(params, "prompt", { required: true });
            const activeDuplicateGuardResult = createImageGenerateDuplicateGuardResult(options?.agentSessionKey, { prompt, agentId: options?.requesterAgentId });
            if (activeDuplicateGuardResult) {
                return activeDuplicateGuardResult;
            }
            const imageInputs = normalizeReferenceImages(params);
            const filename = readToolStringParam(params, "filename");
            const size = readToolStringParam(params, "size");
            const aspectRatio = normalizeAspectRatio(readToolStringParam(params, "aspectRatio"));
            const explicitResolution = normalizeResolution(readToolStringParam(params, "resolution"));
            const timeoutMs = readGenerationTimeoutMs(params) ?? imageGenerationModelConfig.timeoutMs;
            const quality = normalizeQuality(readToolStringParam(params, "quality"));
            const outputFormat = normalizeOutputFormat(readToolStringParam(params, "outputFormat"));
            const background = normalizeBackground(readToolStringParam(params, "background"));
            const providerOptions = normalizeProviderOptions(params);
            const imageGenerationProviders = preparedProviders ?? listRuntimeImageGenerationProviders({ config: effectiveCfg });
            const selectedProvider = resolveSelectedImageGenerationProvider({
                providers: imageGenerationProviders,
                imageGenerationModelConfig,
                modelOverride: model,
            });
            const explicitModelRef = parseImageGenerationModelRef(model);
            const primaryModelRef = parseImageGenerationModelRef(imageGenerationModelConfig.primary);
            const selectedModelId = resolveSelectedImageGenerationModelId({
                selectedProvider,
                imageGenerationModelConfig,
                modelOverride: model,
                explicitModelRef,
                primaryModelRef,
            });
            const imageGenerationCandidates = resolveCapabilityModelCandidates({
                cfg: effectiveCfg,
                modelConfig: effectiveCfg.agents?.defaults?.mediaModels?.image,
                modelOverride: model,
                parseModelRef: parseImageGenerationModelRef,
                agentDir: options?.agentDir,
                listProviders: () => imageGenerationProviders,
                autoProviderFallback: explicitModelConfig ? false : undefined,
            });
            const maxInputImages = resolveReachableImageGenerationMaxInputImages({
                providers: imageGenerationProviders,
                candidates: imageGenerationCandidates,
            });
            const count = resolveRequestedCount(params);
            const requestKey = buildMediaGenerationRequestKey({
                tool: "image_generate",
                prompt,
                provider: selectedProvider?.id ?? explicitModelRef?.provider ?? primaryModelRef?.provider,
                model: model !== undefined
                    ? (explicitModelRef?.model ?? model)
                    : (primaryModelRef?.model ??
                        imageGenerationModelConfig.primary ??
                        selectedProvider?.defaultModel),
                count,
                imageInputs,
                size,
                aspectRatio,
                resolution: explicitResolution,
                quality,
                outputFormat,
                background,
                filename,
                providerOptions,
            });
            const duplicateGuardResult = createImageGenerateDuplicateGuardResult(options?.agentSessionKey, { prompt, requestKey, agentId: options?.requesterAgentId });
            if (duplicateGuardResult) {
                return duplicateGuardResult;
            }
            validateImageGenerationCapabilities({
                provider: selectedProvider,
                count,
                inputImageCount: imageInputs.length,
                maxInputImages,
                size,
                aspectRatio,
                resolution: explicitResolution,
                explicitResolution: Boolean(explicitResolution),
            });
            const referenceMaxBytes = resolveGeneratedMediaMaxBytes(effectiveCfg, "image");
            const loadedReferenceImages = await loadReferenceImages({
                imageInputs,
                maxBytes: referenceMaxBytes,
                workspaceDir: options?.workspaceDir,
                sandboxConfig,
                ssrfPolicy: remoteMediaSsrfPolicy,
                signal,
            });
            const inputImages = loadedReferenceImages.map((entry) => entry.sourceImage);
            const modeCaps = inputImages.length > 0
                ? selectedProvider?.capabilities.edit
                : selectedProvider?.capabilities.generate;
            const inferredResolution = size || explicitResolution
                ? undefined
                : inputImages.length > 0
                    ? await inferResolutionFromInputImages(inputImages, signal)
                    : undefined;
            const resolution = explicitResolution ??
                (modeCaps?.supportsResolution === false ||
                    modelDisablesImageResolution(selectedProvider, selectedModelId)
                    ? undefined
                    : inferredResolution);
            validateImageGenerationCapabilities({
                provider: selectedProvider,
                count,
                inputImageCount: inputImages.length,
                maxInputImages,
                size,
                aspectRatio,
                resolution,
                explicitResolution: Boolean(explicitResolution),
            });
            // Accepted tasks own their paid work independently; cancellation applies only before admission.
            signal?.throwIfAborted();
            return runMediaGenerationTask({
                lifecycle: imageGenerationTaskLifecycle,
                generationLabel: "image",
                sessionKey: options?.agentSessionKey,
                requesterAgentId: options?.requesterAgentId,
                requesterOrigin: options?.requesterOrigin,
                prompt,
                requestKey,
                providerId: selectedProvider?.id,
                config: effectiveCfg,
                scheduleBackgroundWork,
                onAsyncTaskStarted: options?.onAsyncTaskStarted,
                onFailure: (message, meta) => log.warn(message, meta),
                detailExtras: {
                    ...buildMediaReferenceDetails({
                        entries: loadedReferenceImages,
                        singleKey: "image",
                        pluralKey: "images",
                        getResolvedInput: (entry) => entry.resolvedImage,
                    }),
                    ...(model ? { model } : {}),
                    ...(resolution ? { resolution } : {}),
                    ...(size ? { size } : {}),
                    ...(aspectRatio ? { aspectRatio } : {}),
                    ...(quality ? { quality } : {}),
                    ...(outputFormat ? { outputFormat } : {}),
                    ...(background ? { background } : {}),
                    ...(filename ? { filename } : {}),
                    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                },
                run: (taskHandle) => executeImageGenerationJob({
                    effectiveCfg,
                    prompt,
                    agentDir: options?.agentDir,
                    model,
                    size,
                    aspectRatio,
                    resolution: explicitResolution,
                    inferredResolution,
                    quality,
                    outputFormat,
                    background,
                    count,
                    inputImages,
                    timeoutMs,
                    providerOptions,
                    ssrfPolicy: remoteMediaSsrfPolicy,
                    filename,
                    loadedReferenceImages,
                    taskHandle,
                    autoProviderFallback: explicitModelConfig ? false : undefined,
                    providers: imageGenerationProviders,
                }),
            });
        },
    };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
