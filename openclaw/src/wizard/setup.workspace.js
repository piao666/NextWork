import { resolveOnboardingWorkspaceConflict, } from "../commands/onboard-config.js";
import { shortenHomePath } from "../utils.js";
import { t } from "./i18n/index.js";
/** Resolves a proposed setup workspace without silently remapping an existing fleet. */
export async function resolveSetupWorkspaceSelection(params) {
    const conflict = params.hasAuthoredRoster === false
        ? undefined
        : resolveOnboardingWorkspaceConflict(params.baseConfig, params.requestedWorkspaceDir);
    if (!conflict) {
        return { workspaceDir: params.requestedWorkspaceDir, allowWorkspaceChange: false };
    }
    await params.prompter.note(t("wizard.setup.workspaceConflictNotice", {
        current: shortenHomePath(conflict.currentWorkspaceDir),
        requested: shortenHomePath(conflict.requestedWorkspaceDir),
    }), t("wizard.setup.workspaceConflictTitle"));
    const allowWorkspaceChange = params.canConfirmMove !== false &&
        (await params.prompter.confirm({
            message: t("wizard.setup.workspaceConflictConfirm"),
            initialValue: false,
        }));
    return {
        workspaceDir: allowWorkspaceChange
            ? params.requestedWorkspaceDir
            : conflict.currentWorkspaceDir,
        allowWorkspaceChange,
        conflict,
    };
}
