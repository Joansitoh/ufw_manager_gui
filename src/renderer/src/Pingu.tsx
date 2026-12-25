import { useEffect, useRef, type ReactNode } from 'react'

/** The mascot: blinks, looks at the pointer and, while the app is busy, floats. */
export function Pingu({ floating = false }: { floating?: boolean }): ReactNode {
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const look = ({ clientX, clientY }: PointerEvent): void => {
      const svg = ref.current
      if (!svg) return
      const box = svg.getBoundingClientRect()
      const x = clientX - box.left - box.width / 2
      const y = clientY - box.top - box.height * 0.6
      const reach = Math.max(160, Math.hypot(x, y))
      svg.style.setProperty('--x', String(x / reach))
      svg.style.setProperty('--y', String(y / reach))
    }
    window.addEventListener('pointermove', look)
    return () => window.removeEventListener('pointermove', look)
  }, [])
  return (
    <div className="pingu" data-floating={floating || undefined} aria-hidden="true">
      <svg ref={ref} viewBox="64 64 896 896">
        <path
          className="head"
          d="M512 64C252 64 64 296 64 560S244 960 512 960S960 824 960 560S772 64 512 64Z"
        />
        <path
          className="face"
          d="M512 488C385 282 128 394 128 632C128 800 296 896 512 896S896 800 896 632C896 394 639 282 512 488Z"
        />
        <g className="eyes">
          <circle cx="352" cy="608" r="43" />
          <circle cx="672" cy="608" r="43" />
        </g>
        <path
          className="beak"
          d="M450 642H574Q594 642 582 660L526 734Q512 752 498 734L442 660Q430 642 450 642Z"
        />
      </svg>
    </div>
  )
}
