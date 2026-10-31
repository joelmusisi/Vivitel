/** Teltonika analogue inputs IO1–IO15 (mV) used for fuel / voltage computed attributes. */
export const TELTONIKA_ANALOG_INPUT_MAX = 15;

export const teltonikaAnalogInputNames = Array.from(
  { length: TELTONIKA_ANALOG_INPUT_MAX },
  (_, index) => `IO${index + 1}`
);

export type TeltonikaAnalogInputParameterRow = {
  name: string;
  type: string;
  units: string;
  availability?: string;
};

export function buildTeltonikaAnalogInputParameterRows(): TeltonikaAnalogInputParameterRow[] {
  return teltonikaAnalogInputNames.map((name) => ({
    name,
    type: "Value",
    units: "mV",
    availability: "Available"
  }));
}

/** Returns io1..io15 JEXL field name when the label is a Teltonika analogue input (IO1, IO 6, io12, …). */
export function mapTeltonikaAnalogInputFieldToJexl(field: string): string | null {
  const trimmed = String(field ?? "").trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(?:io|IO)\s*(\d{1,2})$/i);
  if (!match) return null;
  const channel = Number(match[1]);
  if (!Number.isFinite(channel) || channel < 1 || channel > TELTONIKA_ANALOG_INPUT_MAX) return null;
  return `io${channel}`;
}

/**
 * Traccar decodes FMB analogue inputs into adcN in volts (AVL IO 9 = AIN1 → adc1, IO 6 = AIN2 → adc2)
 * when the device model is set to an FMB; otherwise they stay ioN in millivolts.
 */
const TELTONIKA_ANALOG_ADC_KEYS: Record<number, string> = { 9: "adc1", 6: "adc2" };
export const TELTONIKA_ADC_VOLTS_TO_MV = 1000;

/** adcN key Traccar may use instead of ioN for this input (null when it never does). */
export function teltonikaAnalogAdcKey(field: string): string | null {
  const io = mapTeltonikaAnalogInputFieldToJexl(field);
  if (!io) return null;
  return TELTONIKA_ANALOG_ADC_KEYS[Number(io.slice(2))] ?? null;
}

/**
 * Millivolt JEXL for a Teltonika analogue input: ioN, else adcN (volts) × 1000.
 * `??` also covers an undefined variable, so a device reporting only one of them still computes.
 */
export function teltonikaAnalogMillivoltsJexl(field: string): string | null {
  const io = mapTeltonikaAnalogInputFieldToJexl(field);
  if (!io) return null;
  const adc = teltonikaAnalogAdcKey(field);
  return adc ? `(${io} ?? ${adc} * ${TELTONIKA_ADC_VOLTS_TO_MV})` : io;
}

/** Voltage read with device attribute fallbacks (for non-IO6 inputs or missing direct ioN). */
export function mapTeltonikaAnalogInputFieldToJexlWithFallback(field: string): string {
  const direct = mapTeltonikaAnalogInputFieldToJexl(field);
  if (!direct) return "";
  const channel = direct.replace(/^io/, "");
  return `(io${channel} != null ? io${channel} : (attributes.io${channel} != null ? attributes.io${channel} : attributes["IO${channel}"]))`;
}

export function isTeltonikaAnalogInputParameter(name: string): boolean {
  return mapTeltonikaAnalogInputFieldToJexl(name) != null;
}
