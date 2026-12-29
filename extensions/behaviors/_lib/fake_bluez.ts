/**
 * A stand-in for BlueZ with StackChans in range, for the tests. It answers in
 * the form dbus-native gives, and puts messages together as the firmware does.
 *
 * @module
 */
import { type Bus, BusError } from "./bus.ts";
import { CHARACTERISTICS, type Part, SERVICE } from "./protocol.ts";
import type { Sleep } from "./robot.ts";

/** A robot of the stand-in. */
export type FakeRobot = {
  address: string;
  /** Polls of the scan before it is heard. */
  heardAfter?: number;
  /** Whether BlueZ only remembers it, as after DANCE was closed. */
  gone?: boolean;
  mtu?: number;
  parts?: Part[];
  /** The service it offers its parts under. */
  service?: string;
  /**
   * The service BlueZ remembers from an earlier connection. It lists that one
   * and ignores what the robot advertises, until the device is removed.
   */
  remembered?: string;
  paired?: boolean;
  refusesConnection?: boolean;
  connectedElsewhere?: boolean;
  /** Fails the write with this number, counted from 1. */
  failsWrite?: number;
};

const variant = (type: string, value: unknown) => [[{ type, child: [] }], [
  value,
]];

/** Makes a host with these robots around it. */
export function fakeBluez(
  robots: FakeRobot[],
  host: {
    powered?: boolean;
    adapter?: string;
    /** Called when a robot has been connected to. */
    onConnect?: () => void;
  } = {},
) {
  const adapter = `/org/bluez/${host.adapter ?? "hci0"}`;
  const calls: string[] = [];
  const received: { part: Part; json: unknown }[] = [];
  const writes: Uint8Array[] = [];
  const slept: number[] = [];
  const open = new Set(
    robots.filter((r) => r.connectedElsewhere).map((r) => r.address),
  );
  const remembered = new Map(
    robots.flatMap((r) => r.remembered ? [[r.address, r.remembered]] : []),
  );
  let scanning = false;
  let polls = 0;
  let closed = false;
  let pending: Uint8Array[] = [];

  const pathOf = (r: FakeRobot) =>
    `${adapter}/dev_${r.address.replaceAll(":", "_")}`;
  const parts = Object.keys(CHARACTERISTICS) as Part[];

  const list = () => {
    polls++;
    const out: unknown[] = [
      ["/org/bluez", [["org.bluez.AgentManager1", []]]],
      [adapter, [["org.bluez.Adapter1", [
        ["Powered", variant("b", host.powered ?? true)],
      ]]]],
      [`${adapter}/dev_00_00_5E_00_53_FF`, [["org.bluez.Device1", [
        ["Address", variant("s", "00:00:5E:00:53:FF")],
        ["RSSI", variant("n", -40)],
        ["UUIDs", variant("as", [])],
      ]]]],
    ];
    for (const r of robots) {
      if (polls <= (r.heardAfter ?? 0)) continue;
      const heard = scanning && !r.gone && !open.has(r.address);
      out.push([pathOf(r), [["org.bluez.Device1", [
        ["Address", variant("s", r.address)],
        ["Name", variant("s", "StackChan")],
        ["Connected", variant("b", open.has(r.address))],
        ["Paired", variant("b", r.paired ?? false)],
        [
          "UUIDs",
          variant("as", [
            remembered.get(r.address) ?? r.service ?? SERVICE,
          ]),
        ],
        ...(heard ? [["RSSI", variant("n", -55)]] : []),
      ]]]]);
      if (!open.has(r.address)) continue;
      out.push([`${pathOf(r)}/service000e`, [["org.bluez.GattService1", [
        ["UUID", variant("s", r.service ?? SERVICE)],
      ]]]]);
      for (const [i, part] of (r.parts ?? parts).entries()) {
        out.push([`${pathOf(r)}/service000e/char000${i}`, [[
          "org.bluez.GattCharacteristic1",
          [
            ["UUID", variant("s", CHARACTERISTICS[part])],
            ["Service", variant("o", `${pathOf(r)}/service000e`)],
            ["MTU", variant("q", r.mtu ?? 256)],
          ],
        ]]]);
      }
    }
    return out;
  };

  const receive = (part: Part, bytes: Uint8Array) => {
    writes.push(bytes);
    const text = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));
    if (bytes[0] !== 0xaa) {
      received.push({ part, json: text(bytes) });
      return;
    }
    const header = new DataView(bytes.buffer, bytes.byteOffset);
    if (header.getUint16(4) !== pending.length) {
      throw new Error("fragment out of order");
    }
    pending.push(bytes.subarray(10));
    if (pending.length < header.getUint16(6)) return;
    const whole = new Uint8Array(pending.flatMap((p) => [...p]));
    pending = [];
    if (whole.length !== header.getUint16(8)) throw new Error("wrong length");
    received.push({ part, json: text(whole) });
  };

  const bus: Bus = {
    // deno-lint-ignore require-await
    async call(path, _iface, member, _signature, body) {
      if (member === "GetManagedObjects") return list();
      calls.push(member);
      if (member === "StartDiscovery") scanning = true;
      if (member === "StopDiscovery") scanning = false;
      if (member === "RemoveDevice") {
        const gone = robots.find((r) => pathOf(r) === body![0]);
        if (gone) remembered.delete(gone.address);
        return;
      }
      const robot = robots.find((r) =>
        path === pathOf(r) || path.startsWith(`${pathOf(r)}/`)
      );
      if (!robot) return;
      if (member === "Connect") {
        if (robot.refusesConnection) {
          throw new BusError(
            member,
            "org.bluez.Error.Failed",
            "le-connection-abort-by-local",
          );
        }
        open.add(robot.address);
        remembered.set(robot.address, robot.service ?? SERVICE);
        host.onConnect?.();
      }
      if (member === "Disconnect") open.delete(robot.address);
      if (member === "Get") return variant("b", open.has(robot.address));
      if (member === "WriteValue") {
        if (robot.failsWrite === writes.length + 1) {
          throw new BusError(member, "org.bluez.Error.Failed", "Not connected");
        }
        const index = Number(path.slice(-1));
        receive((robot.parts ?? parts)[index], body![0] as Uint8Array);
      }
    },
    close() {
      closed = true;
    },
  };
  // deno-lint-ignore require-await
  const sleep: Sleep = async (ms, signal) => {
    signal?.throwIfAborted();
    slept.push(ms);
  };
  return {
    stub: { _bus: bus, _sleep: sleep },
    calls,
    received,
    writes,
    slept,
    isOpen: (address: string) => open.has(address),
    isScanning: () => scanning,
    isClosed: () => closed,
  };
}
