// Every component in the library: the Ariakit-based interactive and display components under shadcn's names and
// props, the typography and layout pieces, and the logo.
export {
  ACTIVITY_GLYPH_STATE_LABELS,
  ActivityGlyph,
  type ActivityGlyphMark,
  type ActivityGlyphProps,
  type ActivityGlyphState,
  PullRequestIcon,
  type PullRequestIconState,
  TaskStateIcon,
  type TaskStateIconName
} from './activity-glyph'
export {
  AGENT_ICONS,
  AgentFrame,
  AgentIcon,
  type AgentRole,
  AgentSign,
  ArchitectIcon,
  ArchivistIcon,
  DeveloperIcon,
  ImproverIcon,
  OperatorIcon,
  PlannerIcon,
  ReviewerIcon,
  SecurityReviewerIcon,
  TrancheArchivistIcon
} from './agent-icons'
export {
  DOT,
  FINE,
  type GlyphAlign,
  GLYPH_DETAIL,
  Glyph,
  GLYPH_WEIGHT,
  GlyphStrokes,
  type GlyphWeight,
  HAIR,
  ICON_SIZE,
  type IconSize,
  LINE,
  MARK
} from './glyph'
export { iconMotion, type IconProps, SIGNATURE, swapMotion, useIconStill } from './icon-motion'
export { BULB, BULB_BOX, FindingsIcon, ProposalsIcon, TelemetryIcon } from './brain-step-icons'
export {
  BrandSwap,
  ClaudeOrCodexIcon,
  CliIcon,
  ConfigurationIcon,
  DeliveryIcon,
  EventsIcon,
  FactoryModeIcon,
  LogIcon,
  MachineIcon,
  OwnChecksIcon,
  ReviewedIcon,
  RunBrainIcon,
  VinayaHarnessIcon,
  WhoDecidesIcon
} from './product-icons'
export { MissionControlIcon } from './mission-control-icon'
export { VinayaMarkIcon } from './vinaya-mark-icon'
export { BrainMark, CENTRED, hexPath, VinayaBrainIcon } from './vinaya-brain-icon'
export {
  Alert,
  AlertAction,
  AlertDescription,
  type AlertProps,
  AlertTitle,
  type AlertTitleProps,
  type AlertVariant
} from './alert'
export { LiveMark, type LiveMarkSignal } from './live-mark'
export { SURFACES, useSurface } from './surface-items'
export { STATION_ONE_INK, STATION_TONES, type StationAt, StationTile, type StationTileProps } from './station-tile'
export { stationCentre, Wire, WireLight } from './station-wire'
export { Badge, type BadgeProps, type BadgeTone } from './badge'
export {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator
} from './breadcrumb'
export { Button, type ButtonProps, buttonVariants } from './button'
export { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card'
export { ChromeFrame, type ChromeFrameProps } from './chrome-frame'
export { Code, CodeBlock } from './code'
export { type CodeFile, CodeWindow, type CodeWindowProps } from './code-window'
export {
  Collapsible,
  CollapsibleContent,
  type CollapsibleContentProps,
  type CollapsibleProps,
  CollapsibleTrigger,
  type CollapsibleTriggerProps
} from './collapsible'
export { type BandCommand, CommandBand, type CommandBandProps } from './command-band'
export {
  type ComparisonColumn,
  type ComparisonFigure,
  type ComparisonGroup,
  type ComparisonLegend,
  type ComparisonRow,
  ComparisonTable,
  type ComparisonTableProps
} from './comparison-table'
export { CopyButton, type CopyButtonProps } from './copy-button'
export {
  DescriptionItem,
  type DescriptionItemProps,
  DescriptionList,
  type DescriptionListProps
} from './description-list'
export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from './dialog'
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from './dropdown-menu'
export {
  EngravedMark,
  type EngravedMarkProps,
  type Engraving,
  type EngravingStroke,
  VINAYA_ENGRAVING
} from './engraved-mark'
export { FadeSwap, type FadeSwapProps } from './fade-swap'
export { ReadingBar } from './reading-bar'
export { Input, type InputProps } from './input'
export { Popover, PopoverContent, PopoverTrigger } from './popover'
export {
  Select,
  SelectContent,
  type SelectContentProps,
  SelectGroup,
  SelectItem,
  type SelectItemProps,
  SelectLabel,
  type SelectProps,
  SelectSeparator,
  SelectTrigger,
  type SelectTriggerProps,
  SelectValue,
  type SelectValueProps
} from './select'
export { RadioGroup, type RadioGroupProps, RadioItem, type RadioItemProps } from './radio-group'
export { ScoreBadge, type ScoreBadgeProps, type ScoreBadgeVariant } from './score-badge'
export { Separator, type SeparatorProps } from './separator'
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger
} from './sheet'
export {
  SHOWCASE_TILE_HOVER,
  SHOWCASE_TILE_LIT,
  ShowcaseClose,
  ShowcaseElement,
  type ShowcaseFoot,
  ShowcaseGrid,
  ShowcaseHead,
  ShowcaseHeading,
  ShowcaseLight,
  ShowcasePage,
  ShowcasePanel,
  ShowcasePiece,
  ShowcaseSplit,
  ShowcaseSection,
  ShowcaseTile,
  ShowcaseTilePicture
} from './showcase'
export {
  type FootedCard,
  FootedCards,
  type FootedCardsProps,
  type PairedList,
  type PairedListItem,
  PairedLists,
  type PairedListsProps,
  RowPanel,
  type RowPanelItem,
  type RowPanelProps,
  RuleStrip,
  type RuleStripItem,
  type RuleStripProps
} from './shared-lines'
export { ShowcasePanelTabs } from './showcase-panel-tabs'
export { ShowcaseTabs, type ShowcaseTabsLayout } from './showcase-tabs'
export {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider
} from './sidebar'
export { Stat, type StatProps, type StatTone } from './stat'
export { COUNTED_STATES, type CountedState, StateCounts } from './state-counts'
export {
  STATE_PANEL_STATES,
  StatePanel,
  type StatePanelProps,
  type StatePanelState
} from './state-panel'
export { StatusMark, type StatusMarkProps } from './status-mark'
export {
  STATUS_INK,
  STATUS_TABLE,
  type StatusKind,
  statusOf,
  type StatusRole,
  type StatusStates
} from './status-table'
export { Switch, type SwitchProps, type SwitchTone } from './switch'
export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  type TableProps,
  TableRow
} from './table'
export {
  TableDisclosureRow,
  type TableDisclosureRowProps,
  TableRowTitle,
  type TableRowTitleProps,
  useOpenRow
} from './table-disclosure-row'
export {
  Tabs,
  type TabsChange,
  TabsContent,
  TabsList,
  type TabsListProps,
  TabsTrigger,
  type TabsTriggerProps
} from './tabs'
export { TerminalCommand } from './terminal-command'
export { Toggle, type ToggleProps } from './toggle'
export { ToggleGroup, ToggleGroupItem, type ToggleGroupItemProps, type ToggleGroupProps } from './toggle-group'
export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'
export { Logo, type LogoProps } from './display/logo'
export { Flex, type FlexProps } from './layout/flex'
export { FRAME_BAND, Frame, FrameBar, FrameSurface, type FrameSize } from './frame'
export { Heading } from './typography/heading'
export {
  closeNavigationMenus,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuLink,
  NavigationMenuTrigger,
  NavigationMenuViewport,
  useAnyNavigationMenuOpen,
  useNavigationMenuSurfaceOpen
} from './navigation-menu'
export { Text } from './typography/text'
export { toneClasses } from './typography/type-classes'
export { CraftedHexagon, type CraftedHexagonProps } from './crafted-hexagon'
export {
  AppearanceRows,
  ThemeSwitch,
  ThemeSwitchRow,
  type ThemeSwitchProps,
  type ThemeSwitchRowProps
} from './theme-switch'
export { ThemeButton, type ThemeButtonProps } from './theme-button'
