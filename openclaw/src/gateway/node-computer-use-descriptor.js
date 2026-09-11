/** Publish Computer Use metadata only after the command pair is effective for this session. */
export function resolveEffectiveComputerUseDescriptor(params) {
    return params.commands.includes("computer.act") && params.commands.includes("screen.snapshot")
        ? params.declared
        : undefined;
}
