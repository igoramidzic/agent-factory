/**
 * Live speech to text. The API streams a person's microphone in and passes the text on as they
 * speak; which providers exist, and what each one's stream looks like, lives in @af/models.
 */
export interface Transcriber {
  /** The audio is mono, signed 16-bit little-endian PCM at this many samples per second. */
  sampleRate: number;
  /**
   * Yields everything heard so far each time it changes, so a provider can revise earlier words.
   * Finishes once the audio has ended and its last words are in. Silence yields nothing.
   */
  transcribe(audio: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncIterable<string>;
}
