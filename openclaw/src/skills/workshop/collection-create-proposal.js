import path from "node:path";
import { stripProposalFrontmatterForSkill } from "./frontmatter.js";
import { createSkillProposalEvent, dispatchSkillProposalChanged } from "./plugin-hooks.js";
import { proposeCreateSkill } from "./service.js";
import { writeSkillProposalRollback } from "./store-sqlite-rollback.js";
import { commitPendingSkillProposalTransition } from "./store-sqlite-transition.js";
import { SKILL_WORKSHOP_ROLLBACK_SCHEMA, } from "./types.js";
export async function prepareCollectionCreateProposals(params) {
    const currentNames = new Set(params.current.map((skill) => skill.name));
    const entries = new Map(params.plan
        .filter((entry) => entry.action === "write" && !currentNames.has(entry.name))
        .map((entry) => [entry.name, entry]));
    const proposals = new Map();
    const staged = [];
    try {
        for (const mutation of params.prepared) {
            if (mutation.mode !== "create") {
                continue;
            }
            const entry = entries.get(path.basename(mutation.skillDir));
            if (!entry) {
                throw new Error(`Missing collection create decision for ${mutation.skillDir}.`);
            }
            const proposal = await proposeCreateSkill({
                workspaceDir: params.workspaceDir,
                ...(params.agentId ? { agentId: params.agentId } : {}),
                ...(params.config ? { config: params.config } : {}),
                ...(params.env ? { env: params.env } : {}),
                eventActor: { type: "system", id: "skill-collection-review" },
                name: entry.name,
                description: entry.description,
                content: entry.content,
                createdBy: "skill-workshop",
                autonomousCapture: true,
            });
            staged.push(proposal);
            if (stripProposalFrontmatterForSkill(proposal.content) !== mutation.skillFile.content) {
                throw new Error(`Collection create proposal changed prepared content: ${entry.name}`);
            }
            proposals.set(mutation.skillFile.filePath, proposal);
        }
    }
    catch (error) {
        // Partial staging must not leak pending rows for skills that never commit.
        await retireCollectionCreateProposals({
            proposals: staged,
            workspaceDir: params.workspaceDir,
            env: params.env,
        });
        throw error;
    }
    return proposals;
}
export async function promoteCollectionCreateProposal(params) {
    const { record } = params.proposal;
    const now = new Date().toISOString();
    await writeSkillProposalRollback({
        proposalId: record.id,
        rollback: {
            schema: SKILL_WORKSHOP_ROLLBACK_SCHEMA,
            proposalId: record.id,
            writtenAt: now,
            targetSkillFile: record.target.skillFile,
            action: "create",
        },
        store: params.env ? { env: params.env } : {},
    });
    const applied = {
        ...record,
        status: "applied",
        updatedAt: now,
        appliedAt: now,
        statusReason: "Applied by automatic skill collection review.",
    };
    const event = createSkillProposalEvent({
        record: applied,
        type: "applied",
        actor: { type: "system", id: "skill-collection-review" },
        occurredAt: now,
        payload: { targetSkillFile: record.target.skillFile },
    });
    const commit = commitPendingSkillProposalTransition({
        expected: record,
        record: applied,
        event,
        store: params.env ? { env: params.env } : {},
        operationLabel: "skill-collection.proposal.apply",
    });
    if (commit.state !== "committed") {
        throw new Error(`Collection create proposal changed before apply: ${record.id}`);
    }
    await dispatchSkillProposalChanged({
        event: commit.event,
        record: applied,
        workspaceDir: params.workspaceDir,
        ...(record.origin?.agentId ? { agentId: record.origin.agentId } : {}),
    });
    return applied;
}
/**
 * Best-effort cleanup for reconciles that fail before promotion: staged pending
 * create rows would otherwise orphan against missing skills and consume the
 * maxPending budget. Never throws over the original reconcile error.
 */
export async function retireCollectionCreateProposals(params) {
    for (const proposal of params.proposals) {
        const { record } = proposal;
        const now = new Date().toISOString();
        const rejected = {
            ...record,
            status: "rejected",
            updatedAt: now,
            statusReason: "Collection reconciliation failed before the skill was committed.",
        };
        const event = createSkillProposalEvent({
            record: rejected,
            type: "rejected",
            actor: { type: "system", id: "skill-collection-review" },
            occurredAt: now,
            payload: { targetSkillFile: record.target.skillFile },
        });
        try {
            const commit = commitPendingSkillProposalTransition({
                expected: record,
                record: rejected,
                event,
                store: params.env ? { env: params.env } : {},
                operationLabel: "skill-collection.proposal.retire",
            });
            // Already-promoted proposals fail the expected-record guard and stay applied.
            if (commit.state === "committed") {
                await dispatchSkillProposalChanged({
                    event: commit.event,
                    record: rejected,
                    workspaceDir: params.workspaceDir,
                    ...(record.origin?.agentId ? { agentId: record.origin.agentId } : {}),
                });
            }
        }
        catch {
            // Retirement is cleanup; the reconcile error already propagates.
        }
    }
}
