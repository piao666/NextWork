import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { parseRfbVersionBanner } from "./rfb-probe.js";
const RFB_VERSION_BYTES = 12;
const RFB_3_8_VERSION = Buffer.from("RFB 003.008\n", "ascii");
const RFB_SECURITY_NONE = 1;
const RFB_SECURITY_VNC = 2;
const RFB_SECURITY_ARD = 30;
const MAX_ARD_KEY_BYTES = 1024;
const MAX_REASON_BYTES = 64 * 1024;
const DEFAULT_PREAUTH_TIMEOUT_MS = 10000;
export class RfbPreauthTimeoutError extends Error {
    constructor() {
        super("RFB authentication negotiation timed out");
        this.name = "RfbPreauthTimeoutError";
    }
}
function abortReason(signal) {
    return signal.reason instanceof Error
        ? signal.reason
        : new Error("RFB authentication negotiation aborted");
}
/** Exact-byte queue shared by stream and WebSocket handshake adapters. */
export class RfbPreauthBuffer {
    buffered = Buffer.alloc(0);
    failure;
    waiters = new Set();
    push(chunk) {
        this.buffered = Buffer.concat([this.buffered, chunk]);
        this.wake();
    }
    fail(error) {
        this.failure = error;
        this.wake();
    }
    wake() {
        for (const waiter of this.waiters) {
            waiter();
        }
        this.waiters.clear();
    }
    async waitForData(signal) {
        if (signal.aborted) {
            throw abortReason(signal);
        }
        await new Promise((resolve, reject) => {
            const cleanup = () => {
                this.waiters.delete(onWake);
                signal.removeEventListener("abort", onAbort);
            };
            const onWake = () => {
                cleanup();
                resolve();
            };
            const onAbort = () => {
                cleanup();
                reject(abortReason(signal));
            };
            this.waiters.add(onWake);
            signal.addEventListener("abort", onAbort, { once: true });
        });
    }
    async readExactly(length, signal) {
        while (this.buffered.length < length) {
            if (this.failure) {
                throw this.failure;
            }
            await this.waitForData(signal);
        }
        const value = this.buffered.subarray(0, length);
        this.buffered = this.buffered.subarray(length);
        return value;
    }
    takeBuffered() {
        const value = this.buffered;
        this.buffered = Buffer.alloc(0);
        return value;
    }
}
class StreamRfbPreauthPeer {
    stream;
    reader = new RfbPreauthBuffer();
    onData = (chunk) => this.reader.push(chunk);
    onEnd = () => {
        this.reader.fail(new Error("RFB peer closed during authentication negotiation"));
    };
    onError = (error) => {
        this.reader.fail(error);
    };
    constructor(stream) {
        this.stream = stream;
        stream.on("data", this.onData);
        stream.once("end", this.onEnd);
        stream.once("close", this.onEnd);
        stream.once("error", this.onError);
    }
    async readExactly(length, signal) {
        return await this.reader.readExactly(length, signal);
    }
    async write(buffer, signal) {
        if (signal.aborted) {
            throw abortReason(signal);
        }
        await new Promise((resolve, reject) => {
            const cleanup = () => signal.removeEventListener("abort", onAbort);
            const onAbort = () => {
                cleanup();
                reject(abortReason(signal));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            this.stream.write(buffer, (error) => {
                cleanup();
                if (error) {
                    reject(error);
                }
                else {
                    resolve();
                }
            });
        });
    }
    dispose() {
        this.stream.off("data", this.onData);
        this.stream.off("end", this.onEnd);
        this.stream.off("close", this.onEnd);
        this.stream.off("error", this.onError);
    }
}
async function readReason(peer, signal) {
    const length = (await peer.readExactly(4, signal)).readUInt32BE(0);
    if (length === 0) {
        return "";
    }
    if (length > MAX_REASON_BYTES) {
        throw new Error("RFB failure reason is too large");
    }
    return (await peer.readExactly(length, signal)).toString("utf8");
}
async function selectSecurityType(params) {
    if (params.protocolMinor < 7) {
        const selected = (await params.peer.readExactly(4, params.signal)).readUInt32BE(0);
        if (selected === 0) {
            const reason = await readReason(params.peer, params.signal);
            throw new Error(`RFB server rejected security negotiation${reason ? `: ${reason}` : ""}`);
        }
        if (selected !== params.requiredType) {
            throw new Error(`RFB server selected security type ${selected}, want ${params.requiredType}`);
        }
        return;
    }
    const count = (await params.peer.readExactly(1, params.signal))[0] ?? 0;
    if (count === 0) {
        const reason = await readReason(params.peer, params.signal);
        throw new Error(`RFB server rejected security negotiation${reason ? `: ${reason}` : ""}`);
    }
    const offered = await params.peer.readExactly(count, params.signal);
    if (!offered.includes(params.requiredType)) {
        throw new Error(`RFB server did not offer required security type ${params.requiredType} (offered ${[
            ...offered,
        ].join(", ")})`);
    }
    await params.peer.write(Buffer.from([params.requiredType]), params.signal);
}
function bufferToBigInt(value) {
    return value.length === 0 ? 0n : BigInt(`0x${value.toString("hex")}`);
}
function leftPadBigInt(value, length) {
    const hex = value.toString(16).padStart(2, "0");
    let bytes = Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, "hex");
    if (bytes.length > length) {
        bytes = bytes.subarray(bytes.length - length);
    }
    const output = Buffer.alloc(length);
    bytes.copy(output, length - bytes.length);
    return output;
}
function modularExponentiation(base, exponent, modulus) {
    if (modulus <= 0n) {
        throw new Error("invalid ARD Diffie-Hellman modulus");
    }
    let result = 1n;
    let factor = base % modulus;
    let power = exponent;
    while (power > 0n) {
        if ((power & 1n) === 1n) {
            result = (result * factor) % modulus;
        }
        factor = (factor * factor) % modulus;
        power >>= 1n;
    }
    return result;
}
function buildArdCredentialsBlock(username, password) {
    const block = randomBytes(128);
    const usernameBytes = Buffer.from(username, "utf8").subarray(0, 63);
    const passwordBytes = Buffer.from(password, "utf8").subarray(0, 63);
    usernameBytes.copy(block, 0);
    block[usernameBytes.length] = 0;
    passwordBytes.copy(block, 64);
    block[64 + passwordBytes.length] = 0;
    return block;
}
function encryptAesEcb(key, plaintext) {
    const cipher = createCipheriv("aes-128-ecb", key, null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}
async function negotiateArdAuth(params) {
    const header = await params.peer.readExactly(4, params.signal);
    const keyLength = header.readUInt16BE(2);
    if (keyLength < 1 || keyLength > MAX_ARD_KEY_BYTES) {
        throw new Error(`invalid ARD key length ${keyLength}`);
    }
    const dhParameters = await params.peer.readExactly(keyLength * 2, params.signal);
    const generator = bufferToBigInt(header.subarray(0, 2));
    const modulus = bufferToBigInt(dhParameters.subarray(0, keyLength));
    const serverPublic = bufferToBigInt(dhParameters.subarray(keyLength));
    if (generator === 0n || modulus === 0n || serverPublic === 0n) {
        throw new Error("invalid ARD Diffie-Hellman parameters");
    }
    const privateKey = bufferToBigInt(randomBytes(keyLength));
    const clientPublic = modularExponentiation(generator, privateKey, modulus);
    const shared = modularExponentiation(serverPublic, privateKey, modulus);
    // MD5 and AES-ECB are mandated by ARD/RFB wire compatibility; they do not protect stored data.
    const key = createHash("md5").update(leftPadBigInt(shared, keyLength)).digest();
    const encryptedCredentials = encryptAesEcb(key, buildArdCredentialsBlock(params.credentials.username, params.credentials.password));
    await params.peer.write(Buffer.concat([encryptedCredentials, leftPadBigInt(clientPublic, keyLength)]), params.signal);
}
function reverseByteBits(value) {
    let input = value;
    let output = 0;
    for (let index = 0; index < 8; index += 1) {
        output = (output << 1) | (input & 1);
        input >>= 1;
    }
    return output;
}
function buildVncAuthResponse(password, challenge) {
    const key = Buffer.alloc(8);
    Buffer.from(password, "utf8").copy(key, 0, 0, 8);
    for (let index = 0; index < key.length; index += 1) {
        key[index] = reverseByteBits(key[index] ?? 0);
    }
    // RFB mandates single DES. EDE with K1=K2 is the same primitive on OpenSSL builds without des-ecb.
    const cipher = createCipheriv("des-ede", Buffer.concat([key, key]), null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(challenge), cipher.final()]);
}
async function negotiateVncAuth(params) {
    if (!params.password) {
        throw new Error("VNC password is required");
    }
    const challenge = await params.peer.readExactly(16, params.signal);
    await params.peer.write(buildVncAuthResponse(params.password, challenge), params.signal);
}
async function readSecurityResult(peer, signal) {
    const status = (await peer.readExactly(4, signal)).readUInt32BE(0);
    if (status === 0) {
        return;
    }
    let reason = "";
    try {
        reason = await readReason(peer, signal);
    }
    catch {
        // Older servers may close immediately after the status word.
    }
    throw new Error(reason
        ? `RFB authentication failed: ${reason}`
        : `RFB authentication failed with status ${status}`);
}
async function negotiateServer(params) {
    if (params.preauth.auth === "ard-account" &&
        (!params.preauth.credentials.username || !params.preauth.credentials.password)) {
        throw new Error("ARD account username and password are required");
    }
    const banner = await params.peer.readExactly(RFB_VERSION_BYTES, params.signal);
    const version = parseRfbVersionBanner(banner);
    if (version.kind !== "rfb") {
        throw new Error(`unsupported RFB protocol version ${JSON.stringify(version.banner)}`);
    }
    await params.peer.write(version.reply, params.signal);
    const requiredType = params.preauth.auth === "ard-account" ? RFB_SECURITY_ARD : RFB_SECURITY_VNC;
    await selectSecurityType({
        peer: params.peer,
        protocolMinor: version.minor,
        requiredType,
        signal: params.signal,
    });
    if (params.preauth.auth === "ard-account") {
        await negotiateArdAuth({
            peer: params.peer,
            credentials: params.preauth.credentials,
            signal: params.signal,
        });
    }
    else {
        await negotiateVncAuth({
            peer: params.peer,
            password: params.preauth.credentials.password,
            signal: params.signal,
        });
    }
    await readSecurityResult(params.peer, params.signal);
}
async function synthesizeBrowserHandshake(browser, signal) {
    await browser.write(RFB_3_8_VERSION, signal);
    const version = await browser.readExactly(RFB_VERSION_BYTES, signal);
    if (!version.equals(RFB_3_8_VERSION)) {
        throw new Error("RFB browser did not accept protocol version 3.8");
    }
    await browser.write(Buffer.from([1, RFB_SECURITY_NONE]), signal);
    const selected = await browser.readExactly(1, signal);
    if (selected[0] !== RFB_SECURITY_NONE) {
        throw new Error("RFB browser did not select no authentication");
    }
    await browser.write(Buffer.alloc(4), signal);
}
/** Authenticates the Gateway to an RFB server, then exposes a synthetic None handshake. */
export async function preauthenticateRfb(params) {
    const server = new StreamRfbPreauthPeer(params.server);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new RfbPreauthTimeoutError()), params.timeoutMs ?? DEFAULT_PREAUTH_TIMEOUT_MS);
    timeout.unref?.();
    try {
        await negotiateServer({ peer: server, preauth: params.preauth, signal: controller.signal });
        await synthesizeBrowserHandshake(params.browser, controller.signal);
    }
    finally {
        clearTimeout(timeout);
        server.dispose();
    }
}
