export class GatewayClientRegistry extends Set {
    #byConnectionId = new Map();
    #nextOrder = 0;
    constructor(clients) {
        super();
        for (const client of clients ?? []) {
            this.add(client);
        }
    }
    add(client) {
        if (!this.has(client)) {
            this.#byConnectionId.set(client.connId, { client, order: this.#nextOrder++ });
        }
        return super.add(client);
    }
    delete(client) {
        if (!super.delete(client)) {
            return false;
        }
        if (this.#byConnectionId.get(client.connId)?.client === client) {
            this.#byConnectionId.delete(client.connId);
        }
        return true;
    }
    clear() {
        super.clear();
        this.#byConnectionId.clear();
    }
    getByConnectionId(connId) {
        return this.#byConnectionId.get(connId)?.client;
    }
    getByConnectionIds(connIds) {
        const indexed = [];
        for (const connId of connIds) {
            const entry = this.#byConnectionId.get(connId);
            if (entry) {
                indexed.push(entry);
            }
        }
        // Targeted fanout keeps authenticated-client insertion order without
        // walking unrelated sockets.
        if (indexed.length > 1) {
            indexed.sort((a, b) => a.order - b.order);
        }
        return indexed.map((entry) => entry.client);
    }
}
