import { i18nService } from '../i18n';
import {
  VOICE_INPUT_MIN_RECORDING_MS,
  VOICE_INPUT_TARGET_SAMPLE_RATE,
} from './constants';
import { AsrClientError } from './errors';
import pcmCaptureProcessorWorkletUrl from './pcmCaptureProcessor.worklet.js?url';
import {
  buildPcm16WavHeader,
  encodePcm16Bytes,
  mergeAudioChunks,
  resampleLinear,
} from './wavEncoder';

type AudioContextConstructor = typeof AudioContext;
const PCM_CAPTURE_PROCESSOR_NAME = 'pcm-capture-processor';
const PCM_CAPTURE_WORKLET_URL = pcmCaptureProcessorWorkletUrl;

export interface RealtimeVoiceRecordingSession {
  stop: () => Promise<void>;
  cancel: () => void;
  getOutputSampleCount: () => number;
}

export interface BufferedVoiceRecordingSession {
  stop: () => Promise<Uint8Array>;
  cancel: () => void;
  getOutputSampleCount: () => number;
  // 分段转写用：取走「自上次成功消费以来新增的音频」组成的 WAV；没有新增时返回 null。
  // 注意是 take 语义——取走即推进游标；转写失败要调 giveBackLastSegment 退回，否则该段丢失。
  takeNextSegmentWav: () => Promise<Uint8Array | null>;
  giveBackLastSegment: () => void;
}

interface RealtimeVoiceRecordingOptions {
  chunkIntervalMillis: number;
  onPcmChunk: (chunk: Uint8Array) => void;
}

interface RecorderGraphController {
  detach: () => void;
}

const MEDIA_RECORDER_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
] as const;

const assertRecordedAudio = (outputSampleCount: number): void => {
  if (outputSampleCount < VOICE_INPUT_TARGET_SAMPLE_RATE * (VOICE_INPUT_MIN_RECORDING_MS / 1000)) {
    throw new AsrClientError(i18nService.t('voiceInputNoAudioCaptured'));
  }
};

const resolveAudioContext = (): AudioContextConstructor | null => {
  const windowWithWebkit = window as typeof window & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return window.AudioContext ?? windowWithWebkit.webkitAudioContext ?? null;
};

const createMicrophoneStream = async (): Promise<MediaStream> => (
  await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
);

const resolveMediaRecorderMimeType = (): string | null => {
  if (typeof MediaRecorder === 'undefined') {
    return null;
  }

  for (const mimeType of MEDIA_RECORDER_MIME_TYPES) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mimeType)) {
      return mimeType;
    }
  }

  return '';
};

const downmixToMono = (audioBuffer: AudioBuffer): Float32Array => {
  if (audioBuffer.numberOfChannels <= 1) {
    return new Float32Array(audioBuffer.getChannelData(0));
  }

  const mono = new Float32Array(audioBuffer.length);
  for (let channelIndex = 0; channelIndex < audioBuffer.numberOfChannels; channelIndex += 1) {
    const channelData = audioBuffer.getChannelData(channelIndex);
    for (let sampleIndex = 0; sampleIndex < audioBuffer.length; sampleIndex += 1) {
      mono[sampleIndex] += channelData[sampleIndex] ?? 0;
    }
  }

  for (let sampleIndex = 0; sampleIndex < mono.length; sampleIndex += 1) {
    mono[sampleIndex] /= audioBuffer.numberOfChannels;
  }

  return mono;
};

const decodeAudioBytesToSamples = async (audioBytes: Uint8Array): Promise<Float32Array> => {
  const AudioContextImpl = resolveAudioContext();
  if (!AudioContextImpl) {
    throw new AsrClientError(i18nService.t('voiceInputFailed'));
  }

  const audioContext = new AudioContextImpl();
  try {
    const sourceBuffer = new Uint8Array(audioBytes).buffer;
    const decodedAudio = await audioContext.decodeAudioData(sourceBuffer);
    const monoPcm = downmixToMono(decodedAudio);
    return resampleLinear(monoPcm, decodedAudio.sampleRate, VOICE_INPUT_TARGET_SAMPLE_RATE);
  } finally {
    await audioContext.close();
  }
};

