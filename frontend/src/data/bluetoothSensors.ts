/** Bluetooth sensors read by the tracker: what they measure, and where the tracker reports them. */
export type BluetoothSensorType = "fuel" | "temperature" | "humidity";

export const BLUETOOTH_SENSORS: Record<BluetoothSensorType, { label: string; unit: string; quantity: string; input: string; attribute: string; io: number[]; divide: number }> = {
  // `io`: the Teltonika number of sensor 1–4, used when the server does not name the value. `divide`: its scale there.
  fuel: { label: "Fuel sensor", unit: "L", quantity: "Litres", input: "BLE Fuel Level", attribute: "bleFuel", io: [270, 273, 276, 279], divide: 1 },
  temperature: { label: "Temperature sensor", unit: "°C", quantity: "Temperature", input: "BLE Temperature", attribute: "bleTemp", io: [25, 26, 27, 28], divide: 100 },
  humidity: { label: "Humidity sensor", unit: "%", quantity: "Humidity", input: "BLE Humidity", attribute: "bleHumidity", io: [86, 104, 106, 108], divide: 10 }
};

export const bluetoothSensorType = (value: unknown): BluetoothSensorType | null => {
  const key = String(value ?? "").trim().toLowerCase();
  return key in BLUETOOTH_SENSORS ? (key as BluetoothSensorType) : null;
};

/** Same names as the notification library uses, e.g. "BLE Fuel Level #1". */
export const bluetoothInputNames = (type: BluetoothSensorType) => BLUETOOTH_SENSORS[type].io.map((_, index) => `${BLUETOOTH_SENSORS[type].input} #${index + 1}`);

function findInput(name: unknown) {
  const wanted = String(name ?? "").trim().toLowerCase();
  for (const type of Object.keys(BLUETOOTH_SENSORS) as BluetoothSensorType[]) {
    const index = bluetoothInputNames(type).findIndex((input) => input.toLowerCase() === wanted);
    if (index >= 0) {
      const sensor = BLUETOOTH_SENSORS[type];
      return { attribute: `${sensor.attribute}${index + 1}`, io: `io${sensor.io[index]}`, divide: sensor.divide };
    }
  }
  return null;
}

export const isBluetoothInput = (name: unknown) => findInput(name) !== null;

/** The sensor's value before calibration, as a formula for the tracking server. Null for any other input. */
export function bluetoothInputJexl(name: unknown): string | null {
  const input = findInput(name);
  if (!input) return null;
  // Without the check an absent sensor would count as 0.
  const raw = input.divide === 1 ? input.io : `((${input.io} ?? null) != null ? ${input.io} / ${input.divide} : null)`;
  return `(${input.attribute} ?? ${raw})`;
}

/** The same value from a received position. */
export function readBluetoothInput(attributes: Record<string, unknown> | null | undefined, name: unknown): number | undefined {
  const input = findInput(name);
  if (!input || !attributes) return undefined;
  const number = (value: unknown) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? undefined : Number(value));
  const named = number(attributes[input.attribute]);
  if (named !== undefined) return named;
  const raw = number(attributes[input.io]);
  return raw === undefined ? undefined : raw / input.divide;
}
