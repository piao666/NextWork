class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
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
