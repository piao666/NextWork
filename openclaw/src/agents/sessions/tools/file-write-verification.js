export async function verifyPersistedUtf8File(absolutePath, content, operations) {
    // Success receipts must prove the same regular-file bytes across local and delegated writes.
    // Compare encoded bytes because UTF-8 writes normalize invalid surrogate code units.
    const expectedContent = Buffer.from(content, "utf8");
    const stat = await operations.statFile(absolutePath).catch(() => null);
    if (!stat || stat.type !== "file" || stat.size !== expectedContent.byteLength) {
        return false;
    }
    const readback = await operations.readFile(absolutePath).catch(() => undefined);
    if (readback === undefined) {
        return false;
    }
    const persistedContent = Buffer.isBuffer(readback) ? readback : Buffer.from(readback, "utf8");
    return persistedContent.equals(expectedContent);
}
