interface WorkletPort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

declare abstract class AudioWorkletProcessor {
  readonly port: WorkletPort;
  abstract process(inputs: Float32Array[][]): boolean;
}

declare const sampleRate: number;
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Pcm16Processor extends AudioWorkletProcessor {
  private readonly ratio = sampleRate / 16_000;
  private carry = 0;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;
    const outputLength = Math.floor((channel.length - this.carry) / this.ratio);
    if (outputLength <= 0) return true;

    const pcm = new Int16Array(outputLength);
    let sumSquares = 0;
    for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
      const inputIndex = Math.min(channel.length - 1, Math.floor(this.carry + outputIndex * this.ratio));
      const sample = Math.max(-1, Math.min(1, channel[inputIndex]!));
      pcm[outputIndex] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      sumSquares += sample * sample;
    }
    this.carry = (this.carry + outputLength * this.ratio) % this.ratio;
    const rms = Math.sqrt(sumSquares / outputLength);
    this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
    return true;
  }
}

registerProcessor("ragsetu-pcm16", Pcm16Processor);

