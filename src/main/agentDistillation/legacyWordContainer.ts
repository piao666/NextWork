import { DistillationErrorCode, DistillationLimits } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';

const EntryType = { Empty: 0, Storage: 1, Stream: 2, Root: 5 } as const;
const Sector = { Free: -1, End: -2 } as const;
const compoundSignature = Buffer.from('d0cf11e0a1b11ae1', 'hex');

function requireValid(condition: boolean): asserts condition {
  if (!condition) throw new DistillationError(DistillationErrorCode.ParseFailed, 'Invalid legacy Word container');
}

export function validateLegacyWordContainer(buffer: Buffer): void {
  requireValid(buffer.length >= 512 && buffer.subarray(0, 8).equals(compoundSignature));
  if (buffer.length > DistillationLimits.FileBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
  const version = buffer.readUInt16LE(26);
  const shift = buffer.readUInt16LE(30);
  requireValid(buffer.readUInt16LE(28) === 0xfffe && ((version === 3 && shift === 9) || (version === 4 && shift === 12)));
  requireValid(buffer.readUInt16LE(32) === 6 && buffer.readUInt32LE(56) === 4096);
  const sectorSize = 2 ** shift;
  const sectorCount = Math.floor(buffer.length / sectorSize) - 1;
  requireValid(sectorCount > 0);
  const allocated = new Set<number>();
  const claim = (sector: number): void => {
    requireValid(sector >= 0 && sector < sectorCount && !allocated.has(sector));
    allocated.add(sector);
  };
  const sectorData = (sector: number): Buffer => {
    requireValid(sector >= 0 && sector < sectorCount);
    return buffer.subarray((sector + 1) * sectorSize, (sector + 2) * sectorSize);
  };
  const fatCount = buffer.readUInt32LE(44);
  const difatCount = buffer.readUInt32LE(72);
  const miniFatCount = buffer.readUInt32LE(64);
  requireValid(fatCount > 0 && fatCount <= sectorCount && difatCount <= sectorCount && miniFatCount <= sectorCount);
  const fatSectors: number[] = [];
  const addFatSector = (sector: number): void => {
    if (sector === Sector.Free) return;
    claim(sector);
    fatSectors.push(sector);
    requireValid(fatSectors.length <= fatCount);
  };
  for (let offset = 76; offset < 512; offset += 4) addFatSector(buffer.readInt32LE(offset));
  let difatSector = buffer.readInt32LE(68);
  for (let index = 0; index < difatCount; index++) {
    claim(difatSector);
    const data = sectorData(difatSector);
    for (let offset = 0; offset < sectorSize - 4; offset += 4) addFatSector(data.readInt32LE(offset));
    difatSector = data.readInt32LE(sectorSize - 4);
  }
  requireValid(difatSector === Sector.End || (difatCount === 0 && difatSector === Sector.Free));
  requireValid(fatSectors.length === fatCount);
  const allocationTable = (data: Buffer): number[] => Array.from({ length: data.length / 4 }, (_, index) => data.readInt32LE(index * 4));
  const fat = allocationTable(Buffer.concat(fatSectors.map(sectorData)));
  const chain = (start: number, table: number[], count: number, used: Set<number>): number[] => {
    const result: number[] = [];
    let current = start;
    while (current >= 0) {
      requireValid(current < count && current < table.length && !used.has(current));
      used.add(current);
      result.push(current);
      current = table[current];
    }
    requireValid(current === Sector.End || (result.length === 0 && current === Sector.Free));
    return result;
  };
  const readSectors = (sectors: number[]): Buffer => Buffer.concat(sectors.map(sectorData));
  const directories = readSectors(chain(buffer.readInt32LE(48), fat, sectorCount, allocated));
  requireValid(directories.length >= 128 && directories.length / 128 <= 10000);
  const miniFatSectors = chain(buffer.readInt32LE(60), fat, sectorCount, allocated);
  requireValid(miniFatSectors.length === miniFatCount);
  const miniFat = allocationTable(readSectors(miniFatSectors));
  const entries = Array.from({ length: directories.length / 128 }, (_, index) => {
    const entry = directories.subarray(index * 128, (index + 1) * 128);
    const type = entry[66];
    if (type === EntryType.Empty) return undefined;
    requireValid(type === EntryType.Root || type === EntryType.Storage || type === EntryType.Stream);
    const nameBytes = entry.readUInt16LE(64);
    requireValid(nameBytes >= 2 && nameBytes <= 64 && nameBytes % 2 === 0);
    const size = entry.readUInt32LE(120) + (version === 4 ? entry.readUInt32LE(124) * 2 ** 32 : 0);
    requireValid(size <= buffer.length);
    return { type, name: entry.subarray(0, nameBytes - 2).toString('utf16le'), size,
      start: entry.readInt32LE(116), left: entry.readInt32LE(68), right: entry.readInt32LE(72), child: entry.readInt32LE(76) };
  });
  const root = entries[0];
  requireValid(root?.type === EntryType.Root);
  const pending = [{ index: 0, depth: 0, storage: -1 }];
  const visited = new Set<number>();
  const rootStreams = new Set<number>();
  while (pending.length) {
    const current = pending.pop()!;
    const entry = entries[current.index];
    requireValid(Boolean(entry) && !visited.has(current.index) && current.depth <= 64);
    visited.add(current.index);
    if (current.storage === 0 && entry!.type === EntryType.Stream) rootStreams.add(current.index);
    requireValid(current.index === 0 || entry!.type !== EntryType.Root);
    if (entry!.type === EntryType.Stream) requireValid(entry!.child === Sector.Free);
    for (const [index, storage] of [[entry!.left, current.storage], [entry!.right, current.storage], [entry!.child, current.index]]) {
      if (index !== Sector.Free) {
        requireValid(index >= 0 && index < entries.length);
        pending.push({ index, storage, depth: current.depth + 1 });
      }
    }
  }
  const miniStream = readSectors(chain(root.start, fat, sectorCount, allocated));
  requireValid(miniStream.length >= root.size);
  const miniAllocated = new Set<number>();
  const streams = new Map<string, Buffer>();
  let expanded = 0;
  for (const [index, entry] of entries.entries()) {
    if (!entry) continue;
    requireValid(visited.has(index));
    if (entry.type !== EntryType.Stream) continue;
    expanded += entry.size;
    if (expanded > DistillationLimits.ExpandedBytes) throw new DistillationError(DistillationErrorCode.TooLarge);
    const small = entry.size < 4096;
    const sectors = chain(entry.start, small ? miniFat : fat, small ? Math.ceil(root.size / 64) : sectorCount,
      small ? miniAllocated : allocated);
    requireValid(sectors.length * (small ? 64 : sectorSize) >= entry.size);
    if (rootStreams.has(index) && (entry.name === 'WordDocument' || entry.name === '0Table' || entry.name === '1Table')) {
      requireValid(!streams.has(entry.name));
      streams.set(entry.name, (small ? Buffer.concat(sectors.map(sector => miniStream.subarray(sector * 64, (sector + 1) * 64)))
        : readSectors(sectors)).subarray(0, entry.size));
    }
  }
  const word = streams.get('WordDocument');
  requireValid(Boolean(word) && word!.length >= 0x1aa && word!.readUInt16LE(0) === 0xa5ec);
  const flags = word!.readUInt16LE(10);
  if (flags & 0x8100) throw new DistillationError(DistillationErrorCode.ParseFailed, 'Encrypted Word document; upload an unencrypted copy');
  requireValid(streams.has(flags & 0x0200 ? '1Table' : '0Table'));
  const characterCount = [0x4c, 0x50, 0x54, 0x5c, 0x60, 0x64, 0x68].reduce((total, offset) => total + word!.readUInt32LE(offset), 0);
  if (characterCount > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
}
