/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Runs on the browser's audio thread. Passes the microphone on in pieces of about 80 ms.
class Microphone extends AudioWorkletProcessor {
  piece = new Float32Array(Math.round(sampleRate * 0.08));
  filled = 0;

  constructor() {
    super();
    // The microphone is about to close: pass on what is left, then say that was all.
    this.port.onmessage = () => {
      this.port.postMessage(this.piece.slice(0, this.filled));
      this.port.postMessage(null);
      this.filled = 0;
    };
  }

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.piece[this.filled++] = sample;
      if (this.filled < this.piece.length) continue;
      this.port.postMessage(this.piece);
      this.filled = 0;
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
