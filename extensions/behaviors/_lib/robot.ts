/**
 * Finds a StackChan through BlueZ, connects to it and writes messages to it.
 *
 * @module
 */
import { z } from "npm:zod@4.6.7";
import { type Bus, BusError } from "./bus.ts";
import {
  CHARACTERISTICS,
  fragment,
  type Message,
  type Part,
  SERVICE,
} from "./protocol.ts";

const ADAPTER = "org.bluez.Adapter1";
const DEVICE = "org.bluez.Device1";
const GATT_SERVICE = "org.bluez.GattService1";
const CHARACTERISTIC = "org.bluez.GattCharacteristic1";
const PROPERTIES = "org.freedesktop.DBus.Properties";

const POLL_MS = 500;
const RESOLVE_POLLS = 40;

/** What to tell someone whose robot does not answer. */
export const HINT =
  "Open the DANCE app on the robot, keep it near this host, and close the StackChan phone app, which may hold the connection.";

/** Waits, and fails as soon as the run is cancelled. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** The clock's own {@link Sleep}. */
export const sleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("cancelled"));
    };
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** How to reach BlueZ, and for how long to look. */
export type Radio = {
  bus: Bus;
  sleep: Sleep;
  adapter: string;
  scanSeconds: number;
  signal?: AbortSignal;
};

/** A robot that was seen. */
export type Seen = {
  address: string;
  name: string | null;
  rssi: number | null;
  path: string;
  connected: boolean;
  /** Whether someone paired it with this host or marked it as trusted. */
  kept: boolean;
};

// dbus-native gives a dictionary as pairs, and a variant as its type and a list
// that holds its value.
const Variant = z.tuple([z.unknown(), z.array(z.unknown()).min(1)])
  .transform(([, value]) => value[0]);
const Objects = z.array(z.tuple([
  z.string(),
  z.array(z.tuple([z.string(), z.array(z.tuple([z.string(), Variant]))])),
]));

type Properties = Record<string, unknown>;

async function objects(
  bus: Bus,
): Promise<Map<string, Record<string, Properties>>> {
  const answer = Objects.safeParse(
    await bus.call(
      "/",
      "org.freedesktop.DBus.ObjectManager",
      "GetManagedObjects",
    ),
  );
  if (!answer.success) {
    throw new Error("BlueZ listed its devices in a form that is not known");
  }
  return new Map(
    answer.data.map(([path, interfaces]) => [
      path,
      Object.fromEntries(
        interfaces.map(([name, props]) => [name, Object.fromEntries(props)]),
      ),
    ]),
  );
}

const DeviceSchema = z.object({
  Address: z.string(),
  Name: z.string().optional(),
  RSSI: z.number().optional(),
  Connected: z.boolean().default(false),
  Paired: z.boolean().default(false),
  Trusted: z.boolean().default(false),
  UUIDs: z.array(z.string()).default([]),
});

async function robotsInRange(radio: Radio): Promise<Seen[]> {
  const found: Seen[] = [];
  for (const [path, interfaces] of await objects(radio.bus)) {
    if (!path.startsWith(`/org/bluez/${radio.adapter}/`)) continue;
    const device = DeviceSchema.safeParse(interfaces[DEVICE]);
    if (!device.success || !device.data.UUIDs.includes(SERVICE)) continue;
    const { Address, Name, RSSI, Connected, Paired, Trusted } = device.data;
    // BlueZ remembers a device for a while after it has gone. Only one that is
    // heard during this scan, or is connected, has a signal strength or a link.
    if (RSSI === undefined && !Connected) continue;
    found.push({
      address: Address,
      name: Name ?? null,
      rssi: RSSI ?? null,
      path,
      connected: Connected,
      kept: Paired || Trusted,
    });
  }
  return found.sort((a, b) => a.address.localeCompare(b.address));
}

/**
 * Scans until `enough` says so or the time is up, and gives what was seen last.
 */
export async function scan(
  radio: Radio,
  enough: (seen: Seen[]) => boolean = () => false,
): Promise<Seen[]> {
  const adapterPath = `/org/bluez/${radio.adapter}`;
  const adapter = (await objects(radio.bus)).get(adapterPath)?.[ADAPTER];
  if (!adapter) {
    throw new Error(`This host has no Bluetooth adapter ${radio.adapter}`);
  }
  if (adapter.Powered !== true) {
    throw new Error(`The Bluetooth adapter ${radio.adapter} is switched off`);
  }
  await radio.bus.call(
    adapterPath,
    ADAPTER,
    "SetDiscoveryFilter",
    "a{sv}",
    [[["Transport", ["s", "le"]]]],
  );
  await radio.bus.call(adapterPath, ADAPTER, "StartDiscovery");
  try {
    let seen = await robotsInRange(radio);
    for (
      let polls = radio.scanSeconds * 1000 / POLL_MS;
      polls > 0 && !enough(seen);
      polls--
    ) {
      await radio.sleep(POLL_MS, radio.signal);
      seen = await robotsInRange(radio);
    }
    return seen;
  } finally {
    // The bus is closed after every method, which ends the scan as well.
    await radio.bus.call(adapterPath, ADAPTER, "StopDiscovery").catch(() => {});
  }
}

