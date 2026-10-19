const fs = require('node:fs');
const path = require('node:path');

function setWelcomeGifPause(input) {
  const output = Buffer.from(input);
  if (!['GIF87a', 'GIF89a'].includes(output.toString('ascii', 0, 6))) {
    throw new Error('Expected a GIF image.');
  }
  let offset = 13;
  if (output[10] & 0x80) offset += 3 * 2 ** ((output[10] & 7) + 1);
  let lastDelayOffset = null;
  let pendingDelayOffset = null;
  const skipSubBlocks = () => {
    while (offset < output.length) {
      const size = output[offset++];
      if (size === 0) return;
      offset += size;
    }
    throw new Error('Truncated GIF sub-blocks.');
  };
  while (offset < output.length) {
    const blockType = output[offset++];
    if (blockType === 0x3b) {
      if (lastDelayOffset === null) throw new Error('Missing final frame delay.');
      output.writeUInt16LE(1004, lastDelayOffset);
      return output;
    }
    if (blockType === 0x21) {
      const label = output[offset++];
      if (label === 0xf9) {
        if (output[offset] !== 4) throw new Error('Invalid graphics control extension.');
        pendingDelayOffset = offset + 2;
      }
      skipSubBlocks();
    } else if (blockType === 0x2c) {
      const packed = output[offset + 8];
      offset += 9;
      if (packed & 0x80) offset += 3 * 2 ** ((packed & 7) + 1);
      offset += 1;
      skipSubBlocks();
      lastDelayOffset = pendingDelayOffset;
      pendingDelayOffset = null;
    } else {
      throw new Error(`Unexpected GIF block: ${blockType}`);
    }
  }
  throw new Error('Missing GIF trailer.');
}

module.exports = { setWelcomeGifPause };

if (require.main === module) {
  const target = path.resolve(__dirname, '../public/new/logo-input.gif');
  fs.writeFileSync(target, setWelcomeGifPause(fs.readFileSync(target)));
  console.log('[WelcomeGif] Set final frame delay to 40ms plus a 10-second pause.');
}
