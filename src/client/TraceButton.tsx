/**
 * The trace button: a small persistent control in the composer's left tool row.
 *
 * It is a slot occupant rather than an overlay child on purpose — the overlay
 * repaints its content, and a button recreated there loses any click that
 * straddles a repaint (press on one node, release on its replacement).
 *
 * The icon is three meshed gears drawn here (original artwork, no imported
 * assets). The path data is generated from polar coordinates with eight teeth
 * each; a stroke-based approximation was tried first and dissolved into two
 * rings at 16px, so real tooth geometry is used instead.
 *
 * The three gears form a gear TRAIN, not a triangle: the two lower gears are
 * separated (their tips do not overlap), while the upper gear meshes with both.
 * That is the only arrangement where "adjacent gears turn opposite ways" can be
 * true — three mutually touching gears cannot turn at all.
 *
 * Tooth counts are equal, so meshing requires equal angular speed: the upper
 * gear runs clockwise, both lowers counter-clockwise, at the same period.
 *
 * The paths are also phase-shifted per gear (33.1°, 10.6°, 11.9°) so that a tooth
 * of one gear sits in the gap of its neighbour along the line of centres —
 * equal speeds alone would still grind teeth together.
 *
 * They turn while a prediction is running, and also while hovered, so the
 * motion can be checked without waiting for a prediction.
 *
 * @module dsh-next-prompt/client/TraceButton
 */
import { useEffect, useState } from 'react'
import { getActivity, subscribeActivity, type Activity } from './activity.ts'
import { T } from './i18n.ts'
import { openTrace } from './overlay.ts'

/** Eight-tooth outline centred on (12, 8). */
const TOP_GEAR = 'M15.27 9.14L16.2 10.08L15.41 11.29L14.17 10.81A3.4 3.4 0 0 1 13.65 11.17L13.64 12.5L12.23 12.79L11.69 11.59A3.4 3.4 0 0 1 11.06 11.47L10.12 12.4L8.91 11.61L9.39 10.37A3.4 3.4 0 0 1 9.03 9.85L7.7 9.84L7.41 8.43L8.61 7.89A3.4 3.4 0 0 1 8.73 7.26L7.8 6.32L8.59 5.11L9.83 5.59A3.4 3.4 0 0 1 10.35 5.23L10.36 3.9L11.77 3.61L12.31 4.81A3.4 3.4 0 0 1 12.94 4.93L13.88 4L15.09 4.79L14.61 6.03A3.4 3.4 0 0 1 14.97 6.55L16.3 6.56L16.59 7.97L15.39 8.51Z'
/** Same gear centred on (8.1, 15.2). */
const LEFT_GEAR = 'M10.68 15.02L11.9 15.53L11.63 16.95L10.31 16.98A3.4 3.4 0 0 1 9.96 17.52L10.46 18.74L9.27 19.56L8.31 18.65A3.4 3.4 0 0 1 7.68 18.78L7.17 20L5.75 19.73L5.72 18.41A3.4 3.4 0 0 1 5.18 18.06L3.96 18.56L3.14 17.37L4.05 16.41A3.4 3.4 0 0 1 3.92 15.78L2.7 15.27L2.97 13.85L4.29 13.82A3.4 3.4 0 0 1 4.64 13.28L4.14 12.06L5.33 11.24L6.29 12.15A3.4 3.4 0 0 1 6.92 12.02L7.43 10.8L8.85 11.07L8.88 12.39A3.4 3.4 0 0 1 9.42 12.74L10.64 12.24L11.46 13.43L10.55 14.39Z'
/** Same gear centred on (15.9, 15.2). */
const RIGHT_GEAR = 'M20.09 15.09L21.29 15.63L21 17.04L19.67 17.05A3.4 3.4 0 0 1 19.31 17.57L19.79 18.81L18.58 19.6L17.64 18.67A3.4 3.4 0 0 1 17.01 18.79L16.47 19.99L15.06 19.7L15.05 18.37A3.4 3.4 0 0 1 14.53 18.01L13.29 18.49L12.5 17.28L13.43 16.34A3.4 3.4 0 0 1 13.31 15.71L12.11 15.17L12.4 13.76L13.73 13.75A3.4 3.4 0 0 1 14.09 13.23L13.61 11.99L14.82 11.2L15.76 12.13A3.4 3.4 0 0 1 16.39 12.01L16.93 10.81L18.34 11.1L18.35 12.43A3.4 3.4 0 0 1 18.87 12.79L20.11 12.31L20.9 13.52L19.97 14.46Z'

/**
 * Three meshed gears.
 *
 * 22px is deliberate: at 16px the teeth close up and the mark reads as blobs,
 * which is what the first attempt looked like.
 * @returns the icon.
 */
function Gears(): JSX.Element {
  return (
    <svg className="dsh-np-gear" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <g className="dsh-np-gear__top"><path d={TOP_GEAR} /><circle cx="12" cy="8.2" r="1.5" /></g>
      <g className="dsh-np-gear__left"><path d={LEFT_GEAR} /><circle cx="7.3" cy="15.4" r="1.5" /></g>
      <g className="dsh-np-gear__right"><path d={RIGHT_GEAR} /><circle cx="16.7" cy="15.4" r="1.5" /></g>
    </svg>
  )
}

/**
 * The trace button.
 * @returns the button.
 */
export function TraceButton(): JSX.Element {
  const [activity, setCurrent] = useState<Activity>(getActivity)
  useEffect(() => subscribeActivity(() => { setCurrent(getActivity()) }), [])
  return (
    <button
      type="button"
      className="dsh-np-trace-trigger"
      data-activity={activity}
      title={T('trace.title')}
      aria-label={T('trace.title')}
      onMouseDown={(event) => { event.preventDefault() }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        openTrace()
      }}
    >
      <Gears />
    </button>
  )
}
