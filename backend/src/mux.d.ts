declare module "mux.js/lib/mp4/transmuxer.js" {
  type Output = { type: string; initSegment: Uint8Array; data: Uint8Array };
  class Transmuxer {
    constructor(options?: { remux?: boolean; keepOriginalTimestamps?: boolean });
    on(event: "data", listener: (segment: Output) => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
  }
  const transmuxer: { Transmuxer: typeof Transmuxer };
  export default transmuxer;
}
