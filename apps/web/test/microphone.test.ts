import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loudness,
  microphoneProblem,
  openMicrophone,
  playTone,
  toPcm,
} from "../src/lib/microphone";

const samples = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, i) => view.getInt16(i * 2, true));
};

it("turns what the device recorded into 16-bit samples at the asked rate", () => {
  expect(samples(toPcm(new Float32Array([0, 1, -1, 2]), 24_000, 24_000))).toEqual([
    0, 32767, -32768, 32767,
  ]);
  // Two samples become one, by their average.
  expect(samples(toPcm(new Float32Array([0.5, 0.5, 1, 0]), 48_000, 24_000))).toEqual([
    16383, 16383,
  ]);
  expect(samples(toPcm(new Float32Array(3528), 44_100, 24_000))).toHaveLength(1920);
  expect(samples(toPcm(new Float32Array(640), 8000, 24_000))).toHaveLength(1920);
});

it("measures loudness between a quiet room and shouting", () => {
  const level = (volume: number) => loudness(new Float32Array(100).fill(volume));
  expect(level(0)).toBe(0);
  expect(level(0.001)).toBe(0);
  expect(level(0.05)).toBeGreaterThan(0.2);
  expect(level(0.05)).toBeLessThan(level(0.2));
  expect(level(1)).toBe(1);
});

it("has words for problems the browser does not name", () => {
  expect(microphoneProblem(new Error("Needs HTTPS."))).toBe("Needs HTTPS.");
  expect(microphoneProblem(undefined)).toBe("Could not use the microphone.");
});

/** The browser's audio, as far as the microphone uses it. */
function browser() {
  const track = Object.assign(new EventTarget(), { readyState: "live", stop: vi.fn() });
  const port: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  } = { onmessage: null, postMessage: vi.fn() };
  const node = () => ({ connect: vi.fn((next: unknown) => next), disconnect: vi.fn() });
  const worklet = { ...node(), port };
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor() {
        return worklet;
      }
    },
  );
  const getUserMedia = vi.fn(async () => ({
    getAudioTracks: () => [track],
    getTracks: () => [track],
  }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const audio = {
    sampleRate: 24_000,
    destination: {},
    audioWorklet: { addModule: vi.fn(async () => undefined) },
    createMediaStreamSource: node,
  } as unknown as AudioContext;
  return { audio, track, port, getUserMedia };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("listens a moment longer when it is told to finish, and passes on the last piece", async () => {
  const { audio, track, port } = browser();
  const heard: number[] = [];
  const microphone = await openMicrophone(audio, 24_000, (pcm) => heard.push(pcm.length), vi.fn());
  const piece = (length: number) => port.onmessage?.({ data: new Float32Array(length) });
  piece(1920);
  const finished = microphone.finish();
  // Still recording: the sound of the last word is on its way.
  await vi.advanceTimersByTimeAsync(100);
  piece(1920);
  expect(track.stop).not.toHaveBeenCalled();
  port.postMessage.mockImplementation(() => {
    piece(480);
    port.onmessage?.({ data: null });
  });
  await vi.advanceTimersByTimeAsync(100);
  await finished;
  expect(heard).toEqual([3840, 3840, 960]);
  expect(track.stop).toHaveBeenCalledOnce();
  microphone.close();
  expect(track.stop).toHaveBeenCalledOnce();
});

it("finishes also when the audio has already stopped", async () => {
  const { audio, track } = browser();
  const microphone = await openMicrophone(audio, 24_000, vi.fn(), vi.fn());
  const finished = microphone.finish();
  await vi.runAllTimersAsync();
  await finished;
  expect(track.stop).toHaveBeenCalledOnce();
});

it("reports a microphone that was unplugged, but not one that it closed itself", async () => {
  const { audio, track } = browser();
  const lost = vi.fn();
  const microphone = await openMicrophone(audio, 24_000, vi.fn(), lost);
  track.dispatchEvent(new Event("ended"));
  expect(lost).toHaveBeenCalledOnce();
  microphone.close();
  track.dispatchEvent(new Event("ended"));
  expect(lost).toHaveBeenCalledOnce();
});

it("needs a secure page", async () => {
  const { audio } = browser();
  vi.stubGlobal("navigator", {});
  await expect(openMicrophone(audio, 24_000, vi.fn(), vi.fn())).rejects.toThrow(/HTTPS/);
});

it("plays rising notes at the start and falling ones at the end", () => {
  const notes: number[] = [];
  class Node {
    gain = {
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    };
    start = vi.fn();
    stop = vi.fn();
    constructor(_: unknown, options: { frequency?: number }) {
      if (options.frequency) notes.push(options.frequency);
    }
    connect(next: unknown) {
      return next;
    }
  }
  vi.stubGlobal("OscillatorNode", Node);
  vi.stubGlobal("GainNode", Node);
  const audio = { currentTime: 0, destination: {} } as AudioContext;
  playTone(audio, "start");
  playTone(audio, "stop");
  const [low, high] = notes as [number, number];
  expect(low).toBeLessThan(high);
  expect(notes).toEqual([low, high, high, low]);
});
