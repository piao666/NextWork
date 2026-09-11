/** Presence namespaces come from recorded identity, never display metadata or raw-id shape. */
export function presenceUserKey(user) {
    return user.identity ? `profile:${user.identity.id}` : `raw:${user.id}`;
}
