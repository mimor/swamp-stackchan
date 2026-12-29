/**
 * What a StackChan's stock firmware takes over Bluetooth LE while its DANCE app
 * is open: JSON, written to one characteristic for the head, one for the face
 * and one for the LEDs.
 *
 * Read from the firmware source (hal_ble.cpp, bleprph.h and json_helper.cpp in
 * m5stack/StackChan), for there is no published specification.
 *
 * @module
 */
import { z } from "npm:zod@4.6.7";

/** The service a StackChan advertises while DANCE is open. */
export const SERVICE = "e2e5e5e0-1234-5678-1234-56789abcdef0";

/** The characteristics commands are written to. */
export const CHARACTERISTICS = {
  head: "e2e5e5e1-1234-5678-1234-56789abcdef0",
  face: "e2e5e5e2-1234-5678-1234-56789abcdef0",
  lights: "e2e5e5e4-1234-5678-1234-56789abcdef0",
} as const;

/** One of the things a command can be sent to. */
export type Part = keyof typeof CHARACTERISTICS;

/** The longest message the firmware takes, in bytes. */
export const MAX_MESSAGE = 2048;

const FRAGMENT_HEADER = 10;

const lookFields = {
  yaw: z.number().min(-128).max(128).optional().describe(
    "Degrees to the side from the robot's home position: negative is the robot's own left, positive its right; leave out to keep it",
  ),
  pitch: z.number().min(5).max(85).optional().describe(
    "Degrees up, from 5 to 85, the range M5Stack recommends; leave out to keep it",
  ),
  speed: z.number().int().min(100).max(1000).default(200).describe(
    "How fast it moves, from 100 to 1000",
  ),
};
const lookSays = (look: Record<string, unknown>) =>
  look.yaw !== undefined || look.pitch !== undefined;
const lookError = {
  message: "give yaw, pitch or both",
};

/** Where the head goes. */
export const LookSchema = z.strictObject(lookFields)
  .refine(lookSays, lookError);

/**
 * The same as the arguments of a method. swamp adds the global ones to them, so
 * these are not strict; it refuses a name it does not know before it does.
 */
export const LookArguments = z.object(lookFields).refine(lookSays, lookError);

const mouthFields = {
  x: z.number().int().min(-100).max(100).optional().describe(
    "Place across, 0 is its normal place; needs y",
  ),
  y: z.number().int().min(-100).max(100).optional().describe(
    "Place down, 0 is its normal place; needs x",
  ),
  rotation: z.number().min(0).max(360).optional().describe(
    "Degrees it is turned",
  ),
  weight: z.number().int().min(0).max(100).optional().describe(
    "How far open it is: 100 is an open eye, 0 a closed mouth",
  ),
};
const placed = (f: { x?: number; y?: number }) =>
  (f.x === undefined) === (f.y === undefined);
const placedError = {
  message: "x and y go together: the robot ignores one without the other",
};
const changes = (f: Record<string, unknown>) =>
  Object.values(f).some((v) => v !== undefined);
const changesError = { message: "say what to change" };

/** The mouth. It has no size: the robot ignores one. */
export const MouthSchema = z.strictObject(mouthFields)
  .refine(placed, placedError).refine(changes, changesError);

/** An eye. */
export const EyeSchema = z.strictObject({
  ...mouthFields,
  size: z.number().int().min(-100).max(100).optional().describe(
    "Size, 0 is normal",
  ),
}).refine(placed, placedError).refine(changes, changesError);

const faceFields = {
  leftEye: EyeSchema.optional().describe(
    "The eye on the left for someone facing the robot",
  ),
  rightEye: EyeSchema.optional().describe(
    "The eye on the right for someone facing the robot",
  ),
  mouth: MouthSchema.optional(),
};
const faceSays = (face: Record<string, unknown>) =>
  Object.values(face).some((v) => v !== undefined);
const faceError = {
  message: "give leftEye, rightEye, mouth or several of them",
};

/** The face. A feature that is left out stays as it is. */
export const FaceSchema = z.strictObject(faceFields)
  .refine(faceSays, faceError);

/** The same as the arguments of a method: swamp adds the global ones to them. */
export const FaceArguments = z.object(faceFields).refine(faceSays, faceError);

const Colour = z.string().regex(
  /^#[0-9a-fA-F]{6}$/,
  "a colour such as #A85000",
);

