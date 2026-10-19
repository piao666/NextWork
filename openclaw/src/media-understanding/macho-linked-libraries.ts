/**
 * LobsterAI: reads the dynamic libraries a Mach-O binary links against without
 * shelling out to `otool`.
 *
 * `otool` ships with the Xcode Command Line Tools. On a Mac without them,
 * `/usr/bin/otool` is a stub that prints
 * `xcode-select: note: No developer tools were found, requesting install.` and
 * exits non-zero — and macOS also raises a GUI prompt that a `catch` cannot
 * intercept, so the probe both fails and nags the user. The only consumer
 * (`inspectWhisperBackend`) needs nothing more than the linked library names,
 * which live in the `LC_LOAD_DYLIB` family of load commands.
 */

import fs from "node:fs/promises";

// Mach-O magics, written here as they read big-endian from disk. A little-endian
// file (every x86_64 / arm64 binary) stores MH_MAGIC as the CIGAM byte order.
const MACHO_MAGIC_32 = 0xfeedface;
const MACHO_MAGIC_64 = 0xfeedfacf;
const MACHO_CIGAM_32 = 0xcefaedfe;
const MACHO_CIGAM_64 = 0xcffaedfe;
const MACHO_MAGIC_FAT = 0xcafebabe;
const MACHO_MAGIC_FAT_64 = 0xcafebabf;

/** mcmds / sizeofcmds live at these header offsets for both 32- and 64-bit. */
const MACHO_HEADER_LOAD_COMMAND_COUNT_OFFSET = 16;
const MACHO_HEADER_LOAD_COMMAND_BYTES_OFFSET = 20;
const MACHO_HEADER_SIZE_32 = 28;
const MACHO_HEADER_SIZE_64 = 32;

const MACHO_FAT_HEADER_SIZE = 8;
/** Fat arch entries differ only in the offset/size width (20 vs 32 bytes). */
const MACHO_FAT_ARCH_SIZE_32 = 20;
const MACHO_FAT_ARCH_SIZE_64 = 32;
const MACHO_FAT_SLICE_OFFSET_32 = 8;
const MACHO_FAT_SLICE_OFFSET_64 = 8;

const MACHO_LC_LOAD_DYLIB = 0x0c;
const MACHO_LC_LOAD_WEAK_DYLIB = 0x80000018;
const MACHO_LC_REEXPORT_DYLIB = 0x8000001f;
/** cmd + cmdsize + name offset + timestamp + current/compat version. */
const MACHO_DYLIB_COMMAND_HEADER_SIZE = 24;

/** Universal binaries hold a handful of slices; more than this is a corrupt header. */
const MACHO_FAT_SLICE_LIMIT = 64;
/** Load-command tables are small; this only guards against a bogus sizeofcmds. */
const MACHO_MAX_LOAD_COMMAND_BYTES = 8 * 1024 * 1024;

function readUint32(buffer: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
}

