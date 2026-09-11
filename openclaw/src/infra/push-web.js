// Stores and verifies web push subscriptions and delivery payloads.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expectDefined, normalizeOptionalString } from "@openclaw/normalization-core";
import { resolveStateDir } from "../config/paths.js";
import { createLazyRuntimeModule } from "../shared/lazy-runtime.js";
import { WebPushSubscriptionBindingError, createWebPushVapidKeyPair, deleteBoundWebPushSubscription, deleteWebPushSubscriptionIfCurrent, hashWebPushEndpoint, insertVapidKeyPairIfAbsent, isValidWebPushEndpoint, isValidWebPushKey, listBoundWebPushSubscriptions, findBoundWebPushSubscriptionByEndpoint, listWebPushSubscriptions, readPersistedVapidKeyPair, upsertWebPushSubscription, setWebPushSubscriptionPreferences, DEFAULT_WEB_PUSH_VAPID_SUBJECT, } from "./push-web-store.js";
// --- Constants ---
const LEGACY_WEB_PUSH_PATHS = ["push/web-push-subscriptions.json", "push/vapid-keys.json"];
export { WebPushSubscriptionBindingError, findBoundWebPushSubscriptionByEndpoint, listBoundWebPushSubscriptions, setWebPushSubscriptionPreferences, };
export { deleteWebPushApprovalDeliveryTargets, listTerminalWebPushApprovalDeliveryIds, listWebPushApprovalDeliveryTargets, prepareWebPushApprovalDeliveries, } from "./push-web-store.js";
const loadWebPushRuntime = createLazyRuntimeModule(() => import("web-push").then((mod) => mod.default ?? mod));
function legacyWebPushPathMayExist(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    }
    catch (error) {
        // Only a definite absence permits creating a new signing identity.
        return error.code !== "ENOENT";
    }
}
// Production callers run under the Gateway's lifetime state/config lock. Doctor must
// acquire those same locks before claiming legacy files, so this check remains stable
// through the following SQLite operation or asynchronous delivery fan-out.
function assertLegacyWebPushMigrationComplete(baseDir) {
    const stateDir = baseDir ?? resolveStateDir();
    const pendingLegacyPath = LEGACY_WEB_PUSH_PATHS.find((relativePath) => {
        const sourcePath = path.join(stateDir, relativePath);
        return (legacyWebPushPathMayExist(sourcePath) ||
            legacyWebPushPathMayExist(`${sourcePath}.doctor-importing`));
    });
    if (pendingLegacyPath) {
        throw new Error(`legacy Web Push state requires migration; run \`openclaw doctor --fix\` before using Web Push`);
    }
}
// --- VAPID keys ---
export async function resolveVapidKeys(baseDir) {
    assertLegacyWebPushMigrationComplete(baseDir);
    // Env vars take precedence — allows operators to share a stable VAPID
    // identity across multiple gateway instances.
    const envPublic = resolveVapidPublicKeyFromEnv();
    const envPrivate = resolveVapidPrivateKeyFromEnv();
    if (envPublic && envPrivate) {
        return {
            publicKey: envPublic,
            privateKey: envPrivate,
            subject: resolveVapidSubjectFromEnv(),
        };
    }
    const existing = readPersistedVapidKeyPair(baseDir);
    if (existing) {
        return { ...existing, subject: resolveVapidSubjectFromEnv() };
    }
    // Generation can race across gateway processes. SQLite selects one durable
    // identity, then every contender returns that committed keypair.
    const webPush = await loadWebPushRuntime();
    const keys = webPush.generateVAPIDKeys();
    const pair = insertVapidKeyPairIfAbsent({
        candidate: createWebPushVapidKeyPair(keys.publicKey, keys.privateKey, resolveVapidSubjectFromEnv()),
        nowMs: Date.now(),
        stateDir: baseDir,
    });
    return { ...pair, subject: resolveVapidSubjectFromEnv() };
}
function resolveVapidSubjectFromEnv() {
    return (normalizeOptionalString(process.env.OPENCLAW_VAPID_SUBJECT) ?? DEFAULT_WEB_PUSH_VAPID_SUBJECT);
}
function resolveVapidPublicKeyFromEnv() {
    return normalizeOptionalString(process.env.OPENCLAW_VAPID_PUBLIC_KEY);
}
function resolveVapidPrivateKeyFromEnv() {
    return normalizeOptionalString(process.env.OPENCLAW_VAPID_PRIVATE_KEY);
}
export async function registerWebPushSubscription(params) {
    const { endpoint, keys, baseDir } = params;
    if (!isValidWebPushEndpoint(endpoint)) {
        throw new Error("invalid push subscription endpoint: must be an HTTPS URL under 2048 chars");
    }
    if (!isValidWebPushKey(keys.p256dh) || !isValidWebPushKey(keys.auth)) {
        throw new Error("invalid push subscription keys: must be non-empty strings under 512 chars");
    }
    assertLegacyWebPushMigrationComplete(baseDir);
    return upsertWebPushSubscription({
        endpointHash: hashWebPushEndpoint(endpoint),
        endpoint,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        binding: params.binding,
        candidateSubscriptionId: randomUUID(),
        nowMs: Date.now(),
        stateDir: baseDir,
    });
}
export async function clearBoundWebPushSubscription(params) {
    assertLegacyWebPushMigrationComplete(params.baseDir);
    return deleteBoundWebPushSubscription({
        ...params,
        endpointHash: hashWebPushEndpoint(params.endpoint),
        stateDir: params.baseDir,
    });
}
function applyVapidDetails(webPush, keys) {
    webPush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
}
async function sendPreparedWebPushNotification(webPush, subscription, payload, deliveryOptions) {
    const pushSubscription = {
        endpoint: subscription.endpoint,
        keys: {
            p256dh: subscription.keys.p256dh,
            auth: subscription.keys.auth,
        },
    };
    try {
        const result = await webPush.sendNotification(pushSubscription, JSON.stringify(payload), deliveryOptions);
        return {
            ok: true,
            subscriptionId: subscription.subscriptionId,
            statusCode: result.statusCode,
        };
    }
    catch (err) {
        const statusCode = typeof err === "object" && err !== null && "statusCode" in err
            ? err.statusCode
            : undefined;
        const message = typeof err === "object" && err !== null && "message" in err
            ? err.message
            : "unknown error";
        return {
            ok: false,
            subscriptionId: subscription.subscriptionId,
            statusCode,
            error: message,
        };
    }
}
async function sendPreparedWebPushNotifications(params) {
    const { subscriptions, webPush } = params;
    if (subscriptions.length === 0) {
        return [];
    }
    const results = await Promise.allSettled(subscriptions.map((subscription) => sendPreparedWebPushNotification(webPush, subscription, params.payload, params.deliveryOptions)));
    const mapped = results.map((r, i) => r.status === "fulfilled"
        ? r.value
        : {
            ok: false,
            subscriptionId: expectDefined(subscriptions[i], "subscriptions entry at i")
                .subscriptionId,
            error: r.reason instanceof Error ? r.reason.message : "unknown error",
        });
    // Clean up expired subscriptions (HTTP 410 Gone or 404 Not Found) per Web Push spec.
    const expiredSubscriptions = mapped
        .map((result, i) => ({ result, sub: subscriptions[i] }))
        .filter(({ result }) => !result.ok && (result.statusCode === 410 || result.statusCode === 404))
        .map(({ sub }) => expectDefined(sub, "push web sub"));
    for (const subscription of expiredSubscriptions) {
        try {
            assertLegacyWebPushMigrationComplete(params.baseDir);
            deleteWebPushSubscriptionIfCurrent({
                endpointHash: hashWebPushEndpoint(subscription.endpoint),
                subscription,
                stateDir: params.baseDir,
            });
        }
        catch {
            // Delivery already completed. Cleanup stays best-effort so callers do not retry valid sends.
        }
    }
    return mapped;
}
/** Prepares transport state so callers can perform final authorization immediately before send. */
export async function prepareWebPushNotificationSender(baseDir) {
    assertLegacyWebPushMigrationComplete(baseDir);
    const vapidKeys = await resolveVapidKeys(baseDir);
    const webPush = await loadWebPushRuntime();
    applyVapidDetails(webPush, vapidKeys);
    return (params) => sendPreparedWebPushNotifications({ ...params, webPush, baseDir });
}
export async function broadcastWebPush(payload, baseDir) {
    assertLegacyWebPushMigrationComplete(baseDir);
    const subscriptions = listWebPushSubscriptions(baseDir);
    if (subscriptions.length === 0) {
        return [];
    }
    const send = await prepareWebPushNotificationSender(baseDir);
    return await send({ subscriptions, payload });
}
