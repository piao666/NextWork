import { DistillationErrorCode, DistillationLimits } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { readLegacyOfficeStreams } from './legacyOfficeContainer';

export function validateLegacyWordContainer(buffer: Buffer): void {
  const streams = readLegacyOfficeStreams(buffer, ['WordDocument', '0Table', '1Table']);
  const word = streams.get('WordDocument');
  if (!word || word.length < 0x1aa || word.readUInt16LE(0) !== 0xa5ec) {
    throw new DistillationError(DistillationErrorCode.ParseFailed, 'Invalid legacy Word document');
  }
  const flags = word.readUInt16LE(10);
  if (flags & 0x8100) throw new DistillationError(DistillationErrorCode.ParseFailed, 'Encrypted Word document; upload an unencrypted copy');
  if (!streams.has(flags & 0x0200 ? '1Table' : '0Table')) {
    throw new DistillationError(DistillationErrorCode.ParseFailed, 'Missing legacy Word table');
  }
  const characterCount = [0x4c, 0x50, 0x54, 0x5c, 0x60, 0x64, 0x68].reduce((total, offset) => total + word.readUInt32LE(offset), 0);
  if (characterCount > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
}
