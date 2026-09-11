import { readActiveTranscriptEntryAnchor, } from "../../config/sessions/session-accessor.js";
import { applyAssistantDeliveryDirectives } from "../../config/sessions/transcript-assistant-delivery.js";
import { isSessionTranscriptSideAppendEntry } from "../../config/sessions/transcript-tree.js";
import { buildSessionContext as buildCoreSessionContext, } from "../runtime/index.js";
import { copyCodeModeSourceAppend, getCodeModeSourceAppend, copyCodeModeSourceAppendOptions, } from "../transcript-code-mode-source.js";
import { isIndexedSessionEntry, isSessionContextMetadataEntry } from "./session-manager-codec.js";
import { generateSessionEntryId } from "./session-manager-id.js";
import { SessionManagerPersistence } from "./session-manager-persistence.js";
export class SessionManagerEntries extends SessionManagerPersistence {
    appendEntry(entry, options) {
        // oxlint-disable-next-line unicorn/prefer-structured-clone -- Match the persisted JSON/toJSON shape exactly.
        const canonicalEntry = JSON.parse(JSON.stringify(entry));
        if (!isIndexedSessionEntry(canonicalEntry)) {
            throw new Error(`Invalid session transcript entry: ${entry.type}`);
        }
        if (entry.type === "message" && canonicalEntry.type === "message") {
            copyCodeModeSourceAppend(entry.message, canonicalEntry.message, getCodeModeSourceAppend(options), (source) => source);
        }
        const activeBranchAppend = !this.pendingDeliberateAppend &&
            this.appendMode !== "side" &&
            !isSessionTranscriptSideAppendEntry(canonicalEntry);
        const persistenceResult = this.persist(canonicalEntry, copyCodeModeSourceAppendOptions(options, {
            ...options,
            ...(activeBranchAppend ? { appendIntent: "active-branch" } : {}),
        }));
        if (persistenceResult && typeof persistenceResult === "object") {
            if (persistenceResult.adoptedMessageId) {
                this.reloadPersistedTranscript();
                const adoptedMessageId = canonicalEntry.type === "message"
                    ? this.resolveCurrentKeyedUserId(canonicalEntry.message)
                    : undefined;
                if (adoptedMessageId !== persistenceResult.adoptedMessageId) {
                    throw new Error(`Session transcript keyed user is outside the current turn: ${persistenceResult.adoptedMessageId}`);
                }
                this.pendingDeliberateAppend = false;
                return persistenceResult.anchor;
            }
        }
        const effectiveParentId = persistenceResult && typeof persistenceResult === "object"
            ? persistenceResult.effectiveParentId
            : persistenceResult;
        if (effectiveParentId !== undefined && effectiveParentId !== canonicalEntry.parentId) {
            this.reloadPersistedTranscript();
            this.pendingDeliberateAppend = false;
            return persistenceResult && typeof persistenceResult === "object"
                ? persistenceResult.anchor
                : undefined;
        }
        if (!isSessionTranscriptSideAppendEntry(canonicalEntry) &&
            canonicalEntry.parentId === this.appendParentId &&
            this.leafId !== this.appendParentId) {
            this.logicalParentsById.set(canonicalEntry.id, this.leafId);
        }
        this.fileEntries.push(canonicalEntry);
        this.byId.set(canonicalEntry.id, canonicalEntry);
        this.appendParentId = canonicalEntry.id;
        this.pendingDeliberateAppend = false;
        if (isSessionTranscriptSideAppendEntry(canonicalEntry)) {
            this.appendMode = "side";
        }
        else {
            this.leafId = canonicalEntry.id;
            this.appendMode = undefined;
        }
        return persistenceResult && typeof persistenceResult === "object"
            ? persistenceResult.anchor
            : undefined;
    }
    resolveCurrentKeyedUserId(message) {
        if (message.role !== "user" ||
            !("idempotencyKey" in message) ||
            typeof message.idempotencyKey !== "string" ||
            message.idempotencyKey.length === 0) {
            return undefined;
        }
        let parent = this.appendParentId ? this.byId.get(this.appendParentId) : undefined;
        let remainingAncestors = this.byId.size;
        // Compaction rewrites context without consuming the current user turn.
        // Stop at message and reset boundaries so old keyed turns stay closed.
        while (parent &&
            remainingAncestors-- > 0 &&
            (isSessionContextMetadataEntry(parent) || parent.type === "compaction")) {
            parent = parent.parentId ? this.byId.get(parent.parentId) : undefined;
        }
        if (parent?.type === "message" &&
            parent.message.role === "user" &&
            "idempotencyKey" in parent.message &&
            parent.message.idempotencyKey === message.idempotencyKey) {
            return parent.id;
        }
        return undefined;
    }
    appendMessage(message, options) {
        return this.appendMessageWithTranscriptAnchor(message, options).entryId;
    }
    appendMessageWithTranscriptAnchor(message, options) {
        if (message.role === "assistant") {
            applyAssistantDeliveryDirectives(message);
        }
        if (options?.idempotencyLookup !== "caller-checked") {
            const currentUserId = this.resolveCurrentKeyedUserId(message);
            if (currentUserId) {
                const anchor = this.persistenceTarget
                    ? readActiveTranscriptEntryAnchor({
                        ...this.persistenceTarget,
                        entryId: currentUserId,
                    })
                    : undefined;
                if (this.persistenceTarget && !anchor) {
                    throw new Error(`Session transcript anchor was not returned: ${currentUserId}`);
                }
                return { entryId: currentUserId, ...(anchor ? { anchor } : {}) };
            }
        }
        const entry = {
            type: "message",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            message,
        };
        const anchor = this.appendEntry(entry, options);
        return {
            entryId: this.resolveCurrentKeyedUserId(message) ?? entry.id,
            ...(anchor ? { anchor } : {}),
        };
    }
    appendThinkingLevelChange(thinkingLevel) {
        const entry = {
            type: "thinking_level_change",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            thinkingLevel,
        };
        this.appendEntry(entry);
        return entry.id;
    }
    appendModelChange(provider, modelId) {
        const entry = {
            type: "model_change",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            provider,
            modelId,
        };
        this.appendEntry(entry);
        return entry.id;
    }
    appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromHook) {
        const entry = {
            type: "compaction",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            summary,
            firstKeptEntryId,
            tokensBefore,
            details,
            fromHook,
        };
        this.appendEntry(entry, {
            invalidateSerializedPrefixCache: fromHook === true || details !== undefined,
        });
        if (this.persistedBoundaryCount !== undefined) {
            this.persistedBoundaryCount += 1;
        }
        return entry.id;
    }
    appendResetBoundary(reason, firstKeptEntryId) {
        const entry = {
            type: "reset",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            reason,
            ...(firstKeptEntryId ? { firstKeptEntryId } : {}),
        };
        this.appendEntry(entry);
        if (this.persistedBoundaryCount !== undefined) {
            this.persistedBoundaryCount += 1;
        }
        return entry.id;
    }
    appendCustomEntry(customType, data) {
        const entry = {
            type: "custom",
            customType,
            data,
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
        };
        this.appendEntry(entry, { invalidateSerializedPrefixCache: true });
        return entry.id;
    }
    appendSessionInfo(name) {
        const entry = {
            type: "session_info",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            name: name.replace(/[\r\n]+/g, " ").trim(),
        };
        this.appendEntry(entry);
        return entry.id;
    }
    getSessionName() {
        for (const entry of this.getEntries().toReversed()) {
            if (entry.type === "session_info") {
                return entry.name?.trim() || undefined;
            }
        }
        return undefined;
    }
    appendCustomMessageEntry(customType, content, display, details) {
        const entry = {
            type: "custom_message",
            customType,
            content,
            display,
            details,
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
        };
        this.appendEntry(entry, { invalidateSerializedPrefixCache: true });
        return entry.id;
    }
    getLeafId() {
        return this.leafId;
    }
    appendLeafControl(params) {
        if (params.targetId !== null && !this.byId.has(params.targetId)) {
            throw new Error(`Entry ${params.targetId} not found`);
        }
        if (params.appendParentId !== null &&
            !this.byId.has(params.appendParentId) &&
            !this.opaqueParentsById.has(params.appendParentId)) {
            throw new Error(`Append parent ${params.appendParentId} not found`);
        }
        const previousLeafId = this.leafId;
        this.leafId = params.targetId;
        const entry = this.createLeafControl(this.appendParentId, params.appendParentId, params.appendMode);
        this.leafId = previousLeafId;
        this.persistRecord(entry);
        this.rememberLeafControl(entry);
        this.leafId = params.targetId;
        this.appendParentId = params.appendParentId;
        this.appendMode = params.appendMode;
        this.pendingDeliberateAppend = false;
        return entry;
    }
    getLeafEntry() {
        return this.leafId ? this.getEntry(this.leafId) : undefined;
    }
    getEntry(id) {
        const entry = this.byId.get(id);
        return entry ? this.normalizeEntryParent(entry) : undefined;
    }
    getChildren(parentId) {
        const children = [];
        for (const entry of this.byId.values()) {
            const normalizedEntry = this.normalizeEntryParent(entry);
            if (normalizedEntry.parentId === parentId) {
                children.push(normalizedEntry);
            }
        }
        return children;
    }
    getLabel(id) {
        return this.labelsById.get(id);
    }
    appendLabelChange(targetId, label) {
        if (!this.byId.has(targetId)) {
            throw new Error(`Entry ${targetId} not found`);
        }
        const entry = {
            type: "label",
            id: generateSessionEntryId(),
            parentId: this.appendParentId,
            timestamp: new Date().toISOString(),
            targetId,
            label,
        };
        this.appendEntry(entry);
        if (label) {
            this.labelsById.set(targetId, label);
            this.labelTimestampsById.set(targetId, entry.timestamp);
        }
        else {
            this.labelsById.delete(targetId);
            this.labelTimestampsById.delete(targetId);
        }
        return entry.id;
    }
    getBranch(fromId) {
        const path = [];
        const seen = new Set();
        let currentId = fromId ?? this.leafId;
        while (currentId && !seen.has(currentId)) {
            seen.add(currentId);
            const current = this.byId.get(currentId);
            if (current) {
                const normalizedCurrent = this.normalizeEntryParent(current);
                path.push(normalizedCurrent);
                currentId = normalizedCurrent.parentId;
            }
            else {
                currentId = this.opaqueParentsById.get(currentId) ?? null;
            }
        }
        path.reverse();
        return path;
    }
    buildSessionContext() {
        return buildCoreSessionContext(this.getBranch());
    }
    getBoundaryCount() {
        return (this.persistedBoundaryCount ??
            this.getBranch().filter((entry) => entry.type === "compaction" || entry.type === "reset")
                .length);
    }
    getHeader() {
        return this.fileEntries.find((entry) => entry.type === "session") ?? null;
    }
    getEntries() {
        return this.fileEntries
            .filter((entry) => entry.type !== "session" && this.byId.has(entry.id))
            .map((entry) => this.normalizeEntryParent(entry));
    }
    getTree() {
        const entries = this.getEntries();
        const nodeMap = new Map();
        const roots = [];
        for (const entry of entries) {
            nodeMap.set(entry.id, {
                entry,
                children: [],
                label: this.labelsById.get(entry.id),
                labelTimestamp: this.labelTimestampsById.get(entry.id),
            });
        }
        for (const entry of entries) {
            const node = nodeMap.get(entry.id);
            const parentId = this.resolveCanonicalParentId(entry.parentId);
            if (parentId === null || parentId === entry.id) {
                roots.push(node);
            }
            else {
                const parent = nodeMap.get(parentId);
                if (parent) {
                    parent.children.push(node);
                }
                else {
                    roots.push(node);
                }
            }
        }
        const stack = [...roots];
        while (stack.length > 0) {
            const node = stack.pop();
            node.children.sort((left, right) => new Date(left.entry.timestamp).getTime() - new Date(right.entry.timestamp).getTime());
            stack.push(...node.children);
        }
        return roots;
    }
    branch(branchFromId) {
        if (!this.byId.has(branchFromId)) {
            this.ensureCompletePersistedHistory();
        }
        const branchTargetId = this.resolveBranchTargetId(branchFromId);
        if (branchTargetId === undefined) {
            throw new Error(`Entry ${branchFromId} not found`);
        }
        this.leafId = branchTargetId;
        this.appendParentId = branchTargetId;
        this.appendMode = undefined;
        this.pendingDeliberateAppend = true;
    }
    resetLeaf() {
        this.leafId = null;
        this.appendParentId = null;
        this.appendMode = undefined;
        this.pendingDeliberateAppend = true;
    }
    branchWithSummary(branchFromId, summary, details, fromHook) {
        if (branchFromId !== null && !this.byId.has(branchFromId)) {
            this.ensureCompletePersistedHistory();
        }
        const branchTargetId = branchFromId === null ? null : this.resolveBranchTargetId(branchFromId);
        if (branchTargetId === undefined) {
            throw new Error(`Entry ${branchFromId} not found`);
        }
        const entry = {
            type: "branch_summary",
            id: generateSessionEntryId(),
            parentId: branchTargetId,
            timestamp: new Date().toISOString(),
            fromId: branchTargetId ?? "root",
            summary,
            details,
            fromHook,
        };
        this.appendEntry(entry, {
            invalidateSerializedPrefixCache: fromHook === true || details !== undefined,
        });
        return entry.id;
    }
}
