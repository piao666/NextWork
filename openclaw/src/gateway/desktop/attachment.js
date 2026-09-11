import net from "node:net";
export function connectRfbAttachment(attachment) {
    return attachment.kind === "unix-socket"
        ? net.connect(attachment.socketPath)
        : net.connect(attachment.port, attachment.host);
}
