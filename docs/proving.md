# Proving

What was run before `@mimor/stackchan` was first published, on 2026-12-29, by
swamp 20261229.022328.0 on a Linux host with BlueZ, against the maintainer's own
StackChan on M5Stack's stock firmware. The maintainer watched the robot. Its
address stays out of this page.

## Verdict

**Proven**, says the maintainer, on 2026-12-29.

Every method ran against the real robot. The robot does not report what it does,
so the records only show that it acknowledged the commands. That it carried them
out is what the maintainer saw.

## The bar

- Every method runs against a real robot, with someone watching it.
- The head stays within 45 degrees to either side and 5 to 85 degrees up.
- With DANCE closed, a command fails and says what to do.
- Nothing is written to the robot's Wi-Fi settings.

## Runs

| Step                                                           | Result                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `scan`                                                         | found the one robot, at -82 dBm                                                                           |
| `status`                                                       | reachable, without pairing                                                                                |
| `look` with `yaw` -10, 10, 0, -45, 45, 0                       | completed; seen                                                                                           |
| `look` with `pitch` 45, 85, 5                                  | completed; seen, without strain                                                                           |
| `face`, surprised and back to normal                           | completed; seen                                                                                           |
| `lights`, orange and off                                       | completed; seen                                                                                           |
| `perform` of two faces that set every argument of each feature | completed, 2 of 2 steps; seen                                                                             |
| `perform` of a nod with green lights                           | completed, 4 of 4 steps; seen                                                                             |
| `look` with DANCE closed                                       | failed with "No StackChan … in range. Open the DANCE app …"; the last `command` record was left as it was |
| `status` with DANCE closed                                     | recorded as not reachable, with the same reason                                                           |

Seen earlier the same day, with versions of the code from before the last
review:

- With the robot's Wi-Fi setup page open, `status` said it was not reachable.
  Once DANCE was open again, it was found at once.
- A `perform` that was interrupted during its first step was recorded as
  `partial`, 1 of 2 steps, and the robot was left disconnected.
- A positive `yaw` turns the head to the robot's own right. The `left` lights
  and `leftEye` are on the left for someone facing it.

After that trial the README, the example colours in the argument descriptions
and one error message were changed, and nothing else in the package. On that
version `status`, `lights` and a `perform` of lights alone ran again, in orange
at the README's brightness; the maintainer saw the orange and again said
**proven**.

What the runs showed about the robot, beyond its source:

- A method takes about 6 seconds, for it finds, connects and disconnects each
  time.
- The connection had an MTU of 512, so one write takes 509 bytes. The longest
  face sent was 193 bytes.

## Not run

- A message in fragments: none was long enough on this connection. The tests
  cover it with a stand-in.
- Cancelling a run while it connects, and connecting to a robot in SETUP that
  BlueZ remembers from DANCE. The tests cover both.
- Whether the robot acknowledges a command that DANCE then ignores.
- Several robots in range, and a robot paired with the host.
- A `yaw` beyond 45 degrees, continuous rotation, and the characteristic for the
  Wi-Fi settings, which the extension never writes.
