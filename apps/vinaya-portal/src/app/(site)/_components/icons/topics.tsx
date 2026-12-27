'use client'

import { motion } from 'motion/react'
import { useId } from 'react'
import { brandPath, type Brand } from '@/process/components/BrandIcon'
import {
  AgentFrame,
  type AgentRole,
  AgentSign,
  DOT,
  Glyph,
  HAIR,
  iconMotion,
  type IconProps,
  LINE,
  MARK,
  SIGNATURE,
  swapMotion,
  useIconStill
} from '@vinaya/ui'

// The subjects the top bar's menus name that are neither a product, an agent nor a docs subject: how you work with
// the harness, where it works, what it guarantees, what you can set, the sizes of work, and the Log's parts. Drawn
// like the rest of the family: the outline in the text's ink, one detail in the accent, one move.

/** The family's hexagon, point up, as a path: its centre and its radius on the 24-unit grid. */
function hex(cx: number, cy: number, r: number): string {
  const x = r * 0.866
  const y = r * 0.5
  const at = (dx: number, dy: number) => `${(cx + dx).toFixed(2)} ${(cy + dy).toFixed(2)}`
  return `M${at(0, -r)} L${at(x, -y)} L${at(x, y)} L${at(0, r)} L${at(-x, y)} L${at(-x, -y)}Z`
}

/** A detail that scales or turns about its own centre. */
const CENTRED = 'origin-center! [transform-box:fill-box]!'

/** A detail that turns about the middle of the 24-unit grid. */
const ABOUT_MIDDLE = 'origin-[12px_12px]! [transform-box:view-box]!'

/** A brand's mark in the text's ink, `size` units wide with its top-left corner at `at`. */
function BrandMark({ brand, at, size }: { brand: Brand; at: number; size: number }) {
  return (
    <path
      fill='currentColor'
      stroke='none'
      transform={`translate(${at} ${at}) scale(${(size / 24).toFixed(4)})`}
      d={brandPath(brand)}
    />
  )
}

/** Brands taking turns in one place, each fading out as the next fades in where it stands, so no mark is ever cut
    at the icon's edge; still, only the first shows. */
function BrandSwap({ brands, at, size, paused }: { brands: Brand[]; at: number; size: number; paused: boolean }) {
  return brands.map((brand, index) =>
    paused && index > 0 ? null : (
      <motion.g key={`${paused ? 'still' : 'moving'}-${brand}`} {...swapMotion(index, brands.length, paused, 0)}>
        <BrandMark brand={brand} at={at} size={size} />
      </motion.g>
    )
  )
}

/** The agent frame's inside, a hexagon point up about the signs' centre: the window the roles slide through. */
const ROLE_WINDOW = Array.from({ length: 6 }, (_, index) => {
  const angle = ((index * 60 - 90) * Math.PI) / 180
  return `${28 + 20 * Math.cos(angle)},${33 + 20 * Math.sin(angle)}`
}).join(' ')

/** How far apart the roles stand on their strip, wider than the window so only one shows at a time. */
const ROLE_STEP = 45

/** Seconds each role holds before the next slides in. */
const ROLE_HOLD = 3

/**
 * Agents taking turns inside one frame, as the Workflow docs icon shows its roles: the frame and its eyes stay, and
 * the role signs slide through it on one strip, each holding before the next comes in. The strip ends with the first
 * role again, so each pass ends where the next begins. Still, only the first shows.
 */