/**
 * Finds the robot with this address, or the only one there is. Null when it is
 * not there. Several without an address to choose by is an error, and so the
 * whole scan is sat out when none was given.
 */
export async function find(
  radio: Radio,
  address?: string,
): Promise<Seen | null> {
  const wanted = address?.toUpperCase();
  const matches = (seen: Seen[]) =>
    wanted ? seen.filter((r) => r.address.toUpperCase() === wanted) : seen;
  const found = matches(
    await scan(
      radio,
      (seen) => wanted !== undefined && matches(seen).length > 0,
    ),
  );
  if (found.length > 1) {
    throw new Error(
      `There are ${found.length} robots in range: ${
        found.map((r) => r.address).join(", ")
      }. Set the global argument address to one of them.`,
    );
  }
  return found[0] ?? null;
}

/** The error for a robot that was not found. */
export function notFound(address?: string): Error {
  return new Error(
    `${address ? `No StackChan ${address}` : "No StackChan"} in range. ${HINT}`,
  );
}

/** An open connection. */
export type Link = { write(message: Message): Promise<void> };

type Target = { path: string; room: number };

async function targets(
  radio: Radio,
  robot: Seen,
): Promise<Record<Part, Target>> {
  const found: Partial<Record<Part, Target>> = {};
  const all = await objects(radio.bus);
  // SETUP offers the same characteristics under a service of its own, and
  // acknowledges what is written there without doing it.
  const services = new Set(
    [...all].filter(([path, interfaces]) =>
      path.startsWith(`${robot.path}/`) &&
      interfaces[GATT_SERVICE]?.UUID === SERVICE
    ).map(([path]) => path),
  );
  if (services.size === 0) {
    throw new Error(`${robot.address} does not have DANCE open. ${HINT}`);
  }
  for (const [path, interfaces] of all) {
    const props = interfaces[CHARACTERISTIC];
    if (!props || !services.has(String(props.Service))) continue;
    for (const part of Object.keys(CHARACTERISTICS) as Part[]) {
      if (props.UUID !== CHARACTERISTICS[part]) continue;
      const mtu = typeof props.MTU === "number" ? props.MTU : 23;
      // A write costs 3 bytes of the MTU, and a value has at most 512.
      found[part] = { path, room: Math.min(mtu - 3, 512) };
    }
  }
  const missing = (Object.keys(CHARACTERISTICS) as Part[])
    .filter((part) => !found[part]);
  if (missing.length > 0) {
    throw new Error(
      `${robot.address} does not offer control of: ${
        missing.join(", ")
      }. Its firmware may differ from the one this extension was made for.`,
    );
  }
  return found as Record<Part, Target>;
}

/**
 * Connects, does `work` and disconnects again, whatever happens. A connection
 * that something else on this host had open is left open.
 *
 * Afterwards BlueZ is told to forget the robot. It would go on listing the
 * services of this connection and ignore what the robot advertises, so a robot
 * that was in SETUP once would never be found in DANCE again.
 */
export async function connected<T>(
  radio: Radio,
  robot: Seen,
  work: (link: Link) => Promise<T>,
): Promise<T> {
  const { bus } = radio;
  try {
    if (!robot.connected) {
      try {
        await bus.call(robot.path, DEVICE, "Connect");
      } catch (error) {
        if (!(error instanceof BusError)) throw error;
        throw new Error(
          `Could not connect to ${robot.address}: ${error.message}. ${HINT}`,
        );
      }
    }
    for (let polls = 0;; polls++) {
      const resolved = Variant.safeParse(
        await bus.call(robot.path, PROPERTIES, "Get", "ss", [
          DEVICE,
          "ServicesResolved",
        ]),
      );
      if (resolved.success && resolved.data === true) break;
      if (polls >= RESOLVE_POLLS) {
        throw new Error(
          `${robot.address} connected but did not say what it offers. ${HINT}`,
        );
      }
      await radio.sleep(POLL_MS, radio.signal);
    }
    const to = await targets(radio, robot);
    return await work({
      async write({ part, json }) {
        const { path, room } = to[part];
        for (const bytes of fragment(json, room)) {
          await bus.call(path, CHARACTERISTIC, "WriteValue", "aya{sv}", [
            bytes,
            [],
          ]);
        }
      },
    });
  } finally {
    if (!robot.connected) {
      await bus.call(robot.path, DEVICE, "Disconnect").catch(() => {});
      if (!robot.kept) {
        await bus.call(
          `/org/bluez/${radio.adapter}`,
          ADAPTER,
          "RemoveDevice",
          "o",
          [robot.path],
        ).catch(() => {});
      }
    }
  }
}