export const buildWavFromPcmChunks = (pcmChunks: Uint8Array[], sampleRate: number): Uint8Array => {
  const dataSize = pcmChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const header = buildPcm16WavHeader(sampleRate, dataSize);
  const wavBytes = new Uint8Array(header.byteLength + dataSize);
  wavBytes.set(header, 0);
  let offset = header.byteLength;
  for (const chunk of pcmChunks) {
    wavBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return wavBytes;
};

export const startRealtimeVoiceRecording = async ({
  chunkIntervalMillis,
  onPcmChunk,
}: RealtimeVoiceRecordingOptions): Promise<RealtimeVoiceRecordingSession> => {
  const AudioContextImpl = resolveAudioContext();
  if (!AudioContextImpl || !navigator.mediaDevices?.getUserMedia) {
    throw new AsrClientError(i18nService.t('voiceInputMicrophoneUnavailable'));
  }

  const stream = await createMicrophoneStream();

  const audioContext = new AudioContextImpl();
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }
  const pendingChunks: Float32Array[] = [];
  let pendingSourceSamples = 0;
  let outputSampleCount = 0;
  let stopped = false;
  let graphController: RecorderGraphController | null = null;
  const minSourceSamplesPerChunk = Math.max(
    1,
    Math.round(audioContext.sampleRate * (chunkIntervalMillis / 1000)),
  );

  const flush = () => {
    if (pendingSourceSamples <= 0) return;
    const merged = mergeAudioChunks(pendingChunks);
    pendingChunks.length = 0;
    pendingSourceSamples = 0;
    const resampled = resampleLinear(merged, audioContext.sampleRate, VOICE_INPUT_TARGET_SAMPLE_RATE);
    if (resampled.length === 0) return;
    outputSampleCount += resampled.length;
    const pcmBytes = encodePcm16Bytes(resampled);
    if (pcmBytes.byteLength > 0) {
      onPcmChunk(pcmBytes);
    }
  };

  const appendChunk = (chunk: Float32Array): void => {
    if (stopped || chunk.length === 0) return;
    pendingChunks.push(chunk);
    pendingSourceSamples += chunk.length;
    if (pendingSourceSamples >= minSourceSamplesPerChunk) {
      flush();
    }
  };

  const createMutedOutput = () => {
    const mutedOutput = audioContext.createGain();
    mutedOutput.gain.value = 0;
    return mutedOutput;
  };

  const setupWorkletGraph = async (): Promise<RecorderGraphController> => {
    await audioContext.audioWorklet.addModule(PCM_CAPTURE_WORKLET_URL);

    const source = audioContext.createMediaStreamSource(stream);
    const processor = new AudioWorkletNode(audioContext, PCM_CAPTURE_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    const mutedOutput = createMutedOutput();

    processor.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const chunk = event.data;
      if (!(chunk instanceof Float32Array)) return;
      appendChunk(chunk);
    };

    source.connect(processor);
    processor.connect(mutedOutput);
    mutedOutput.connect(audioContext.destination);

    return {
      detach: () => {
        processor.port.onmessage = null;
        processor.disconnect();
        source.disconnect();
        mutedOutput.disconnect();
      },
    };
  };

  const setupScriptProcessorGraph = (): RecorderGraphController => {
    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const mutedOutput = createMutedOutput();

    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      const channelData = event.inputBuffer.getChannelData(0);
      if (!channelData || channelData.length === 0) return;
      appendChunk(new Float32Array(channelData));
    };

    source.connect(processor);
    processor.connect(mutedOutput);
    mutedOutput.connect(audioContext.destination);

    return {
      detach: () => {
        processor.onaudioprocess = null;
        processor.disconnect();
        source.disconnect();
        mutedOutput.disconnect();
      },
    };
  };

  try {
    graphController = await setupWorkletGraph();
  } catch (error) {
    console.warn('[VoiceInput] failed to initialize audio worklet recorder, falling back to ScriptProcessor:', {
      workletUrl: PCM_CAPTURE_WORKLET_URL,
      error,
    });
    try {
      graphController = setupScriptProcessorGraph();
    } catch (fallbackError) {
      console.warn('[VoiceInput] failed to initialize ScriptProcessor fallback recorder:', fallbackError);
      stream.getTracks().forEach((track) => track.stop());
      void audioContext.close();
      throw new AsrClientError(i18nService.t('voiceInputFailed'));
    }
  }

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    graphController?.detach();
    graphController = null;
    stream.getTracks().forEach((track) => track.stop());
  };

  return {
    stop: async () => {
      cleanup();
      flush();
      await audioContext.close();
      assertRecordedAudio(outputSampleCount);
    },
    cancel: () => {
      cleanup();
      void audioContext.close();
    },
    getOutputSampleCount: () => outputSampleCount,
  };
};

