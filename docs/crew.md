# The 3D ink crew

Six original vinyl-toy characters, built from code (no model files), that dance to the beat clock. They appear in two
places:

- **Visuals mode:** mini dancers on the sound line. Everything else about the visuals is unchanged.
- **Band mode** (`V`, or the switch in the top bar): the crew plays as a band on a printed set, with its own panel cuts.
  Settings → Band picks "With dancers" (four players, two dancers) or "Full band" (all six play).

| Character | Plays  | Signature move | On the floor            |
| --------- | ------ | -------------- | ----------------------- |
| Riso      | Bass   | Toprock        | Headspin                |
| Kiko      | Guitar | Running man    | Backspin                |
| Tape      | Keys   | Pop and hit    | Windmill                |
| Sol       | Vocals | Waack          | Floor kicks into freeze |
| Boon      | Drums  | Stomp and jab  | Floor kicks into freeze |
| Pip       | Congas | Tutting        | Backspin                |

## Files (`src/render/crew3d/`)

| File        | What it does                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `moves.ts`  | The choreography: key poses per beat, routines per mood, who takes the floor. No three.js; unit tested. |
| `lineup.ts` | Where everyone stands in Band mode, and the per-song order dancers join in. No three.js.                |
| `shapes.ts` | Geometry helpers, the shared vinyl material, and `Loft` (a limb re-skinned along a curve every frame).  |
| `figure.ts` | One character: bones, two-bone IK, springs that chase the pose, floor contact.                          |
| `cast.ts`   | The six characters.                                                                                     |
| `band.ts`   | Instruments, the backing patterns, and hands that follow the notes.                                     |
| `crew3d.ts` | The renderer: one WebGL canvas, one simulation step per frame, and the three pictures (below).          |
| `host.ts`   | Loads the chunk once, shares it between the live and clip stages, and decides when to fall back.        |

`Stage` asks for a picture and copies it into its 2D canvas: `dancers()` for the sound line, `band()` for the whole
band, `closeUp()` for one panel. The band's paper starburst, halftone floor and panels are 2D, in
`src/render/layers/bandstand.ts`, and use the current look's inks.

## Timing

Poses are written on the count. The springs that smooth them lag by about `1.44 / stiffness` seconds, so `sample()`
reads the choreography that far ahead and hits land on the beat. The clock is `Crew.ph` in
`src/render/layers/crew.ts`; the crew never touches beat detection.

The band plays its own patterns (one per mood) in time with the song. It does not transcribe the song's real drum or
guitar parts. The kick drum also moves with the song's own kick, and the singer's mouth opens wider when the voice range
is louder.

## Rules

- **Calm mode:** half-time, small moves, no jumps, spins, floor moves or panel cuts.
- **Band panel cuts** brighten the whole frame, so each one spends a flash from `FlashBudget` and they are at least five
  seconds apart (apart from a scripted drop). Don't bypass this.
- **No 3D graphics:** the flat dancers in `layers/crew.ts` take over in Visuals mode, and Band mode switches back with a
  message. Software rendering counts as "no 3D" for the mini dancers, but Band mode still runs if someone picks it.
- **Shared simulation:** `step()` runs once per frame time. The clip stage draws the same moment again; it must not
  advance the figures.

## Previewing

`npm run dev`, then open `/#crew3d` to accept software rendering in Visuals mode (dev server only). The browser tests
read `data-crew` on the stage canvas: `band`, `3d`, `flat` or empty.

## Adding a move

Add it to `MOVES` in `moves.ts` with key poses at beat positions, then name it in a routine or as someone's `sig` or
`solo`. `mir: 1` repeats it mirrored, and `floor: 1` limits it to one dancer at a time. The unit tests check that every
move is finite, loops cleanly and keeps every figure above the floor.
