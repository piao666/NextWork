const NODE_MANAGER_CHOICES = ["npm", "pnpm", "bun"];
const ONBOARD_FLOWS = ["quickstart", "advanced", "manual", "import"];
export function isNodeManagerChoice(value) {
    return NODE_MANAGER_CHOICES.some((choice) => choice === value);
}
export function isOnboardFlow(value) {
    return ONBOARD_FLOWS.some((flow) => flow === value);
}
