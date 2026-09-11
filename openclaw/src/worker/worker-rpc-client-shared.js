export function fenceForOwnershipError(connection, response) {
    const reason = response.details.reason;
    if (reason === "epoch-mismatch" || reason === "owner-epoch-mismatch") {
        connection.fence("owner-epoch-mismatch");
    }
    else if (reason === "credential-replaced") {
        connection.fence("credential-replaced");
    }
}
export function isTerminalConnection(connection) {
    return (connection.state.kind === "fenced" ||
        connection.state.kind === "failed" ||
        connection.state.kind === "stopped");
}