const startPcmBufferedRecording = async (): Promise<BufferedVoiceRecordingSession> => {
  const pcmChunks: Uint8Array[] = [];
  const session = await startRealtimeVoiceRecording({
    chunkIntervalMillis: 200,
    onPcmChunk: (chunk) => {
      pcmChunks.push(chunk);
    },
  });

  // 增量游标：pcmChunks 是原始 PCM16 流，按累计字节切分即可，无需解码。
  // take 体内没有 await，同一 JS 线程原子执行，天然与 stop 的 take 互斥。
  let consumedBytes = 0;
  let lastTakeStartBytes = 0;

  return {
    stop: async () => {
      await session.stop();
      assertRecordedAudio(session.getOutputSampleCount());
      return buildWavFromPcmChunks(pcmChunks, VOICE_INPUT_TARGET_SAMPLE_RATE);
    },
    cancel: () => {
      session.cancel();
    },
    getOutputSampleCount: () => session.getOutputSampleCount(),
    takeNextSegmentWav: async () => {
      const newChunks: Uint8Array[] = [];
      let skipBytes = consumedBytes;
      for (const chunk of pcmChunks) {
        if (skipBytes >= chunk.byteLength) {
          skipBytes -= chunk.byteLength;
          continue;
        }
        newChunks.push(skipBytes > 0 ? chunk.subarray(skipBytes) : chunk);
        skipBytes = 0;
      }
      const segmentBytes = newChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      if (segmentBytes === 0) return null;
      lastTakeStartBytes = consumedBytes;
      consumedBytes += segmentBytes;
      return buildWavFromPcmChunks(newChunks, VOICE_INPUT_TARGET_SAMPLE_RATE);
    },
    giveBackLastSegment: () => {
      consumedBytes = lastTakeStartBytes;
    },
  };
};