const lightsFields = {
  left: Colour.optional().describe(
    "Colour such as #A85000 for the LEDs on the left for someone facing the robot; #000000 is off",
  ),
  right: Colour.optional().describe(
    "Colour such as #A85000 for the LEDs on the right for someone facing the robot; #000000 is off",
  ),
  fade: z.number().min(0.1).max(60).default(0.3).describe(
    "Seconds the change of colour takes",
  ),
};
const lightsSays = (l: Record<string, unknown>) =>
  l.left !== undefined || l.right !== undefined;
const lightsError = {
  message: "give left, right or both",
};

/** The LEDs. A side that is left out stays as it is. */
export const LightsSchema = z.strictObject(lightsFields)
  .refine(lightsSays, lightsError);

/** The same as the arguments of a method: swamp adds the global ones to them. */
export const LightsArguments = z.object(lightsFields).refine(
  lightsSays,
  lightsError,
);

/** One step of a performance. */
export const StepSchema = z.strictObject({
  look: LookSchema.optional(),
  face: FaceSchema.optional(),
  lights: LightsSchema.optional(),
  holdMs: z.number().int().min(100).max(60_000).default(1000).describe(
    "Milliseconds until the next step starts",
  ),
});

export type Look = z.infer<typeof LookSchema>;
/** An eye or the mouth. */
export type Feature = z.infer<typeof EyeSchema>;
export type Face = z.infer<typeof FaceSchema>;
export type Lights = z.infer<typeof LightsSchema>;
export type Step = z.infer<typeof StepSchema>;

/** One JSON message for one part of the robot. */
export type Message = { part: Part; json: string };

/** The firmware counts in tenths of a degree. */
const tenths = (degrees: number) => Math.round(degrees * 10);

function headJson({ yaw, pitch, speed }: Look): string {
  return JSON.stringify({
    ...(yaw === undefined ? {} : { yawServo: { angle: tenths(yaw), speed } }),
    ...(pitch === undefined
      ? {}
      : { pitchServo: { angle: tenths(pitch), speed } }),
  });
}

function faceJson(face: Face): string {
  const feature = (f?: Feature) =>
    f && {
      ...f,
      ...(f.rotation === undefined ? {} : { rotation: tenths(f.rotation) }),
    };
  return JSON.stringify({
    leftEye: feature(face.leftEye),
    rightEye: feature(face.rightEye),
    mouth: feature(face.mouth),
  });
}

function lightsJson({ left, right, fade }: Lights): string {
  return JSON.stringify({
    ...(left === undefined
      ? {}
      : { leftRgbDuration: fade, leftRgbColor: left }),
    ...(right === undefined
      ? {}
      : { rightRgbDuration: fade, rightRgbColor: right }),
  });
}

/** The messages of one step, at most one for each part. */
export function messagesOf(step: Omit<Step, "holdMs">): Message[] {
  return [
    ...(step.lights
      ? [{ part: "lights" as const, json: lightsJson(step.lights) }]
      : []),
    ...(step.face
      ? [{ part: "face" as const, json: faceJson(step.face) }]
      : []),
    ...(step.look
      ? [{ part: "head" as const, json: headJson(step.look) }]
      : []),
  ];
}

/**
 * Splits a message into writes of at most `room` bytes. One that fits goes as it
 * is; a longer one goes in fragments, each behind the firmware's own header:
 * a mark, its index, how many there are and the length of the whole.
 */
export function fragment(json: string, room: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > MAX_MESSAGE) {
    throw new Error(
      `The message is ${bytes.length} bytes; the robot takes ${MAX_MESSAGE}`,
    );
  }
  if (bytes.length <= room) return [bytes];
  const size = room - FRAGMENT_HEADER;
  if (size < 1) throw new Error(`No room for a fragment in ${room} bytes`);
  const total = Math.ceil(bytes.length / size);
  return Array.from({ length: total }, (_, index) => {
    const part = bytes.subarray(index * size, (index + 1) * size);
    const out = new Uint8Array(FRAGMENT_HEADER + part.length);
    out.set([0xaa, 0x55, 0xc3, 1]);
    const header = new DataView(out.buffer);
    header.setUint16(4, index);
    header.setUint16(6, total);
    header.setUint16(8, bytes.length);
    out.set(part, FRAGMENT_HEADER);
    return out;
  });
}
