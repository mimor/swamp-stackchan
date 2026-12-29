import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261223.97";
import { fakeBluez, type FakeRobot } from "./_lib/fake_bluez.ts";
import { SERVICE } from "./_lib/protocol.ts";
import { behavior } from "./robot.ts";

const A = "00:00:5E:00:53:01";
const B = "00:00:5E:00:53:02";
/** The service of the robot's SETUP app. */
const SETUP = "e2e5e5ff-1234-5678-1234-56789abcdef0";

type Method = keyof typeof behavior.methods;

function setUp(
  robots: FakeRobot[],
  globals: Record<string, unknown> = {},
  host: Parameters<typeof fakeBluez>[1] = {},
) {
  const bluez = fakeBluez(robots, host);
  const globalArgs = behavior.globalArguments.parse(globals);
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs,
  });
  const run = (method: Method, args: unknown = {}, extra: object = {}) => {
    // swamp gives a method its own arguments and the global ones together.
    const { arguments: schema, execute } = behavior.methods[method];
    // deno-lint-ignore no-explicit-any
    return (execute as any)(
      {
        ...(schema.parse({ ...globalArgs, ...(args as object) }) as object),
        ...bluez.stub,
      },
      { ...context, ...extra },
    );
  };
  return { bluez, run, written: getWrittenResources };
}

const refuses = (method: Method, args: unknown) =>
  assertEquals(
    behavior.methods[method].arguments.safeParse(args).success,
    false,
    JSON.stringify(args),
  );

Deno.test("scan records the robots in range and nothing else", async () => {
  const { bluez, run, written } = setUp([
    { address: B, heardAfter: 3 },
    { address: A },
  ]);
  await run("scan");
  const [record] = written();
  assertEquals(record.data.robots, [
    { address: A, name: "StackChan", rssi: -55 },
    { address: B, name: "StackChan", rssi: -55 },
  ]);
  assertEquals(bluez.isScanning(), false);
  assertEquals(bluez.isClosed(), true);
});

Deno.test("scan finds nothing when BlueZ only remembers the robot", async () => {
  const { run, written } = setUp([{ address: A, gone: true }]);
  await run("scan");
  assertEquals(written()[0].data.robots, []);
});

Deno.test("status connects, sends nothing and disconnects", async () => {
  const { bluez, run, written } = setUp([{ address: A }], { address: A });
  await run("status");
  const { data } = written()[0];
  assertEquals([data.reachable, data.address, data.reason], [true, A, null]);
  assertEquals(bluez.writes, []);
  assertEquals(bluez.isOpen(A), false);
});

Deno.test("status records why a robot is not reachable", async () => {
  const cases: [FakeRobot[], string][] = [
    [[], "Open the DANCE app"],
    [[{ address: A, refusesConnection: true }], "Could not connect"],
    [[{ address: A, parts: ["head", "face"] }], "control of: lights"],
    // As SETUP does, which offers the same parts under another service.
    [
      [{ address: A, service: SETUP, remembered: SERVICE }],
      "does not have DANCE open",
    ],
  ];
  for (const [robots, reason] of cases) {
    const { run, written } = setUp(robots, { address: A });
    await run("status");
    const { data } = written()[0];
    assertEquals(data.reachable, false);
    assertStringIncludes(data.reason as string, reason);
  }
});

Deno.test("look sends tenths of a degree and leaves out what was not given", async () => {
  const { bluez, run, written } = setUp([{ address: A }]);
  await run("look", { yaw: -10.55, speed: 300 });
  await run("look", { pitch: 45 });
  assertEquals(bluez.received, [
    { part: "head", json: { yawServo: { angle: -105, speed: 300 } } },
    { part: "head", json: { pitchServo: { angle: 450, speed: 200 } } },
  ]);
  assertEquals(written()[0].data.status, "completed");
  assertEquals(bluez.isOpen(A), false);
  assertEquals(bluez.isClosed(), true);
});

Deno.test("look refuses angles outside the safe range, and nothing to do", () => {
  for (
    const args of [
      {},
      { speed: 200 },
      { pitch: 4 },
      { pitch: 86 },
      {
        yaw: 129,
      },
      { yaw: 0, speed: 50 },
    ]
  ) refuses("look", args);
});

