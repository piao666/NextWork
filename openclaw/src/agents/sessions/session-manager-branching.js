import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { loadSessionEntry, replaceSessionEntrySync, replaceTranscriptEventsSync, withTranscriptWriteTransaction, } from "../../config/sessions/session-accessor.js";
import { projectCanonicalSessionEntryShape } from "../../config/sessions/store-entry-shape.js";
import { CURRENT_SESSION_VERSION } from "../../config/sessions/version.js";
import { parseOpaqueLeafEntry, parseParentLinkedOpaqueEntry } from "./session-manager-codec.js";
import { SessionManagerEntries } from "./session-manager-entries.js";
import { createManagedSessionId, generateSessionEntryId } from "./session-manager-id.js";
export class SessionManagerBranching extends SessionManagerEntries {
    collectBranchedSessionPath(leafId) {
        const opaqueById = new Map();
        for (const opaqueEntry of this.opaqueFileEntries) {
            const leafEntry = parseOpaqueLeafEntry(opaqueEntry.record);
            const link = leafEntry ?? parseParentLinkedOpaqueEntry(opaqueEntry.record);
            if (link && isRecord(opaqueEntry.record)) {
                opaqueById.set(link.id, opaqueEntry.record);
            }
        }
        const reversedNodes = [];
        const seen = new Set();
        let currentId = leafId;
        while (currentId && !seen.has(currentId)) {
            seen.add(currentId);
            const entry = this.byId.get(currentId);
            if (entry) {
                reversedNodes.push({ type: "entry", entry });
                if (this.logicalParentsById.has(entry.id)) {
                    let physicalId = entry.parentId;
                    while (physicalId && !seen.has(physicalId)) {
                        const physicalRecord = opaqueById.get(physicalId);
                        if (!physicalRecord || !this.opaqueParentsById.has(physicalId)) {
                            break;
                        }
                        seen.add(physicalId);
                        reversedNodes.push({ type: "opaque", id: physicalId, record: physicalRecord });
                        physicalId = this.opaqueParentsById.get(physicalId) ?? null;
                    }
                    currentId = this.logicalParentsById.get(entry.id) ?? null;
                }
                else {
                    currentId = entry.parentId;
                }
                continue;
            }
            const record = opaqueById.get(currentId);
            if (!record || !this.opaqueParentsById.has(currentId)) {
                break;
            }
            reversedNodes.push({ type: "opaque", id: currentId, record });
            currentId = this.opaqueParentsById.get(currentId) ?? null;
        }
        const entries = [];
        const opaqueEntries = [];
        let tailId = null;
        for (const node of reversedNodes.toReversed()) {
            if (node.type === "entry") {
                if (node.entry.type === "label") {
                    continue;
                }
                const branchEntry = node.entry.parentId === tailId
                    ? node.entry
                    : { ...node.entry, parentId: tailId };
                entries.push(branchEntry);
                tailId = branchEntry.id;
                continue;
            }
            if (parseOpaqueLeafEntry(node.record)) {
                continue;
            }
            opaqueEntries.push({
                index: entries.length + 1,
                record: { ...node.record, parentId: tailId },
            });
            tailId = node.id;
        }
        return { entries, opaqueEntries, tailId };
    }
    async createBranchedSession(leafId) {
        this.ensureCompletePersistedHistory();
        const previousSessionId = this.sessionId;
        const branchPath = this.collectBranchedSessionPath(leafId);
        if (branchPath.entries.length === 0) {
            throw new Error(`Entry ${leafId} not found`);
        }
        const newSessionId = createManagedSessionId();
        const timestamp = new Date().toISOString();
        const persistenceTarget = this.persistenceTarget;
        const header = {
            type: "session",
            version: CURRENT_SESSION_VERSION,
            id: newSessionId,
            timestamp,
            cwd: this.cwd,
            parentSession: persistenceTarget ? previousSessionId : undefined,
        };
        const pathEntryIds = new Set(branchPath.entries.map((entry) => entry.id));
        const labelsToWrite = [];
        for (const [targetId, label] of this.labelsById) {
            if (pathEntryIds.has(targetId)) {
                labelsToWrite.push({
                    targetId,
                    label,
                    timestamp: this.labelTimestampsById.get(targetId),
                });
            }
        }
        const labelEntries = [];
        let parentId = branchPath.tailId;
        for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
            const labelEntry = {
                type: "label",
                id: generateSessionEntryId(),
                parentId,
                timestamp: labelTimestamp,
                targetId,
                label,
            };
            labelEntries.push(labelEntry);
            parentId = labelEntry.id;
        }
        this.fileEntries = [header, ...branchPath.entries, ...labelEntries];
        this.opaqueFileEntries = branchPath.opaqueEntries;
        this.sessionId = newSessionId;
        this.buildIndex();
        if (!persistenceTarget) {
            return undefined;
        }
        const entryScope = {
            agentId: persistenceTarget.agentId,
            sessionKey: persistenceTarget.sessionKey,
            storePath: persistenceTarget.storePath,
        };
        const previousEntry = loadSessionEntry(entryScope);
        const updatedAt = Date.now();
        const nextTarget = { ...persistenceTarget, sessionId: newSessionId };
        const nextEntry = {
            ...(previousEntry ? projectCanonicalSessionEntryShape({ ...previousEntry }) : { updatedAt }),
            sessionId: newSessionId,
            updatedAt,
        };
        try {
            const persisted = await withTranscriptWriteTransaction(persistenceTarget, () => {
                const currentEntry = loadSessionEntry(entryScope);
                if (currentEntry?.sessionId !== previousSessionId ||
                    currentEntry.lifecycleRevision !== previousEntry?.lifecycleRevision) {
                    return false;
                }
                replaceSessionEntrySync(entryScope, nextEntry);
                if (!replaceTranscriptEventsSync(nextTarget, this.getPersistedFileEntries())) {
                    throw new Error("Branched session transcript was not persisted");
                }
                return true;
            });
            if (!persisted) {
                const actualEntry = loadSessionEntry(entryScope);
                const cause = actualEntry
                    ? {
                        actualSessionId: actualEntry.sessionId,
                        code: "session-rebound",
                        expectedSessionId: previousSessionId,
                        sessionKey: persistenceTarget.sessionKey,
                    }
                    : {
                        code: "session-entry-missing",
                        expectedSessionId: previousSessionId,
                        sessionKey: persistenceTarget.sessionKey,
                    };
                throw new Error(`Branched session was not persisted: ${cause.code}`, { cause });
            }
        }
        catch (error) {
            this.setSessionTarget(persistenceTarget);
            throw error;
        }
        this.persistenceTarget = nextTarget;
        this.persistenceHeaderPending = false;
        return newSessionId;
    }
}
