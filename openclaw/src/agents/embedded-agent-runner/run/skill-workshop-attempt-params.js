export function resolveSkillWorkshopAttemptParams(params) {
    return {
        skillWorkshopAutonomousCapture: params.skillWorkshopAutonomousCapture,
        skillWorkshopUpdateProposals: params.skillWorkshopUpdateProposals,
        skillWorkshopProposalOnly: params.skillWorkshopProposalOnly,
        skillWorkshopProposalEnv: params.skillWorkshopProposalEnv,
        skillWorkshopOrigin: params.skillWorkshopOrigin,
        skillWorkshopProposalMutationBudget: params.skillWorkshopProposalMutationBudget,
        skillWorkshopProposalReviewCompletion: params.skillWorkshopProposalReviewCompletion,
        skillWorkshopCollectionReconcile: params.skillWorkshopCollectionReconcile,
        skillWorkshopProposalRevision: params.skillWorkshopProposalRevision,
    };
}
