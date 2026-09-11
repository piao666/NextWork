export async function readFileRangeAsync(fileHandle, position, length) {
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
        const { bytesRead } = await fileHandle.read(buffer, offset, length - offset, position + offset);
        if (bytesRead <= 0) {
            break;
        }
        offset += bytesRead;
    }
    return offset === length ? buffer : buffer.subarray(0, offset);
}