function AgentSwap({ roles, className, size, weight, align, still = false }: IconProps & { roles: AgentRole[] }) {
  const paused = useIconStill(still)
  const clip = useId()
  const strip = [...roles, roles[0]]
  // per role: hold, then slide one step; the last slide lands on the first role's copy
  const times = roles.flatMap((_, index) => [
    index / roles.length,
    (index + ROLE_HOLD / (ROLE_HOLD + 1)) / roles.length
  ])
  const x = roles.flatMap((_, index) => [-index * ROLE_STEP, -index * ROLE_STEP])
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.037 1.037 53.926 53.926'>
      <defs>
        <clipPath id={clip}>
          <polygon points={ROLE_WINDOW} />
        </clipPath>
      </defs>
      <AgentFrame paused={paused} />
      <g clipPath={`url(#${clip})`}>
        {paused ? (
          <AgentSign role={roles[0] as AgentRole} paused />
        ) : (
          <motion.g
            initial={{ x: 0 }}
            animate={{ x: [...x, -roles.length * ROLE_STEP] }}
            transition={{
              duration: roles.length * (ROLE_HOLD + 1),
              repeat: Number.POSITIVE_INFINITY,
              ease: SIGNATURE,
              times: [...times, 1]
            }}
          >
            {strip.map((role, index) => (
              <g key={`${role}-${index}`} transform={`translate(${index * ROLE_STEP} 0)`}>
                <AgentSign role={role as AgentRole} paused />
              </g>
            ))}
          </motion.g>
        )}
      </g>
    </Glyph>
  )
}

export const ArchitectAndPlannerIcon = (props: IconProps) => <AgentSwap roles={['architect', 'planner']} {...props} />
/** The plan review loop's two agents: the Planner who drafts, the Reviewer who judges. */
export const PlannerAndReviewerIcon = (props: IconProps) => <AgentSwap roles={['planner', 'reviewer']} {...props} />
export const DeveloperAndReviewersIcon = (props: IconProps) => (
  <AgentSwap roles={['developer', 'reviewer', 'security-reviewer']} {...props} />
)
export const ArchivistAndImproverIcon = (props: IconProps) => <AgentSwap roles={['archivist', 'improver']} {...props} />

/** The infinity the Self-improvement icon draws, without the harness at its crossing. */
const INFINITY = 'M12 12L15.05 8.95A4.31 4.31 0 1 1 15.05 15.05L8.95 8.95A4.31 4.31 0 1 0 8.95 15.05L12 12'

export function SandboxIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.037 1.037 53.926 59.3'>
      {/* The agents' own hexagon, standing inside the walls it works within. */}
      <AgentFrame paused={paused} />
      <path {...MARK} d='M4 36V59H52V36' />
    </Glyph>
  )
}

/**
 * Claude Code or Codex, sandboxed: the agents' hexagon inside its walls, as the Sandbox icon draws it, with the two
 * marks taking turns inside it, each fading out where it stands as the other fades in. Still, Claude shows.
 */
export function SandboxedAgentsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  const brands: Brand[] = ['claude', 'codex']
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.037 1.037 53.926 59.3'>
      <AgentFrame paused={paused} />
      <path {...MARK} d='M4 36V59H52V36' />
      {brands.map((brand, index) =>
        paused && index > 0 ? null : (
          <motion.g key={`${paused ? 'still' : 'moving'}-${brand}`} {...swapMotion(index, brands.length, paused, 0)}>
            <path fill='currentColor' stroke='none' transform='translate(19 24) scale(0.75)' d={brandPath(brand)} />
          </motion.g>
        )
      )}
    </Glyph>
  )
}

export function ClaudeOrCodexIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='0 0 24 24'>
      {/* Claude slides out and Codex slides in, then back: the two marks and nothing else. */}
      <BrandSwap brands={['claude', 'codex']} at={2} size={20} paused={paused} />
    </Glyph>
  )
}

export function DesktopAppIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.071 3.571 19.857 16.857'>
      {/* The CLI icon's window, with an app's side panel and a message being written in place of the prompt. */}
      <path {...LINE} d='M2.5 4H21.5V20H2.5ZM2.5 8.4H21.5M8.4 8.4V20' />
      <path {...DOT} d='M5.60 5.05 L6.59 5.62 L6.59 6.77 L5.60 7.35 L4.60 6.77 L4.60 5.62Z' />
      <path {...LINE} d='M8.90 5.05 L9.89 5.62 L9.89 6.77 L8.90 7.35 L7.90 6.77 L7.90 5.62Z' />
      <path {...LINE} d='M12.20 5.05 L13.19 5.62 L13.19 6.77 L12.20 7.35 L11.20 6.77 L11.20 5.62Z' />
      <path {...LINE} d='M11.6 12.2H18.4' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...LINE}
        pathLength='1'
        d='M11.6 16.2H16'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

