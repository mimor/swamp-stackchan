/**
 * Calls to BlueZ, the Bluetooth service of Linux, over the system D-Bus.
 *
 * @module
 */
import { Buffer } from "node:buffer";
import dbusNative from "npm:@homebridge/dbus-native@0.7.9";

/** What the extension needs of D-Bus. The tests put a stand-in here. */
export interface Bus {
  /** Calls a method of BlueZ and gives the first value it returns. */
  call(
    path: string,
    iface: string,
    member: string,
    signature?: string,
    body?: unknown[],
  ): Promise<unknown>;
  /** Lets go of the bus, which also ends a scan it started. */
  close(): void;
}

/** A call BlueZ refused, with the D-Bus name of the error. */
export class BusError extends Error {
  /** The D-Bus name, such as org.bluez.Error.Failed. */
  readonly dbusName: string;

  constructor(member: string, dbusName: string, message: string) {
    super(`BlueZ ${member} failed: ${message || dbusName}`);
    this.name = "BusError";
    this.dbusName = dbusName;
  }
}

type Reply = (error: unknown, value?: unknown) => void;
type NativeBus = {
  invoke(message: Record<string, unknown>, reply: Reply): void;
  connection: {
    on(event: "error" | "end", listener: (error?: Error) => void): void;
    end(): void;
  };
};

const CALL_TIMEOUT_MS = 30_000;

/** Opens the system bus of this host. */
export function systemBus(): Bus {
  const native = (dbusNative as unknown as { systemBus(): NativeBus })
    .systemBus();
  const waiting = new Set<(error: Error) => void>();
  let gone: Error | null = null;
  const lose = (error?: Error) => {
    gone ??= new Error(
      `No connection to the system D-Bus: ${error?.message ?? "it closed"}`,
    );
    for (const reject of [...waiting]) reject(gone);
  };
  native.connection.on("error", lose);
  native.connection.on("end", () => lose());

  return {
    call(path, iface, member, signature, body) {
      return new Promise((resolve, reject) => {
        if (gone) return reject(gone);
        const settle = (finish: () => void) => {
          clearTimeout(timer);
          waiting.delete(fail);
          finish();
        };
        const fail = (error: Error) => settle(() => reject(error));
        const timer = setTimeout(
          () => fail(new BusError(member, "", "no answer in 30 seconds")),
          CALL_TIMEOUT_MS,
        );
        waiting.add(fail);
        native.invoke({
          destination: "org.bluez",
          path,
          interface: iface,
          member,
          ...(signature
            ? {
              signature,
              body: body?.map((v) =>
                v instanceof Uint8Array ? Buffer.from(v) : v
              ),
            }
            : {}),
        }, (error, value) => {
          if (!error) return settle(() => resolve(value));
          const { name, message } = error as {
            name?: string;
            message?: string;
          };
          fail(new BusError(member, name ?? "", message ?? ""));
        });
      });
    },
    close: () => native.connection.end(),
  };
}
