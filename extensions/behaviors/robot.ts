/**
 * `@mimor/stackchan/robot`: an M5Stack StackChan on its stock firmware.
 *
 * Moves the head, changes the face and sets the LEDs over Bluetooth LE, while
 * the DANCE app is open on the robot.
 *
 * @module
 */
import { z } from "npm:zod@4.6.7";
import { type Bus, systemBus } from "./_lib/bus.ts";
import {
  type Face,
  FaceArguments,
  type Lights,
  LightsArguments,
  type Look,
  LookArguments,
  messagesOf,
  type Step,
  StepSchema,
} from "./_lib/protocol.ts";
import {
  connected,
  find,
  HINT,
  notFound,
  type Radio,
  scan,
  type Sleep,
  sleep,
} from "./_lib/robot.ts";

/** The longest a performance may take. */
const MAX_PERFORMANCE_MS = 600_000;

const GlobalArgsSchema = z.object({
  address: z.string().regex(
    /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/,
    "a Bluetooth address such as 00:00:5E:00:53:01",
  ).optional().describe(
    "Bluetooth address of the robot, as scan shows it. Without one, the only robot in range is used, after a full scan",
  ),
  adapter: z.string().regex(/^hci\d+$/, "an adapter such as hci0")
    .default("hci0").describe("Bluetooth adapter of this host"),
  scanSeconds: z.number().int().min(1).max(60).default(10).describe(
    "How long to look for the robot",
  ),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const SeenSchema = z.object({
  address: z.string().describe("Bluetooth address"),
  name: z.string().nullable(),
  rssi: z.number().nullable().describe("Signal strength in dBm"),
});

const ScanSchema = z.object({
  robots: z.array(SeenSchema).describe(
    "The robots heard or connected that offer DANCE's service, as far as this host knows; status connects to make sure",
  ),
  at: z.string(),
});

const StatusSchema = z.object({
  reachable: z.boolean().describe(
    "Whether the robot was found, let itself be connected to and offers control of head, face and lights",
  ),
  address: z.string().nullable(),
  name: z.string().nullable(),
  rssi: z.number().nullable().describe("Signal strength in dBm"),
  reason: z.string().nullable().describe("Why it is not reachable"),
  at: z.string(),
});

const CommandSchema = z.object({
  address: z.string(),
  method: z.string().describe("The method that sent it"),
  status: z.enum(["completed", "partial"]).describe(
    "partial when it stopped before everything was sent",
  ),
  steps: z.number().describe("Steps asked for"),
  stepsSent: z.number().describe(
    "Steps whose messages the robot acknowledged in full. After a partial command, some of the next step may have been carried out too",
  ),
  error: z.string().nullable(),
  at: z.string(),
});

type Handle = { name: string };
type Context = {
  globalArgs: GlobalArgs;
  signal?: AbortSignal;
  writeResource: (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<Handle>;
  logger: { info: (msg: string, props?: Record<string, unknown>) => void };
};
/** Where the tests put their stand-in for BlueZ and for the clock. */
type Stub = { _bus?: Bus; _sleep?: Sleep };

const now = () => new Date().toISOString();
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function withRadio<T>(
  args: Stub,
  context: Context,
  work: (radio: Radio) => Promise<T>,
): Promise<T> {
  const bus = args._bus ?? systemBus();
  try {
    return await work({
      bus,
      sleep: args._sleep ?? sleep,
      adapter: context.globalArgs.adapter,
      scanSeconds: context.globalArgs.scanSeconds,
      signal: context.signal,
    });
  } finally {
    bus.close();
  }
}

/**
 * Sends steps one after the other over one connection, and records how far it
 * got. When it stops part-way it records that first, and then fails.
 */
async function play(
  method: string,
  steps: Step[],
  args: Stub,
  context: Context,
) {
  return await withRadio(args, context, async (radio) => {
    const { address } = context.globalArgs;
    const robot = await find(radio, address);
    if (!robot) throw notFound(address);
    let stepsSent = 0;
    let started = false;
    const record = (error: string | null) =>
      context.writeResource("command", "command", {
        address: robot.address,
        method,
        status: error === null ? "completed" : "partial",
        steps: steps.length,
        stepsSent,
        error,
        at: now(),
      });
    try {
      await connected(radio, robot, async (link) => {
        for (const [index, step] of steps.entries()) {
          for (const message of messagesOf(step)) {
            radio.signal?.throwIfAborted();
            started = true;
            await link.write(message);
          }
          stepsSent++;
          if (index < steps.length - 1) {
            await radio.sleep(step.holdMs, radio.signal);
          }
        }
      });
    } catch (error) {
      if (!started) throw error;
      const unrecorded = await record(messageOf(error)).then(
        () => "",
        (failure) => `. Recording this failed too: ${messageOf(failure)}`,
      );
      throw new Error(
        `${method} stopped after ${stepsSent} of ${steps.length} step(s), and the robot stays as it is now: ${
          messageOf(error)
        }${unrecorded}`,
      );
    }
    context.logger.info("Sent {steps} step(s) to {address}", {
      steps: stepsSent,
      address: robot.address,
    });
    try {
      return { dataHandles: [await record(null)] };
    } catch (failure) {
      throw new Error(
        `${method} was sent in full, but recording it failed: ${
          messageOf(failure)
        }`,
      );
    }
  });
}

/** Behavior type for one StackChan. */
export const behavior = {
  type: "@mimor/stackchan/robot",
  version: "2026.12.29.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    scan: {
      description: "The robots the last scan found",
      schema: ScanSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    status: {
      description: "Whether the robot could be reached",
      schema: StatusSchema,
      lifetime: "infinite",
      garbageCollection: 20,
    },
    command: {
      description: "The last thing the robot was told, and how far it got",
      schema: CommandSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
  },
  methods: {
    scan: {
      description:
        "List the robots in range that appear to have the DANCE app open; status makes sure of one. Finding none is not an error",
      arguments: z.object({}),
      execute: async (args: Stub, context: Context) =>
        await withRadio(args, context, async (radio) => {
          const robots = (await scan(radio)).map(({ address, name, rssi }) => ({
            address,
            name,
            rssi,
          }));
          context.logger.info("Found {count} robot(s)", {
            count: robots.length,
          });
          return {
            dataHandles: [
              await context.writeResource("scan", "scan", {
                robots,
                at: now(),
              }),
            ],
          };
        }),
    },

    status: {
      description:
        "Record whether the robot can be reached, by connecting to it without sending anything. Not being reachable is not an error",
      arguments: z.object({}),
      execute: async (args: Stub, context: Context) =>
        await withRadio(args, context, async (radio) => {
          const { address } = context.globalArgs;
          const robot = await find(radio, address);
          let reason = robot ? null : notFound(address).message;
          if (robot) {
            try {
              await connected(radio, robot, () => Promise.resolve());
            } catch (error) {
              if (context.signal?.aborted) throw error;
              reason = messageOf(error);
            }
          }
          context.logger.info("Reachable: {reachable}", {
            reachable: reason === null,
          });
          return {
            dataHandles: [
              await context.writeResource("status", "status", {
                reachable: reason === null,
                address: robot?.address ?? address ?? null,
                name: robot?.name ?? null,
                rssi: robot?.rssi ?? null,
                reason,
                at: now(),
              }),
            ],
          };
        }),
    },

    look: {
      description: `Turn the head. ${HINT}`,
      arguments: LookArguments,
      execute: async (
        { _bus, _sleep, ...look }: Look & Stub,
        context: Context,
      ) =>
        await play("look", [{ look, holdMs: 100 }], { _bus, _sleep }, context),
    },

    face: {
      description:
        `Move, open, close, turn or resize the eyes and the mouth. ${HINT}`,
      arguments: FaceArguments,
      execute: async (
        { _bus, _sleep, ...face }: Face & Stub,
        context: Context,
      ) =>
        await play("face", [{ face, holdMs: 100 }], { _bus, _sleep }, context),
    },

    lights: {
      description: `Set the colour of the left and right LEDs. ${HINT}`,
      arguments: LightsArguments,
      execute: async (
        { _bus, _sleep, ...lights }: Lights & Stub,
        context: Context,
      ) =>
        await play(
          "lights",
          [{ lights, holdMs: 100 }],
          { _bus, _sleep },
          context,
        ),
    },

    perform: {
      description:
        `Play a sequence of steps, each with a look, a face and lights, over one connection. ${HINT}`,
      arguments: z.object({
        steps: z.array(StepSchema).min(1).max(100).describe(
          "Played in order. A step without look, face and lights is a pause",
        ),
      }),
      execute: async (args: { steps: Step[] } & Stub, context: Context) => {
        const total = args.steps.slice(0, -1)
          .reduce((ms, step) => ms + step.holdMs, 0);
        if (total > MAX_PERFORMANCE_MS) {
          throw new Error(
            `The steps take ${
              Math.round(total / 1000)
            } seconds; a performance may take ${MAX_PERFORMANCE_MS / 1000}`,
          );
        }
        return await play("perform", args.steps, args, context);
      },
    },
  },
};