export function TrackerIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2 2 20.2 20.2'>
      {/* Linear, Jira and GitHub take turns; the hexagon beside them is the work that starts there. */}
      <BrandSwap brands={['linear', 'jira', 'github']} at={2} size={17} paused={paused} />
      <motion.g key={paused ? 'still-dot' : 'moving-dot'} className={CENTRED} {...iconMotion('mv-glow', paused)}>
        <path {...DOT} d={hex(19.7, 19.7, 2.5)} />
      </motion.g>
    </Glyph>
  )
}

export function ForgeIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2 2 20.2 20.2'>
      {/* GitHub and GitLab take turns; the hexagon beside them is the work that lands there. */}
      <BrandSwap brands={['github', 'gitlab']} at={2} size={17} paused={paused} />
      <motion.g key={paused ? 'still-dot' : 'moving-dot'} className={CENTRED} {...iconMotion('mv-glow', paused)}>
        <path {...DOT} d={hex(19.7, 19.7, 2.5)} />
      </motion.g>
    </Glyph>
  )
}

export function MachineIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.161 5.811 19.678 13.378'>
      {/* Local or remote, in one place: the computer, with the work on its screen, gives way to a server with a cloud
          centred behind it, the cloud and the server sharing one centre, the work now on the server's light; then the computer again. Still, the computer. */}
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('mv-fade-out', paused)}>
        <path {...LINE} d='M5 6.25H19V15.75H5ZM2.6 18.75H21.4' />
        <path {...DOT} d={hex(12, 11, 2)} />
      </motion.g>
      {paused ? null : (
        <motion.g key='moving-2' {...iconMotion('mv-fade-in', paused)}>
          <path
            {...LINE}
            d='M4 17.7L2.6 15.5L3.6 13.1L6 12.5L7.2 9.3L10 7.5L13 7.3L15.8 8.7L17 11.1L19.6 11.5L21.4 13.7L21 16.3L19.6 17.7Z'
          />
          <path {...LINE} className='fill-background' d='M8 8.5H16V12.1H8ZM8 12.9H16V16.5H8Z' />
          <path {...LINE} d='M9.6 10.3H11.6M9.6 14.7H11.6' />
          <path {...DOT} d={hex(14, 10.3, 1)} />
        </motion.g>
      )}
    </Glyph>
  )
}

export function ReviewedIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 6.071 19.357 12.357'>
      <path {...LINE} d='M3 13L7.5 17.5L16 7' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M11.5 16L13 17.5L21.5 6.5'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

export function InScopeIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='3.571 3.571 16.857 16.857'>
      <path {...LINE} d='M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={CENTRED} {...iconMotion('mv-glow', paused)}>
        <path {...DOT} d={hex(12, 12, 2.6)} />
      </motion.g>
    </Glyph>
  )
}

export function EvidenceIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='5.571 2.571 13.857 18.857'>
      <path {...LINE} d='M6 3H14L19 8V21H6ZM14 3V8H19' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M9.2 14.6L11.4 16.8L15.6 12.2'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

/** The factory as one hexagon, as it is carved into its tile (hero-tiles/tiles-marks.ts). */
export function FactoryModeIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.971 1.171 20.057 21.857'>
      <path {...LINE} d='M12 22.6L2.4 17.06V6.94L8.3 10.35V6.94L14.2 10.35V1.6L21.6 5.87V17.06Z' />
      <motion.g
        key={paused ? 'still-1' : 'moving-1'}
        className='origin-center! [transform-box:fill-box]!'
        {...iconMotion('a-pulse', paused)}
      >
        <path {...DOT} d={hex(12, 16, 2.6)} />
      </motion.g>
    </Glyph>
  )
}

