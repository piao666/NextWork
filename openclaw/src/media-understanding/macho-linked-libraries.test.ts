import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDirTracker } from "../../test/helpers/temp-dir.js";
import { readMachOLinkedLibraryPaths } from "./macho-linked-libraries.js";

const tempDirs = createTempDirTracker();

afterEach(() => {
  tempDirs.cleanup();
});

const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;

const LC_LOAD_DYLIB = 0x0c;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_UUID = 0x1b;

/**
 * A real darwin arm64 Mach-O that ships inside the engine's own dependency
 * tree. Byte order mistakes in the hand-built fixtures below are easy to make
 * and invisible, so the parser is also run against something the linker
 * produced.
 */
const realDarwinBinary = fileURLToPath(
  new URL(
    "../../node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-arm64/darwin-modifiers.node",
    import.meta.url,
  ),
);

function uint32Writer(buffer: Buffer, littleEndian: boolean) {
  return (value: number, offset: number) =>
    littleEndian ? buffer.writeUInt32LE(value, offset) : buffer.writeUInt32BE(value, offset);
}

function buildDylibCommand(name: string, command: number, littleEndian: boolean): Buffer {
  const nameBytes = Buffer.from(`${name}\0`, "utf8");
  const size = 24 + nameBytes.length;
  const buffer = Buffer.alloc(size);
  const write = uint32Writer(buffer, littleEndian);
  write(command, 0);
  write(size, 4);
  write(24, 8); // name offset, relative to the start of this load command
  write(0, 12); // timestamp
  write(0x10000, 16); // current version
  write(0x10000, 20); // compatibility version
  nameBytes.copy(buffer, 24);
  return buffer;
}

function buildUuidCommand(littleEndian: boolean): Buffer {
  const buffer = Buffer.alloc(24);
  const write = uint32Writer(buffer, littleEndian);
  write(LC_UUID, 0);
  write(24, 4);
  return buffer;
}

function buildThin(params: {
  cputype: number;
  commands: Buffer[];
  littleEndian?: boolean;
  is64Bit?: boolean;
}): Buffer {
  const littleEndian = params.littleEndian ?? true;
  const is64Bit = params.is64Bit ?? true;
  const headerSize = is64Bit ? 32 : 28;
  const totalCommandBytes = params.commands.reduce((sum, command) => sum + command.length, 0);

  const header = Buffer.alloc(headerSize);
  // MH_MAGIC read big-endian off disk; a little-endian file stores the CIGAM
  // byte order, so writing the big-endian value reproduces the on-disk bytes.
  const magic = littleEndian
    ? is64Bit
      ? 0xcffaedfe
      : 0xcefaedfe
    : is64Bit
      ? 0xfeedfacf
      : 0xfeedface;
  header.writeUInt32BE(magic, 0);
  const write = uint32Writer(header, littleEndian);
  write(params.cputype, 4);
  write(0, 8); // cpusubtype
  write(2, 12); // filetype = MH_EXECUTE
  write(params.commands.length, 16);
  write(totalCommandBytes, 20);
  write(0, 24);
  return Buffer.concat([header, ...params.commands]);
}

function buildFat(slices: { cputype: number; data: Buffer }[], fat64 = false): Buffer {
  const archSize = fat64 ? 32 : 20;
  const header = Buffer.alloc(8);
  header.writeUInt32BE(fat64 ? 0xcafebabf : 0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);

  const table = Buffer.alloc(slices.length * archSize);
  const body: Buffer[] = [];
  let cursor = 8 + table.length;
  slices.forEach((slice, index) => {
    const entry = table.subarray(index * archSize, (index + 1) * archSize);
    entry.writeUInt32BE(slice.cputype, 0);
    entry.writeUInt32BE(0, 4);
    if (fat64) {
      entry.writeBigUInt64BE(BigInt(cursor), 8);
      entry.writeBigUInt64BE(BigInt(slice.data.length), 16);
      entry.writeUInt32BE(12, 24); // align
      entry.writeUInt32BE(0, 28); // reserved
    } else {
      entry.writeUInt32BE(cursor, 8);
      entry.writeUInt32BE(slice.data.length, 12);
      entry.writeUInt32BE(12, 16); // align
    }
    body.push(slice.data);
    cursor += slice.data.length;
  });

  return Buffer.concat([header, table, ...body]);
}

