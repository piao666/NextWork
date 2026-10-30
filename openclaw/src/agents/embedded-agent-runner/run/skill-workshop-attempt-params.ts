import type { RunEmbeddedAgentParams } from "./params.js";

export function resolveSkillWorkshopAttemptParams(
  params: Pick<
    RunEmbeddedAgentParams,
    | "skillWorkshopAutonomousCapture"
    | "skillWorkshopUpdateProposals"
    | "skillWorkshopDenyCreate"
    | "skillWorkshopOrigin"
    | "skillWorkshopProposalEnv"
    | "skillWorkshopProposalMutationBudget"
    | "skillWorkshopProposalOnly"
    | "skillWorkshopProposalReviewCompletion"
    | "skillWorkshopCollectionReconcile"
    | "skillWorkshopProposalRevision"
  >,
) {
  return {
    skillWorkshopAutonomousCapture: params.skillWorkshopAutonomousCapture,
    skillWorkshopUpdateProposals: params.skillWorkshopUpdateProposals,
    skillWorkshopDenyCreate: params.skillWorkshopDenyCreate,
    skillWorkshopProposalOnly: params.skillWorkshopProposalOnly,
    skillWorkshopProposalEnv: params.skillWorkshopProposalEnv,
    skillWorkshopOrigin: params.skillWorkshopOrigin,
    skillWorkshopProposalMutationBudget: params.skillWorkshopProposalMutationBudget,
    skillWorkshopProposalReviewCompletion: params.skillWorkshopProposalReviewCompletion,
    skillWorkshopCollectionReconcile: params.skillWorkshopCollectionReconcile,
    skillWorkshopProposalRevision: params.skillWorkshopProposalRevision,
  };
}