export function LogServerIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='3.571 3.571 16.857 16.857'>
      <path {...LINE} d='M4 4H20V10.5H4ZM4 13.5H20V20H4ZM7 16.75H8.6' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('mv-blink', paused)}>
        <path {...DOT} d={hex(7.8, 7.25, 1.4)} />
      </motion.g>
    </Glyph>
  )
}

export function OwnChecksIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='3.571 5.571 17.857 14.857'>
      <path {...LINE} d='M4 6H14M4 12H14M4 18H10' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={CENTRED} {...iconMotion('mv-new', paused)}>
        <path {...MARK} d='M18 14V20M15 17H21' />
      </motion.g>
    </Glyph>
  )
}

export function ComplexWorkIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 2.571 18.857 18.857'>
      <path {...LINE} d='M12 3L21 7.5L12 12L3 7.5ZM3 12L12 16.5L21 12' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M3 16.5L12 21L21 16.5'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

export function MediumWorkIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 4.571 18.857 14.857'>
      <path {...LINE} d='M12 5L21 9.5L12 14L3 9.5Z' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M3 14.5L12 19L21 14.5'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

export function SimpleTaskIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 6.571 18.857 10.857'>
      <path {...LINE} d='M12 7L21 12L12 17L3 12Z' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={CENTRED} {...iconMotion('mv-glow', paused)}>
        <path {...DOT} d={hex(12, 12, 1.9)} />
      </motion.g>
    </Glyph>
  )
}

export function HotIssueIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='6.571 2.571 10.857 17.357'>
      <path
        {...LINE}
        d='M12 3C12 7 17 9 17 14.5A5 5 0 0 1 7 14.5C7 12.5 8 11 9 10C9.5 12 10.5 12.5 11 12.5C10.5 9 11 5.5 12 3Z'
      />
      <motion.g
        key={paused ? 'still-1' : 'moving-1'}
        className='origin-bottom! [transform-box:fill-box]!'
        {...iconMotion('mv-flame', paused)}
      >
        <path
          {...MARK}
          d='M12 17.6C11 17.6 10.4 17 10.4 16.2C10.4 15.2 12 14 12 14C12 14 13.6 15.2 13.6 16.2C13.6 17 13 17.6 12 17.6Z'
        />
      </motion.g>
    </Glyph>
  )
}

export function ToolCatalogueIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 5.571 18.857 14.857'>
      <path {...LINE} d='M3 9H21V20H3ZM9 9V6H15V9M3 13.5H9M15 13.5H21' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('mv-blink', paused)}>
        <path {...MARK} d='M10.5 12V15H13.5V12' />
      </motion.g>
    </Glyph>
  )
}

export function MissionControlIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 2.571 18.857 18.857'>
      {/* A radar: the sweep turns at one even speed and lights the blip as it passes. */}
      <circle {...LINE} cx='12' cy='12' r='9' />
      <circle {...LINE} cx='12' cy='12' r='4.5' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} className={ABOUT_MIDDLE} {...iconMotion('mv-sweep', paused)}>
        <path fill='currentColor' stroke='none' className='fill-ring/15' d='M12 12L4.21 7.5A9 9 0 0 1 7.5 4.21Z' />
        <path fill='currentColor' stroke='none' className='fill-ring/35' d='M12 12L7.5 4.21A9 9 0 0 1 12 3Z' />
        <path {...MARK} d='M12 12V3' />
      </motion.g>
      <motion.g key={paused ? 'still-2' : 'moving-2'} {...iconMotion('mv-blip', paused)}>
        <path {...DOT} d={hex(16.6, 8.2, 1.4)} />
      </motion.g>
    </Glyph>
  )
}