async function writeBinary(data: Buffer): Promise<string> {
  const filePath = path.join(tempDirs.make("openclaw-macho-"), "fixture.bin");
  await fs.writeFile(filePath, data);
  return filePath;
}

describe("Mach-O linked library parsing", () => {
  it("writes the little-endian magic as CIGAM in the fixture bytes", () => {
    const thin = buildThin({ cputype: CPU_TYPE_ARM64, commands: [] });
    expect([...thin.subarray(0, 4)]).toEqual([0xcf, 0xfa, 0xed, 0xfe]);
  });

  it("reads dylib install names from a thin 64-bit binary", async () => {
    const filePath = await writeBinary(
      buildThin({
        cputype: CPU_TYPE_ARM64,
        commands: [
          buildDylibCommand("@rpath/libggml-metal.dylib", LC_LOAD_DYLIB, true),
          buildDylibCommand("/usr/lib/libSystem.B.dylib", LC_LOAD_DYLIB, true),
        ],
      }),
    );

    await expect(readMachOLinkedLibraryPaths(filePath)).resolves.toEqual([
      "@rpath/libggml-metal.dylib",
      "/usr/lib/libSystem.B.dylib",
    ]);
  });

  it("reads a big-endian 32-bit binary", async () => {
    const filePath = await writeBinary(
      buildThin({
        cputype: 18, // CPU_TYPE_POWERPC
        littleEndian: false,
        is64Bit: false,
        commands: [buildDylibCommand("/usr/lib/libSystem.B.dylib", LC_LOAD_DYLIB, false)],
      }),
    );

    await expect(readMachOLinkedLibraryPaths(filePath)).resolves.toEqual([
      "/usr/lib/libSystem.B.dylib",
    ]);
  });

  it("merges and de-duplicates dylibs across universal slices", async () => {
    const filePath = await writeBinary(
      buildFat([
        {
          cputype: CPU_TYPE_X86_64,
          data: buildThin({
            cputype: CPU_TYPE_X86_64,
            commands: [buildDylibCommand("/usr/lib/libSystem.B.dylib", LC_LOAD_DYLIB, true)],
          }),
        },
        {
          cputype: CPU_TYPE_ARM64,
          data: buildThin({
            cputype: CPU_TYPE_ARM64,
            commands: [
              buildDylibCommand("/usr/lib/libSystem.B.dylib", LC_LOAD_DYLIB, true),
              buildDylibCommand("@rpath/libggml-metal.dylib", LC_LOAD_WEAK_DYLIB, true),
            ],
          }),
        },
      ]),
    );

    await expect(readMachOLinkedLibraryPaths(filePath)).resolves.toEqual([
      "/usr/lib/libSystem.B.dylib",
      "@rpath/libggml-metal.dylib",
    ]);
  });

  it("ignores load commands that do not name a dylib", async () => {
    const filePath = await writeBinary(
      buildThin({ cputype: CPU_TYPE_ARM64, commands: [buildUuidCommand(true)] }),
    );

    await expect(readMachOLinkedLibraryPaths(filePath)).resolves.toEqual([]);
  });

  it("returns nothing for a file that is not Mach-O", async () => {
    const filePath = await writeBinary(Buffer.from("#!/bin/sh\necho hello\n"));

    await expect(readMachOLinkedLibraryPaths(filePath)).resolves.toEqual([]);
  });

  it.skipIf(!existsSync(realDarwinBinary))(
    "reads the linked libraries of a real darwin arm64 binary",
    async () => {
      const linked = await readMachOLinkedLibraryPaths(realDarwinBinary);
      expect(linked).toContain("/usr/lib/libSystem.B.dylib");
    },
  );
});