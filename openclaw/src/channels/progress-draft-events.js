import { buildChannelProgressDraftLineForEntry, } from "./streaming.js";
export function createChannelProgressDraftEventHandlers(params) {
    const pushEvent = (input, detailMode) => {
        const lineOptions = detailMode ? { detailMode } : undefined;
        const line = params.buildLine
            ? params.buildLine(input, lineOptions)
            : buildChannelProgressDraftLineForEntry(params.entry, input, lineOptions);
        return params.pushLine(line, input.event === "tool" ? { toolName: input.name?.trim() } : {});
    };
    return {
        pushToolEvent: (payload) => {
            const { detailMode, ...input } = payload;
            params.onTool?.(payload);
            return pushEvent({ event: "tool", ...input }, detailMode);
        },
        pushItemEvent: (payload) => {
            const { kind: itemKind, ...input } = payload;
            params.onItem?.(payload);
            return pushEvent({ event: "item", ...input, itemKind });
        },
        pushApprovalEvent: (payload) => {
            return payload.phase === "requested"
                ? pushEvent({ event: "approval", ...payload })
                : Promise.resolve(false);
        },
        pushCommandOutputEvent: (payload) => {
            return payload.phase === "end"
                ? pushEvent({ event: "command-output", ...payload })
                : Promise.resolve(false);
        },
        pushPatchEvent: (payload) => {
            return payload.phase === "end"
                ? pushEvent({ event: "patch", ...payload })
                : Promise.resolve(false);
        },
    };
}
