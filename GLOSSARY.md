# StackChan

The language of `@mimor/stackchan`, a swamp extension that controls an
[M5Stack StackChan](https://docs.m5stack.com/en/StackChan).

## Language

**Robot**: One StackChan. _Avoid_: device, bot

**DANCE**: The app of the stock firmware that listens to Bluetooth. The robot is
in range only while it is open.

**In range**: Heard by this host during a scan. A robot BlueZ only remembers is
not in range. _Avoid_: online, visible

**Reachable**: In range, lets itself be connected to, and offers control of its
head, face and lights.

**Home position**: Where the head is at yaw 0 and pitch 0, as stored on the
robot. It is meant to be looking straight forward, and is so only when it was
set so. _Avoid_: centre, zero

**Yaw** and **pitch**: The head's angle to the side and up, in degrees. _Avoid_:
pan, tilt

**Face**: The eyes and the mouth on the screen. _Avoid_: avatar, expression

**Feature**: One eye, or the mouth.

**Weight**: How far a feature is open, from 0 to 100. _Avoid_: openness

**Lights**: The two rows of LEDs, left and right. _Avoid_: neon, RGB

**Step**: A look, a face and lights that are sent together, and the time until
the next one.

**Performance**: Steps played in order over one connection. _Avoid_: dance,
animation
