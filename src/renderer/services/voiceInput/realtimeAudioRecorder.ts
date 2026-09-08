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

export const startBufferedVoiceRecording = async (): Promise<BufferedVoiceRecordingSession> => {
  const mediaRecorderMimeType = resolveMediaRecorderMimeType();
  if (mediaRecorderMimeType !== null && navigator.mediaDevices) {
    try {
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

      const cleanup = () => {
        if (stopped) return;
        stopped = true;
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
          const header = buildPcm16WavHeader(VOICE_INPUT_TARGET_SAMPLE_RATE, pcmBytes.byteLength);
          const wavBytes = new Uint8Array(header.byteLength + pcmBytes.byteLength);
          wavBytes.set(header, 0);
          wavBytes.set(pcmBytes, header.byteLength);
          console.debug(`[VoiceInput] MediaRecorder buffered recording produced samples=${outputSampleCount}, wavBytes=${wavBytes.byteLength}`);
          return wavBytes;
        },
        cancel: () => {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          }
          cleanup();
        },
        getOutputSampleCount: () => outputSampleCount,
      };
    } catch (error) {
      console.warn('[VoiceInput] failed to initialize MediaRecorder buffered recording, falling back to PCM capture:', error);
    }
  }

  const pcmChunks: Uint8Array[] = [];
  const session = await startRealtimeVoiceRecording({
    chunkIntervalMillis: 200,
    onPcmChunk: (chunk) => {
      pcmChunks.push(chunk);
    },
  });

  return {
    stop: async () => {
      await session.stop();
      const dataSize = pcmChunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      assertRecordedAudio(session.getOutputSampleCount());
      const header = buildPcm16WavHeader(VOICE_INPUT_TARGET_SAMPLE_RATE, dataSize);
      const wavBytes = new Uint8Array(header.byteLength + dataSize);
      wavBytes.set(header, 0);
      let offset = header.byteLength;
      for (const chunk of pcmChunks) {
        wavBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return wavBytes;
    },
    cancel: () => {
      session.cancel();
    },
    getOutputSampleCount: () => session.getOutputSampleCount(),
  };
};
