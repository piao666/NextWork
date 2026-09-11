import { randomUUID } from "node:crypto";
import { getGlobalHookRunner } from "../../plugins/hook-runner-global.js";
import { hashSkillProposalRevision } from "./revision-hash.js";
const MAX_SKILL_PROPOSAL_CORRELATION_ID_LENGTH = 256;
export function normalizeSkillProposalCorrelationId(value) {
    const normalized = value?.trim();
    if (!normalized) {
        return undefined;
    }
    if (Array.from(normalized).length > MAX_SKILL_PROPOSAL_CORRELATION_ID_LENGTH) {
        throw new Error(`Skill proposal correlation id exceeds ${MAX_SKILL_PROPOSAL_CORRELATION_ID_LENGTH} characters.`);
    }
    return normalized;
}
export function createSkillProposalEvent(params) {
    const correlationId = normalizeSkillProposalCorrelationId(params.correlationId);
    return {
        eventId: randomUUID(),
        proposalId: params.record.id,
        proposedVersion: params.record.proposedVersion,
        revisionHash: hashSkillProposalRevision(params.record),
        type: params.type,
        occurredAt: params.occurredAt ?? new Date().toISOString(),
        actor: params.actor ?? { type: "system" },
        ...(correlationId ? { correlationId } : {}),
        ...(params.payload ? { payload: params.payload } : {}),
        ...(params.evaluation ? { evaluation: params.evaluation } : {}),
    };
}
export function hasSkillProposalEvaluators() {
    return getGlobalHookRunner()?.hasHooks("skill_proposal_evaluate") ?? false;
}
export async function runSkillProposalEvaluators(event, ctx) {
    const runner = getGlobalHookRunner();
    if (!runner?.hasHooks("skill_proposal_evaluate")) {
        return [];
    }
    return await runner.runSkillProposalEvaluate(event, ctx);
}
export async function dispatchSkillProposalChanged(params) {
    const runner = getGlobalHookRunner();
    if (!runner?.hasHooks("skill_proposal_changed")) {
        return;
    }
    await runner.runSkillProposalChanged({
        eventId: params.event.eventId,
        sequence: params.event.sequence,
        action: params.event.type,
        occurredAt: params.event.occurredAt,
        ...(params.event.correlationId ? { correlationId: params.event.correlationId } : {}),
        proposal: {
            id: params.record.id,
            kind: params.record.kind,
            status: params.record.status,
            revision: params.record.proposedVersion,
            revisionSha256: params.event.revisionHash,
            skillName: params.record.target.skillName,
            skillKey: params.record.target.skillKey,
            skillFile: params.record.target.skillFile,
            ...(params.record.target.source ? { source: params.record.target.source } : {}),
        },
        ...(params.evaluations ? { evaluations: params.evaluations } : {}),
    }, {
        workspaceDir: params.workspaceDir,
        ...(params.agentId ? { agentId: params.agentId } : {}),
    });
}