export function OwnLoopIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.052 7.152 21.896 9.697'>
      {/* A loop of your own: the accent travels the whole infinity at one even speed; still, it rests on one loop. */}
      <path {...LINE} d={INFINITY} />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d={paused ? 'M15.05 8.95A4.31 4.31 0 1 1 15.05 15.05' : INFINITY}
        {...iconMotion('mv-travel', paused)}
        strokeDasharray={paused ? undefined : '0.22 0.78'}
      />
    </Glyph>
  )
}

export function LogSdkIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='1.742 2.742 20.516 20.316'>
      {/* An open toolbox, a plain wrench lying level across its front, its mark: the Log's terminal goes down into it until only its LOGS bar shows,
          uncovering the box's upper back; the box's outline never changes size. Still, the terminal is in. */}
      <path {...LINE} className='fill-background' d='M3.6 9.6V4.6L5 3.2H19L20.4 4.6V9.6Z' />
      <path {...LINE} className='fill-background' d='M2.2 11L3.6 9.6H20.4L21.8 11V11.6H2.2Z' />
      <motion.g key={paused ? 'still-1' : 'moving-1'} {...iconMotion('sdk-enter', paused)}>
        <path {...LINE} className='fill-background' d='M4.4 6.8H19.6V18.2H4.4ZM4.4 11H19.6' />
        <path
          {...HAIR}
          d='M8.75 8.2V9.6H9.85M11.1 8.14L11.75 8.52V9.28L11.1 9.66L10.45 9.28V8.52ZM13.45 8.2H12.35V9.6H13.45V8.9H12.9M15.25 8.2H14.15V8.9H15.25V9.6H14.15'
        />
      </motion.g>
      <path {...LINE} className='fill-background' d='M2.2 11.6H21.8V21.2L20.4 22.6H3.6L2.2 21.2Z' />
      <path
        {...MARK}
        d='M16.46 17.86H18.5L17.61 19.4H14.95L14.11 17.96H5.07V16.25H14.11L14.95 14.8H17.61L18.5 16.34H16.46Z'
      />
    </Glyph>
  )
}

export function EventsIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.3 2.9 19.4 18.2'>
      {/* Two ends of an open connection: events stream one way without a pause, the other line answers. */}
      <path {...LINE} d={hex(5.5, 6.5, 3.2)} />
      <path {...LINE} d={hex(18.5, 17.5, 3.2)} />
      <path {...LINE} d='M15.7 17.5H8.5A3 3 0 0 1 5.5 14.5V9.7' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M8.3 6.5H15.5A3 3 0 0 1 18.5 9.5V14.3'
        {...iconMotion('mv-travel', paused)}
        strokeDasharray={paused ? undefined : '0.13 0.12'}
      />
    </Glyph>
  )
}

export function DeliveryIcon({ className, size, weight, align, still = false }: IconProps) {
  const paused = useIconStill(still)
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2.571 2.571 18.857 18.857'>
      <path {...LINE} d='M21 3L14.5 21L10.5 13.5L3 9.5Z' />
      <motion.path
        key={paused ? 'still-1' : 'moving-1'}
        {...MARK}
        pathLength='1'
        d='M10.5 13.5L21 3'
        {...iconMotion('mv-draw', paused)}
        strokeDasharray={paused ? undefined : 1}
      />
    </Glyph>
  )
}

/* ── Shipping: a ship head on, its hull a hexagon's lower half, on water cut at the hexagon's angles ── */
export function ShippingIcon({ className, size, weight, align }: IconProps) {
  return (
    <Glyph size={size} weight={weight} align={align} className={className} viewBox='2 1.5 20 21'>
      <path {...LINE} d='M12 7.5L18.93 11.5L15.18 18H8.82L5.07 11.5Z' />
      <path {...LINE} d='M8.5 9.5V5.5H15.5V9.5M12 5.5V2.5' />
      <path {...MARK} d='M12 10.5V15.5' />
      <path {...LINE} d='M3 21.5L6 19.8L9 21.5L12 19.8L15 21.5L18 19.8L21 21.5' />
    </Glyph>
  )
}
