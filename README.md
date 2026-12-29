# @mimor/stackchan

A [swamp](https://swamp-club.com) extension that controls an
[M5Stack StackChan](https://docs.m5stack.com/en/StackChan) on its stock firmware
over Bluetooth LE. Its one type, `@mimor/stackchan/robot`, turns the **head**,
changes the **face**, sets the **lights**, and plays timed **performances** of
the three.

## Installation

```sh
swamp extension pull @mimor/stackchan
```

## Requirements

- swamp `20261013.185836.0` or newer.
- Linux with BlueZ and a Bluetooth LE adapter, near the robot. swamp has to run
  as a user that may use BlueZ over the system D-Bus.
- A StackChan on M5Stack's stock firmware with the **DANCE app open**. It takes
  commands only then, and nothing can open the app from here. If DANCE is not on
  its home screen, look in SETUP, Apps, App visibility.

Pairing is not needed. That also means that **anyone in Bluetooth range can
control the robot while DANCE is open**.

## Usage

Look for the robot, then make a definition with the `address` the scan prints:

```sh
swamp behavior run @mimor/stackchan/robot scan finder --json
swamp behavior create @mimor/stackchan/robot stackchan \
  --global-arg address=00:00:5E:00:53:01
```

Move it:

```sh
swamp behavior run stackchan look --input yaw=20 --input pitch=40
swamp behavior run stackchan lights --input 'left=#A85000' --input 'right=#A85000'
swamp behavior run stackchan face --input-file surprised.yaml
swamp behavior run stackchan perform --input-file nod.yaml
```

```yaml
# surprised.yaml
leftEye: { weight: 100, size: 60 }
rightEye: { weight: 100, size: 60 }
mouth: { weight: 80 }
```

```yaml
# nod.yaml
steps:
  - {
      look: { pitch: 45 },
      lights: { left: "#00A800", right: "#00A800" },
      holdMs: 600,
    }
  - { look: { pitch: 15 }, holdMs: 600 }
  - { look: { pitch: 45 }, holdMs: 600 }
  - { look: { pitch: 25 }, lights: { left: "#000000", right: "#000000" } }
```

This face is the normal one:

```yaml
leftEye: { x: 0, y: 0, rotation: 0, weight: 100, size: 0 }
rightEye: { x: 0, y: 0, rotation: 0, weight: 100, size: 0 }
mouth: { x: 0, y: 0, rotation: 0, weight: 0 }
```

## Global arguments

| Argument      | Default | Meaning                                                                                             |
| ------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `address`     | none    | Bluetooth address of the robot. Without one, the only robot in range is used; several are an error. |
| `adapter`     | `hci0`  | Bluetooth adapter of this host.                                                                     |
| `scanSeconds` | `10`    | How long to look for the robot, from 1 to 60.                                                       |

Set `address`: with it a method goes on as soon as the robot is heard, without
it every method first scans for the whole of `scanSeconds`.

## Methods

| Method    | Arguments                       | Does                                                                                               |
| --------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `scan`    | none                            | Lists the robots in range. None is not an error.                                                   |
| `status`  | none                            | Connects without sending anything, and records whether that worked. Not reachable is not an error. |
| `look`    | `yaw`, `pitch`, `speed` (`200`) | Turns the head. An angle left out stays.                                                           |
| `face`    | `leftEye`, `rightEye`, `mouth`  | Changes the features given. The others stay.                                                       |
| `lights`  | `left`, `right`, `fade` (`0.3`) | Sets the colours given, as `#RRGGBB`. `#000000` is off.                                            |
| `perform` | `steps`                         | Plays up to 100 steps, in ten minutes at most.                                                     |

- `yaw` is -128 to 128 degrees from the **home position** stored on the robot.
  Negative is the robot's own left, positive its right, which is your left when
  it faces you. If the head is not straight at `yaw=0`, set the home position on
  the robot in SETUP, Hardware Test, Servo. **That sets `pitch` 0 as well**, so
  first make the robot look straight forward, with its head level. Set with the
  head raised, a high `pitch` could drive it against its stop.
- The head moves at once. Keep it and its cable clear, and start with small
  angles: a `yaw` beyond 45 degrees to either side has not been tried.
- `pitch` is 5 to 85 degrees, the range M5Stack recommends.
- `speed` is 100 to 1000. `fade` is the time the colours change in, 0.1 to 60
  seconds.
- `leftEye` and `rightEye`, and the `left` and `right` lights, are left and
  right for someone facing the robot, unlike `yaw`.
- Keep each of the three colour values of the lights at `A8` (168) or below. The
  firmware's own voice control stops there and calls it the safe range.
  M5Stack's phone app does not, and neither does this extension.
- Open or close the mouth first and give its `rotation` in a later step. Sent
  together, the robot may draw the mouth off its place.
- A feature is `{x, y, rotation, weight, size}`, all optional. `x` and `y` go
  from -100 to 100 and only together, `rotation` is 0 to 360 degrees, `weight`
  is how far it is open from 0 to 100, and `size` is -100 to 100 and for the
  eyes only.
- A step is `{look, face, lights, holdMs}`. `holdMs` is the time until the next
  step, 100 to 60000 milliseconds, 1000 unless given. A step with only `holdMs`
  is a pause.

The records:

| Record    | Holds                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------- |
| `scan`    | `robots`: the address, name and signal strength of each.                                                |
| `status`  | `reachable`, and the `reason` when it is not.                                                           |
| `command` | The last `look`, `face`, `lights` or `perform`: `completed` or `partial`, and how many steps were sent. |

## What a completed command means

The robot confirms that it received a command, not that it carried it out. It
does not say where its head is, so nothing here can tell you. A performance is
timed by this host; its steps are not exact to the millisecond.

When a performance stops part-way, for example because the robot went out of
range or the run was cancelled, the method records `command` as `partial` and
fails. `stepsSent` counts the steps sent in full; some of the next one may have
been carried out too. The robot stays as it was at that moment.

Do not run two definitions for the same robot at once. They share one
connection, and the run that opened it closes it when it is done, which stops
the other part-way.

One robot takes one connection at a time. The StackChan phone app may hold it:
close the app when the robot is not found. A run that is killed cannot
disconnect, and then this host holds the connection. Free it with
`bluetoothctl disconnect <address>`.

After use, this host is told to forget the robot, unless it is paired or
trusted: Bluetooth would otherwise go on listing what the robot offered last
time. If a robot is not found although DANCE is open, for example after a run
was killed or another program connected to it, clear that with
`bluetoothctl remove <address>`.

`status` fails, and records nothing, when several robots are in range and no
`address` is set, and when the Bluetooth adapter is missing or switched off.

## Not covered

- Speech, sound, text on the screen, the camera and the microphones: the robot
  does not offer them over Bluetooth.
- The battery level: the published firmware always answers 96%.
- Continuous rotation of the head, and the robot's Wi-Fi settings, which
  Bluetooth does offer.
- Other firmware than M5Stack's, and hosts without BlueZ.

There is no published specification. The messages were read from
[the firmware's source](https://github.com/m5stack/StackChan), and an update of
the robot can change them.

## Development

```sh
deno task fmt:check
deno task lint
deno task check
deno task test
```

The tests run against an in-memory stand-in for BlueZ and never reach a robot.
The terms used here are in [GLOSSARY.md](GLOSSARY.md).

## Licence

MIT, see [LICENSE](LICENSE).
