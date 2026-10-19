declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const channelData = input?.[0];
    if (!channelData || channelData.length === 0) {
      return true;
    }

    this.port.postMessage(new Float32Array(channelData));
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