const startMediaRecorderBufferedRecording = async (): Promise<BufferedVoiceRecordingSession> => {
  const mediaRecorderMimeType = resolveMediaRecorderMimeType();
  if (mediaRecorderMimeType === null) {
    throw new AsrClientError(i18nService.t('voiceInputFailed'));
  }
  const stream = await createMicrophoneStream();
  const recorder = mediaRecorderMimeType
    ? new MediaRecorder(stream, { mimeType: mediaRecorderMimeType })
    : new MediaRecorder(stream);
  const audioChunks: Blob[] = [];
  let stopped = false;
  let outputSampleCount = 0;

  recorder.addEventListener('dataavailable', (event) => {
    if (event.data && event.data.size > 0) {
      audioChunks.push(event.data);
    }
  });

  recorder.start(200);
  console.debug(`[VoiceInput] started MediaRecorder buffered recording with mimeType=${recorder.mimeType || 'default'}`);

  // 增量游标按解码后的 16k 样本数计。webm 只有首个 chunk 带 header，快照必须
  // 全量拼接解码（本地解码快，远轻于转写），再 subarray 出新增样本。
  // take 体内有 await（解码），需要 in-flight 锁防与 stop 的 take 并发解码写乱游标。
  let confirmedSamples = 0;
  let lastTakeStartSamples = 0;
  let takeInFlight = false;
  const AudioContextImpl = resolveAudioContext();
  if (!AudioContextImpl) {
    throw new AsrClientError(i18nService.t('voiceInputFailed'));
  }
  const snapshotDecodeContext = new AudioContextImpl();
  const decodeSnapshotSamples = async (audioBytes: Uint8Array): Promise<Float32Array | null> => {
    try {
      const sourceBuffer = new ArrayBuffer(audioBytes.byteLength);
      new Uint8Array(sourceBuffer).set(audioBytes);
      const decodedAudio = await snapshotDecodeContext.decodeAudioData(sourceBuffer);
      const monoPcm = downmixToMono(decodedAudio);
      return resampleLinear(monoPcm, decodedAudio.sampleRate, VOICE_INPUT_TARGET_SAMPLE_RATE);
    } catch {
      return null;
    }
  };

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    void snapshotDecodeContext.close();
    stream.getTracks().forEach((track) => track.stop());
  };

  return {
    stop: async () => {
      if (recorder.state !== 'inactive') {
        await new Promise<void>((resolve, reject) => {
          recorder.addEventListener('stop', () => resolve(), { once: true });
          recorder.addEventListener('error', () => reject(new AsrClientError(i18nService.t('voiceInputFailed'))), { once: true });
          recorder.stop();
        });
      }

      cleanup();

      const audioBlob = new Blob(audioChunks, {
        type: recorder.mimeType || mediaRecorderMimeType || 'audio/webm',
      });
      const audioBytes = new Uint8Array(await audioBlob.arrayBuffer());
      const pcmSamples = await decodeAudioBytesToSamples(audioBytes);
      outputSampleCount = pcmSamples.length;
      assertRecordedAudio(outputSampleCount);

      const pcmBytes = encodePcm16Bytes(pcmSamples);
      return buildWavFromPcmChunks([pcmBytes], VOICE_INPUT_TARGET_SAMPLE_RATE);
    },
    cancel: () => {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      cleanup();
    },
    getOutputSampleCount: () => outputSampleCount,
    takeNextSegmentWav: async () => {
      if (takeInFlight || stopped || audioChunks.length === 0) return null;
      takeInFlight = true;
      try {
        const audioBlob = new Blob(audioChunks, {
          type: recorder.mimeType || mediaRecorderMimeType || 'audio/webm',
        });
        const audioBytes = new Uint8Array(await audioBlob.arrayBuffer());
        const samples = await decodeSnapshotSamples(audioBytes);
        if (!samples || samples.length <= confirmedSamples) return null;
        const segmentSamples = samples.subarray(confirmedSamples);
        lastTakeStartSamples = confirmedSamples;
        confirmedSamples = samples.length;
        const pcmBytes = encodePcm16Bytes(segmentSamples);
        return buildWavFromPcmChunks([pcmBytes], VOICE_INPUT_TARGET_SAMPLE_RATE);
      } finally {
        takeInFlight = false;
      }
    },
    giveBackLastSegment: () => {
      confirmedSamples = lastTakeStartSamples;
    },
  };
};

export const startBufferedVoiceRecording = async (): Promise<BufferedVoiceRecordingSession> => {
  // 2026-09-11 分段转写改增量：优先 PCM 直采路（AudioWorklet/ScriptProcessor）。
  // PCM 路天然支持字节级增量游标（零解码、单轮耗时恒定，长录音不劣化）；
  // MediaRecorder（有损编码+每次快照全量解码）降级为 PCM 图初始化失败时的兜底。
  // 麦克风权限错误两路同源，兜底重试后抛出即可。
  try {
    return await startPcmBufferedRecording();
  } catch (pcmError) {
    console.warn('[VoiceInput] failed to initialize PCM capture recorder, falling back to MediaRecorder:', pcmError);
  }
  return startMediaRecorderBufferedRecording();
};
