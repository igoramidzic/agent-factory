import workletUrl from "./microphone-worklet.js?url&no-inline";

export interface Microphone {
  /** Turns it off once the end of the last word has been passed on. */
  finish: () => Promise<void>;
  /** Turns it off now. */
  close: () => void;
}
/** People press stop as they say their last word, and sound takes a moment to arrive. */
const TAIL_MS = 200;
/** By then a browser that has not answered has stopped the audio. */
const LAST_PIECE_MS = 300;

/** What to tell someone whose microphone did not open. */
export function microphoneProblem(error: unknown): string {
  // The browser's own exceptions are not always instances of this page's Error.
  const { name, message } = Object(error) as Partial<Error>;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Your browser is blocking the microphone. Allow it for this site, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No microphone was found. Connect one and try again.";
  if (name === "NotReadableError")
    return "Your microphone is unavailable. Another app may be using it.";
  return message || "Could not use the microphone.";
}

/** Speech at `rate`, from whatever rate the device records at, as signed 16-bit samples. */
export function toPcm(samples: Float32Array, from: number, rate: number): Uint8Array<ArrayBuffer> {
  const step = from / rate;
  const out = new DataView(new ArrayBuffer(Math.round(samples.length / step) * 2));
  for (let i = 0; i < out.byteLength / 2; i++) {
    // Average what falls into one new sample. Skipping some would fold high tones into the speech.
    const start = Math.min(Math.floor(i * step), samples.length - 1);
    const end = Math.min(Math.max(Math.floor((i + 1) * step), start + 1), samples.length);
    let sum = 0;
    for (let at = start; at < end; at++) sum += samples[at]!;
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    out.setInt16(i * 2, sample * (sample < 0 ? 0x8000 : 0x7fff), true);
  }
  return new Uint8Array(out.buffer);
}

/** Loudness from 0 (a quiet room) to 1 (shouting). Ordinary speech moves around the middle. */
export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const decibels = 10 * Math.log10(sum / samples.length || 1e-10);
  return Math.max(0, Math.min(1, (decibels + 50) / 44)) ** 1.6;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Asks for permission if the browser needs to, then passes on audio until it is closed. */
export async function openMicrophone(
  audio: AudioContext,
  rate: number,
  onAudio: (pcm: Uint8Array<ArrayBuffer>, level: number) => void,
  onLost: () => void,
): Promise<Microphone> {
  // Browsers offer it to secure pages only. A page on this machine counts as one.
  if (!navigator.mediaDevices?.getUserMedia)
    throw new Error("Dictation needs a secure connection. Open this page over HTTPS.");
  const [stream] = await Promise.all([
    navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    }),
    audio.audioWorklet.addModule(workletUrl),
  ]);
  const source = audio.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(audio, "microphone");
  let passedOn: (() => void) | undefined;
  worklet.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
    if (!data) passedOn?.();
    else if (data.length) onAudio(toPcm(data, audio.sampleRate, rate), loudness(data));
  };
  // It plays nothing. Browsers only run what leads to the speakers.
  source.connect(worklet).connect(audio.destination);
  const [track] = stream.getAudioTracks();
  track?.addEventListener("ended", onLost);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    track?.removeEventListener("ended", onLost);
    worklet.port.onmessage = null;
    source.disconnect();
    worklet.disconnect();
    // Turns off the browser's recording light.
    for (const each of stream.getTracks()) each.stop();
  }
  return {
    async finish() {
      if (track?.readyState === "live") await wait(TAIL_MS);
      await Promise.race([
        new Promise<void>((resolve) => {
          passedOn = resolve;
          worklet.port.postMessage("finish");
        }),
        wait(LAST_PIECE_MS),
      ]);
      close();
    },
    close,
  };
}

/** Two soft notes: rising as dictation starts, falling as it stops. */
export function playTone(audio: AudioContext, tone: "start" | "stop") {
  const notes = tone === "start" ? [587.33, 880] : [880, 587.33];
  notes.forEach((frequency, i) => {
    const at = audio.currentTime + 0.01 + i * 0.085;
    const note = new OscillatorNode(audio, { type: "sine", frequency });
    const volume = new GainNode(audio, { gain: 0 });
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.09, at + 0.012);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
    note.connect(volume).connect(audio.destination);
    note.start(at);
    note.stop(at + 0.21);
  });
}
/** Long enough for the last tone to ring out. */
export const TONE_MS = 400;