Deno.test("face sends the features given, with the rotation in tenths", async () => {
  const { bluez, run } = setUp([{ address: A }]);
  await run("face", {
    leftEye: { weight: 70, rotation: 45 },
    mouth: { x: 0, y: 10, weight: 60 },
  });
  assertEquals(bluez.received, [{
    part: "face",
    json: {
      leftEye: { weight: 70, rotation: 450 },
      mouth: { x: 0, y: 10, weight: 60 },
    },
  }]);
});

Deno.test("face refuses what the robot would silently ignore", () => {
  for (
    const args of [{}, { mouth: {} }, { mouth: { size: 50 } }, {
      mouth: { x: 5 },
    }, {
      leftEye: { weight: 101 },
    }]
  ) refuses("face", args);
});

Deno.test("lights sends the colour and the fade of the side given", async () => {
  const { bluez, run } = setUp([{ address: A }]);
  await run("lights", { left: "#FF8800", fade: 2 });
  await run("lights", { left: "#000000", right: "#00ff00" });
  assertEquals(bluez.received.map((r) => r.json), [
    { leftRgbDuration: 2, leftRgbColor: "#FF8800" },
    {
      leftRgbDuration: 0.3,
      leftRgbColor: "#000000",
      rightRgbDuration: 0.3,
      rightRgbColor: "#00ff00",
    },
  ]);
  for (const args of [{}, { left: "red" }, { left: "#FFF" }, { fade: 1 }]) {
    refuses("lights", args);
  }
});

Deno.test("perform plays its steps in order over one connection", async () => {
  const { bluez, run, written } = setUp([{ address: A }], { address: A });
  await run("perform", {
    steps: [
      { look: { yaw: 10 }, lights: { left: "#FF0000" }, holdMs: 700 },
      { holdMs: 250 },
      { look: { yaw: 0 }, face: { mouth: { weight: 0 } }, holdMs: 9000 },
    ],
  });
  assertEquals(bluez.received.map((r) => r.part), [
    "lights",
    "head",
    "face",
    "head",
  ]);
  assertEquals(bluez.slept, [700, 250]);
  assertEquals(bluez.calls.filter((c) => c === "Connect").length, 1);
  const { data } = written()[0];
  assertEquals([data.status, data.steps, data.stepsSent], ["completed", 3, 3]);
});

Deno.test("perform refuses more than ten minutes before it connects", async () => {
  const { bluez, run } = setUp([{ address: A }]);
  await assertRejects(
    () => run("perform", { steps: Array(12).fill({ holdMs: 60_000 }) }),
    Error,
    "660 seconds",
  );
  assertEquals(bluez.calls, []);
});

Deno.test("a performance that stops half way records how far it got, then fails", async () => {
  const { bluez, run, written } = setUp([{ address: A, failsWrite: 3 }]);
  await assertRejects(
    () =>
      run("perform", {
        steps: [
          { look: { yaw: 10 } },
          { lights: { left: "#FF0000" }, look: { yaw: 0 } },
        ],
      }),
    Error,
    "stopped after 1 of 2 step(s)",
  );
  const { data } = written()[0];
  assertEquals([data.status, data.stepsSent], ["partial", 1]);
  assertStringIncludes(data.error as string, "Not connected");
  assertEquals(bluez.isOpen(A), false);
  assertEquals(bluez.isClosed(), true);
});

Deno.test("a message longer than the connection takes goes in fragments", async () => {
  const eye = { x: 10, y: 10, rotation: 10, weight: 80, size: 20 };
  const face = { leftEye: eye, rightEye: eye, mouth: { weight: 10 } };
  const { bluez, run } = setUp([{ address: A, mtu: 23 }]);
  await run("face", face);
  assertEquals(bluez.writes.length > 1, true);
  assertEquals(bluez.writes.every((w) => w.length <= 20), true);
  assertEquals(bluez.received, [{
    part: "face",
    json: {
      leftEye: { ...eye, rotation: 100 },
      rightEye: { ...eye, rotation: 100 },
      mouth: { weight: 10 },
    },
  }]);
});

Deno.test("a robot that is not there fails with what to do, and records nothing", async () => {
  const { run, written } = setUp([{ address: B }], { address: A });
  await assertRejects(
    () => run("look", { yaw: 0 }),
    Error,
    `No StackChan ${A} in range. Open the DANCE app`,
  );
  assertEquals(written(), []);
});

