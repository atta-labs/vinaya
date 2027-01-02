import type { ComponentType } from 'react'
import type { PieceId } from '../../_data/product'
import { Alerts } from './brain/Alerts'
import { AnswerCards, AnswerTable, Questions } from './brain/Answers'
import { Board } from './brain/Board'
import { BrainBar } from './brain/BrainBar'
import { Descriptions } from './brain/Descriptions'
import { Drawer } from './brain/Drawer'
import { Feed } from './brain/Feed'
import { Figures } from './brain/Figures'
import { ReadingBars } from './brain/ReadingBars'
import { ScreenBars } from './brain/ScreenBars'
import { ScreenStates } from './brain/ScreenStates'
import { Stats } from './brain/Stats'
import { StatusMarks } from './brain/StatusMarks'
import { StateCountsSample } from './brain/StateCountsSample'
import { Rounds, TaskHead, Tokens, Waiting } from './brain/TaskParts'
import { TaskRows } from './brain/TaskRows'
import { Terminal } from './brain/Terminal'
import { Comparison } from './data/Comparison'
import { OpeningRows } from './data/OpeningRows'
import { Scores } from './data/Scores'
import { WhichTable } from './data/WhichTable'
import { AppWindow } from './harness/AppWindow'
import { Command } from './harness/Command'
import { Flow } from './harness/Flow'
import { Loop } from './harness/Loop'
import { Engraved, HexagonTile } from './harness/Marks'
import { SmallPicture } from './harness/SmallPicture'
import { StationLine } from './harness/StationLine'
import { StationStates } from './harness/StationStates'
import { LiveHexagon, StationWire } from './harness/Wires'
import { Bento } from './page/Bento'
import { PageHeads, SectionHeading } from './page/Heads'
import { Band, BigFigures, NumberedLines, Panel } from './page/Panels'
import { CardsWithFoot, CommandsOnPlate, ListPair, PanelRows, RuleColumns } from './page/SharedLines'

/** Each piece's specimen. A piece in `PRODUCT_GROUPS` without one here is a type error. */
export const PIECES: Record<PieceId, ComponentType> = {
  'page-head': PageHeads,
  'section-heading': SectionHeading,
  bento: Bento,
  'showcase-panel': Panel,
  'rule-strip': RuleColumns,
  'paired-lists': ListPair,
  'row-panel': PanelRows,
  'footed-cards': CardsWithFoot,
  'command-band': CommandsOnPlate,
  band: Band,
  'numbered-lines': NumberedLines,
  'big-figures': BigFigures,
  'station-tile': StationStates,
  'station-wire': StationWire,
  'live-hexagon': LiveHexagon,
  'station-line': StationLine,
  'flow-link': Flow,
  'small-picture': SmallPicture,
  'loop-mark': Loop,
  'hexagon-tile': HexagonTile,
  'engraved-mark': Engraved,
  'terminal-command': Command,
  'app-window': AppWindow,
  'status-mark': StatusMarks,
  stat: Stats,
  'description-list': Descriptions,
  alert: Alerts,
  'figure-strip': Figures,
  'brain-bar': BrainBar,
  'screen-bar': ScreenBars,
  'reading-bar': ReadingBars,
  'task-row': TaskRows,
  board: Board,
  'live-feed': Feed,
  'task-drawer': Drawer,
  'task-head': TaskHead,
  'waiting-notice': Waiting,
  'round-card': Rounds,
  'task-tokens': Tokens,
  'state-counts': StateCountsSample,
  terminal: Terminal,
  'answer-card': AnswerCards,
  'answer-table': AnswerTable,
  'question-list': Questions,
  'screen-states': ScreenStates,
  tables: WhichTable,
  'score-badge': Scores,
  'row-that-opens': OpeningRows,
  'comparison-table': Comparison
}