async function readSliceLibraryPaths(handle: fs.FileHandle, sliceOffset: number): Promise<string[]> {
  const header = Buffer.alloc(MACHO_HEADER_SIZE_64);
  const headerRead = await handle.read(header, 0, header.length, sliceOffset);
  if (headerRead.bytesRead < MACHO_HEADER_SIZE_32) {
    return [];
  }

  const magic = header.readUInt32BE(0);
  const recognized =
    magic === MACHO_MAGIC_32 ||
    magic === MACHO_MAGIC_64 ||
    magic === MACHO_CIGAM_32 ||
    magic === MACHO_CIGAM_64;
  if (!recognized) {
    return [];
  }
  const littleEndian = magic === MACHO_CIGAM_32 || magic === MACHO_CIGAM_64;
  const is64Bit = magic === MACHO_MAGIC_64 || magic === MACHO_CIGAM_64;
  const headerSize = is64Bit ? MACHO_HEADER_SIZE_64 : MACHO_HEADER_SIZE_32;

  const commandCount = readUint32(
    header,
    MACHO_HEADER_LOAD_COMMAND_COUNT_OFFSET,
    littleEndian,
  );
  const commandBytes = readUint32(
    header,
    MACHO_HEADER_LOAD_COMMAND_BYTES_OFFSET,
    littleEndian,
  );
  if (commandCount === 0 || commandBytes === 0 || commandBytes > MACHO_MAX_LOAD_COMMAND_BYTES) {
    return [];
  }

  const commands = Buffer.alloc(commandBytes);
  const commandRead = await handle.read(commands, 0, commandBytes, sliceOffset + headerSize);
  const available = commandRead.bytesRead;

  const names: string[] = [];
  let cursor = 0;
  for (let index = 0; index < commandCount; index += 1) {
    if (cursor + 8 > available) {
      break;
    }
    const command = readUint32(commands, cursor, littleEndian);
    const size = readUint32(commands, cursor + 4, littleEndian);
    if (size < 8 || cursor + size > available) {
      break;
    }
    if (
      command === MACHO_LC_LOAD_DYLIB ||
      command === MACHO_LC_LOAD_WEAK_DYLIB ||
      command === MACHO_LC_REEXPORT_DYLIB
    ) {
      const nameOffset = readUint32(commands, cursor + 8, littleEndian);
      if (nameOffset >= MACHO_DYLIB_COMMAND_HEADER_SIZE && nameOffset < size) {
        const start = cursor + nameOffset;
        const terminator = commands.indexOf(0, start);
        const end = terminator === -1 || terminator > cursor + size ? cursor + size : terminator;
        const name = commands.toString("utf8", start, end).trim();
        if (name.length > 0) {
          names.push(name);
        }
      }
    }
    cursor += size;
  }
  return names;
}

/**
 * Returns the install names of every dylib the binary links against, across all
 * slices of a universal binary. Never throws on malformed input: an unreadable
 * or non-Mach-O file yields an empty list.
 */
export async function readMachOLinkedLibraryPaths(filePath: string): Promise<string[]> {
  const handle = await fs.open(filePath, "r");
  try {
    const fatHeader = Buffer.alloc(MACHO_FAT_HEADER_SIZE);
    const fatRead = await handle.read(fatHeader, 0, fatHeader.length, 0);
    if (fatRead.bytesRead < MACHO_FAT_HEADER_SIZE) {
      return [];
    }

    const magic = fatHeader.readUInt32BE(0);
    if (magic !== MACHO_MAGIC_FAT && magic !== MACHO_MAGIC_FAT_64) {
      return await readSliceLibraryPaths(handle, 0);
    }

    const isFat64 = magic === MACHO_MAGIC_FAT_64;
    const archSize = isFat64 ? MACHO_FAT_ARCH_SIZE_64 : MACHO_FAT_ARCH_SIZE_32;
    const sliceCount = fatHeader.readUInt32BE(4);
    if (sliceCount === 0 || sliceCount > MACHO_FAT_SLICE_LIMIT) {
      return [];
    }

    const table = Buffer.alloc(sliceCount * archSize);
    const tableRead = await handle.read(table, 0, table.length, MACHO_FAT_HEADER_SIZE);
    const readableSlices = Math.floor(tableRead.bytesRead / archSize);

    const names: string[] = [];
    for (let index = 0; index < readableSlices; index += 1) {
      const entry = table.subarray(index * archSize, (index + 1) * archSize);
      const sliceOffset = isFat64
        ? Number(entry.readBigUInt64BE(MACHO_FAT_SLICE_OFFSET_64))
        : entry.readUInt32BE(MACHO_FAT_SLICE_OFFSET_32);
      for (const name of await readSliceLibraryPaths(handle, sliceOffset)) {
        if (!names.includes(name)) {
          names.push(name);
        }
      }
    }
    return names;
  } finally {
    await handle.close().catch(() => {});
  }
}