Deno.test("several robots without an address to choose by is an error", async () => {
  const { bluez, run } = setUp([{ address: A }, { address: B, heardAfter: 9 }]);
  await assertRejects(() => run("look", { yaw: 0 }), Error, `${A}, ${B}`);
  assertEquals(bluez.received, []);
});

Deno.test("an address is found whatever its case, without sitting the scan out", async () => {
  const { bluez, run } = setUp([{ address: A }, { address: B }], {
    address: A.toLowerCase(),
  });
  await run("look", { yaw: 0 });
  assertEquals(bluez.received.length, 1);
  assertEquals(bluez.slept, []);
});

Deno.test("a connection that was open already stays open", async () => {
  const { bluez, run } = setUp([{ address: A, connectedElsewhere: true }]);
  await run("look", { yaw: 0 });
  assertEquals(bluez.calls.includes("Connect"), false);
  assertEquals(bluez.isOpen(A), true);
});

Deno.test("an adapter that is off or missing is named", async () => {
  const off = setUp([], {}, { powered: false });
  await assertRejects(() => off.run("scan"), Error, "hci0 is switched off");
  const missing = setUp([], { adapter: "hci1" });
  await assertRejects(() => missing.run("scan"), Error, "no Bluetooth adapter");
});

Deno.test("a cancelled run stops scanning and lets go of the bus", async () => {
  const { bluez, run } = setUp([]);
  await assertRejects(() => run("scan", {}, { signal: AbortSignal.abort() }));
  assertEquals(bluez.isScanning(), false);
  assertEquals(bluez.isClosed(), true);
});

Deno.test("a step refuses a name it does not know", () => {
  for (
    const step of [
      { look: { yaw: 0, rotate: 100 } },
      {
        face: { nose: { weight: 1 } },
      },
      { lights: { left: "#000000", middle: "#000000" } },
      { speak: "hi" },
    ]
  ) refuses("perform", { steps: [step] });
});

Deno.test("a run cancelled while it connects sends nothing and records nothing", async () => {
  const cancel = new AbortController();
  const { bluez, run, written } = setUp([{ address: A }], { address: A }, {
    onConnect: () => cancel.abort(new Error("cancelled")),
  });
  await assertRejects(
    () => run("look", { yaw: 10 }, { signal: cancel.signal }),
    Error,
    "cancelled",
  );
  assertEquals(bluez.writes, []);
  assertEquals(written(), []);
  assertEquals(bluez.isOpen(A), false);
});

Deno.test("a failure to record hides neither what stopped it nor how far it got", async () => {
  const writeResource = () => Promise.reject(new Error("disk full"));
  const stopped = setUp([{ address: A, failsWrite: 2 }]);
  const error = await assertRejects(
    () =>
      stopped.run("perform", {
        steps: [{ look: { yaw: 10 } }, { look: { yaw: 0 } }],
      }, { writeResource }),
    Error,
    "stopped after 1 of 2 step(s)",
  );
  assertStringIncludes(error.message, "Not connected");
  assertStringIncludes(error.message, "disk full");
  await assertRejects(
    () => setUp([{ address: A }]).run("look", { yaw: 0 }, { writeResource }),
    Error,
    "was sent in full, but recording it failed: disk full",
  );
});

Deno.test("a robot that was met in SETUP is found again once DANCE is open", async () => {
  const robot: FakeRobot = { address: A, service: SETUP, remembered: SERVICE };
  const { bluez, run } = setUp([robot], { address: A });
  await assertRejects(
    () => run("look", { yaw: 0 }),
    Error,
    "does not have DANCE open",
  );
  robot.service = SERVICE;
  await run("look", { yaw: 0 });
  assertEquals(bluez.received.length, 1);
});

Deno.test("only a robot this run connected, and nobody paired, is forgotten", async () => {
  const cases: [Partial<FakeRobot>, boolean][] = [
    [{}, true],
    [{ paired: true }, false],
    [{ connectedElsewhere: true }, false],
  ];
  for (const [robot, forgotten] of cases) {
    const { bluez, run } = setUp([{ address: A, ...robot }]);
    await run("look", { yaw: 0 });
    assertEquals(bluez.calls.includes("RemoveDevice"), forgotten);
  }
});
