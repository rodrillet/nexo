import type { SVGProps } from 'react'
// Geometria Nexo. Grade de 24 unidades, terminais arredondados e junções abertas.
type Props = SVGProps<SVGSVGElement> & { size?: number | string }
export type NexoIcon = (props: Props) => React.JSX.Element
const ring = 'M12 2.7a9.3 9.3 0 1 1-.01 0Z'
const panel = 'M6 4h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V7q0-3 3-3Z'
const tick = 'M7.8 12.2l3 3 5.7-6.3'
const cal = 'M5.5 5.5h13q2.5 0 2.5 2.5v10q0 3-3 3H6q-3 0-3-3V8q0-2.5 2.5-2.5ZM8 3v5m8-5v5M3 10.4h18'
const head = 'M10 3.1a3.9 3.9 0 1 1-.01 0Z'
const paths = {
  HardDrive:
    'M3 13 5.5 5q.4-1.4 2-1.4h9q1.6 0 2 1.4L21 13M5.5 12h13Q21 12 21 15v3q0 2-2.5 2h-13Q3 20 3 18v-3q0-3 2.5-3ZM7.5 16h.3m3 0h.3',
  Archive: 'M3 4h18v5H3ZM5 9v9q0 2 2 2h10q2 0 2-2V9M10 13h4',
  Undo: 'M9 4 3 10l6 6M4 10h11a6 6 0 0 1 6 6v3',
  Shield: 'M12 2 3.8 5v6q0 6 8.2 11 8.2-5 8.2-11V5Z' + tick,
  Bookmark: 'M5 5q0-2 2-2h10q2 0 2 2v16l-7-4-7 4Z',
  CircleSlash: ring + 'M6 18 18 6',
  CircleX: ring + 'M8 8l8 8m0-8-8 8',
  GitMerge: 'M6 7v14M6 2a2.5 2.5 0 1 0 .01 0ZM6 8q0 7 10 7m3-2.5a2.5 2.5 0 1 0 .01 0Z',
  TriangleAlert: 'M12 3l10 17H2ZM12 10v4m0 3v.1',
  Tags: 'M2 4h9l9 9-8 8L2 11ZM7 7v1M14 3l8 8',
  ExternalLink: 'M10 5H4v15h15v-6M20 4 10 14M14 4h6v6',
  Milestone: 'M12 2v3m0 8v9M3 5h14l4 4-4 4H3Z',

  Plus: 'M12 4v16M4 12h16',
  X: 'M5.7 5.7l12.6 12.6M5.7 18.3 18.3 5.7',
  Check: 'M4 12.5 9.4 18 20 6.1',
  CheckCheck: 'M2 13l4 4 10-11M10.4 14.6l2.4 2.4L22 7',
  ArrowRight: 'M3 12h17m-6.5-6.7L20.2 12l-6.7 6.7',
  ArrowLeft: 'M21 12H4m6.5-6.7L3.8 12l6.7 6.7',
  ArrowUpRight: 'M5 19 18.7 5.3H8.2m10.5 0v10.5',
  ArrowRightLeft: 'M3 8h17l-4-4M21 16H4l4 4',
  ChevronLeft: 'M14.8 5.8 8.6 12l6.2 6.2',
  ChevronRight: 'M9.2 5.8l6.2 6.2-6.2 6.2',
  ChevronUp: 'M5.9 15.1 12 9l6.1 6.1',
  ChevronDown: 'M5.9 8.9 12 15l6.1-6.1',
  ChevronsUp: 'M6 12l6-6 6 6M6 18l6-6 6 6',
  Equal: 'M5 9.3h14M5 14.7h14',
  Ellipsis: 'M5 12a.7.7 0 1 1 0 .1M12 12a.7.7 0 1 1 0 .1M19 12a.7.7 0 1 1 0 .1',
  CircleAlert: ring + 'M12 7.1v5.6m0 3.8v.15',
  CircleCheck: ring + tick,
  CheckCircle2: ring + tick,
  CirclePlus: ring + 'M8 12h8m-4-4v8',
  CircleDot: ring + 'M12 10a2 2 0 1 0 .01 0Z',
  CircleDashed: ring,
  Activity: 'M2 13h4.5L10 4l4 16 3.5-9L20 13h2',
  Search: 'M10.2 3a7.2 7.2 0 1 0 .01 0ZM15.4 15.6l5.2 5.2',
  SquareKanban: panel + 'M7.6 8v5.3M12 8v8M16.4 8v3.6',
  Columns3: panel + 'M9.1 4v16M15 4v16',
  PanelRight: panel + 'M14.5 4v16',
  AppWindow: panel + 'M3 9h18',
  Maximize: 'M9 4H6q-2 0-2 2v3m11-5h3q2 0 2 2v3M9 20H6q-2 0-2-2v-3m11 5h3q2 0 2-2v-3',
  PanelLeft: panel + 'M9 4v16M5.8 8h.6',
  Monitor: panel.replace('v10', 'v7') + 'M12 17v4m-4 0h8',
  CalendarClock: cal + 'M14.5 12.6a3.5 3.5 0 1 1-.01 0ZM14.5 14.5v1.7l1.3.8',
  CalendarDays: cal + 'M7.7 14h.3m4 0h.3m4 0h.3m-9 3.6H8m4 0h.3',
  CalendarPlus: cal + 'M12 13v5m-2.5-2.5h5',
  ChartNoAxesColumn: 'M4.6 19.5v-6M12 19.5v-15M19.4 19.5v-10',
  ChartColumn: 'M3 3v17.5h18M7.5 16v-5m5 5V5m5 11V8',
  ChartArea: 'M3 3v17.5h18M6 16l5-9 4 5 5-7v11Z',
  Clock3: ring + 'M12 6.2v6l4 1.8',
  Timer: 'M12 5.3a8.3 8.3 0 1 1-.01 0ZM9 2h6m3 5 2-2m-8 8.5l3-4',
  List: 'M3 6h1m-1 6h1m-1 6h1M9 6h12M9 12h12M9 18h12',
  ListChecks: 'M2 6l2.3 2.5L8 4m-6 12 2.3 2.5L8 14M12 7h9m-9 10h9',
  ListFilter: 'M3 5.5h18M3 12h13M3 18.5h7',
  Filter: 'M3 4h18l-7 9v5l-4 2v-7Z',
  FilterX: 'M3 4h18l-5 6m-8 0L3 4m5 6 2 3v7l3-1M16 14l5 6m0-6-5 6',
  ArrowDownWideNarrow: 'M6 3v17m-4-4 4 4 4-4M12 5h9m-9 5h6m-6 5h3',
  Folder: 'M3 7q0-3 3-3h3l3.2 3H19q2 0 2 2v8q0 3-3 3H6q-3 0-3-3ZM3 10h18',
  FolderKanban: 'M3 7q0-3 3-3h3l3.2 3H19q2 0 2 2v8q0 3-3 3H6q-3 0-3-3ZM8 11v3m4-3v5m4-5v2',
  UserRound: head + 'M3 20q0-6 7-6t7 6Z',
  UsersRound: head + 'M3 20q0-6 7-6t7 6ZM16 4q5 3 .4 7M19 14q3 1 3 5',
  Trash2: 'M3 6h18M9 6V3h6v3M5.5 6l1 13q.1 2 2.1 2h6.8q2 0 2.1-2l1-13M10 10v7m4-7v7',
  LockKeyhole: 'M7 10V7a5 5 0 1 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM12 14.2v2.6',
  Pencil: 'M4 15 15 4q2-2 4 0l1 1q2 2 0 4L9 20l-6 1ZM13 6l5 5M4 15l5 5',
  Play: 'M6 4q0-2 2-.8l12 7.6q2 1.2 0 2.4L8 20.8Q6 22 6 20Z',
  Pause: 'M8 4v16M16 4v16',
  Keyboard: panel + 'M7 9h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1M7 12h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1M9 15.5h6',
  Command: 'M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3Z',
  Box: 'M12 2 21 7v10l-9 5-9-5V7ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  Orbit:
    'M4 8a9 9 0 0 0 12 12m4-4A9 9 0 0 0 8 4m4 4.7a3.3 3.3 0 1 0 .1 0ZM5.5 3a2 2 0 1 1-.1 0ZM19 17a2 2 0 1 1 .1 0Z',
  MessageSquare: 'M6 4h12q3 0 3 3v8q0 3-3 3H9l-5 3V7q0-3 2-3ZM8 9h9m-9 4h6',
  MessagesSquare: 'M3 4h14v11H8l-5 3ZM8 8h5m8 1v12l-4-2h-6',
  Send: 'M2 10 21 3l-7 19-3.4-8.6ZM11 13 21 3',
  Link2: 'M10 7l2-2a5 5 0 0 1 7 7l-3 3M14 17l-2 2a5 5 0 1 1-7-7l3-3m.8 6.2 6.4-6.4',
  Copy: 'M8 8h13v13H8ZM16 5V3H3v13h2',
  ClipboardList: 'M8 5H4v16h16V5h-4M9 3h6v4H9ZM8 12h8m-8 4h6',
  Camera: 'M3 7h5l2-3h4l2 3h5v13H3ZM12 9.5a4 4 0 1 0 .01 0Z',
  Moon: 'M20 15A9.4 9.4 0 1 1 9 3Q7 16 20 15Z',
  Sun: 'M12 7a5 5 0 1 0 .01 0ZM12 2v1m0 18v1M2 12h1m18 0h1M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  EyeOff: 'M3 3l18 18M4 9l-2 3q5 8 13 6m5-3 2-3Q16 4 9 6m.2 4A3 3 0 0 0 14 15',
  RefreshCw: 'M20 9A8 8 0 0 0 5 7m15-4v6h-6M4 15a8 8 0 0 0 15 2M4 21v-6h6',
  History: 'M4 10a8.6 8.6 0 1 1 1 7M4 4v6h6M12 7v5l3 2',
  Settings:
    'M10 2h4l1 3 3 .9 2.4 3.7L19 12l1.4 2.4-2.4 3.7-3 .9-1 3h-4l-1-3-3-.9-2.4-3.7L5 12 3.6 9.6 6 5.9 9 5ZM12 8.3a3.7 3.7 0 1 1 .01 0Z',
  Settings2: 'M3 7h4m6 0h8M7 7a3 3 0 1 1 .01 0ZM3 17h9m6 0h3m-9 0a3 3 0 1 1 .01 0Z',
  FileSearch: 'M12 21H4V3h10l5 5v3M13 3v6h6M15.5 12a3.5 3.5 0 1 0 .01 0ZM18 18l3 3',
  GitBranch:
    'M6 8v8m0-13a2.5 2.5 0 1 1-.01 0ZM6 16a2.5 2.5 0 1 1-.01 0ZM18 3a2.5 2.5 0 1 1-.01 0Zm0 5q0 5-12 5',
  GitCommitHorizontal: 'M12 7a5 5 0 1 1-.01 0ZM2 12h5m10 0h5',
  GitPullRequest:
    'M6 8v8m0-13a2.5 2.5 0 1 1-.01 0ZM6 16a2.5 2.5 0 1 1-.01 0ZM18 16a2.5 2.5 0 1 1-.01 0ZM18 16V9q0-4-4-4h-2m3-3-3 3 3 3',
  Workflow: 'M3 3h7v7H3ZM14 14h7v7h-7ZM6.5 10v4q0 3.5 4 3.5H14',
  Siren: 'M5 18v-3a7 7 0 0 1 14 0v3M3 18h18v3H3ZM12 2v2M4 5l2 2m14-2-2 2M9 14l1-2',
  Cable: 'M4 3v4m5-4v4M2 7h9v1q0 4-4 4v4c0 7 11 7 11-1v-3m-2-4V5h4v3m-6 0h8v4h-8Z',
  PlugZap: 'M7 4v5m6-5v5M4 9h12v2a6 6 0 0 1-6 6v4M21 2l-3 4h4l-3 4',
  Radio: 'M12 10a2 2 0 1 1-.01 0ZM7 7q-4 5 0 10m10-10q4 5 0 10M4 4q-6 8 0 16M20 4q6 8 0 16',
  Cloud: 'M7 19a5 5 0 0 1-1-10A7 7 0 0 1 19 11a4.1 4.1 0 0 1-1 8Z',
  Database: 'M4 6a8 3.4 0 1 0 16 0 8 3.4 0 1 0-16 0v12a8 3.4 0 0 0 16 0V6M4 12a8 3.4 0 0 0 16 0',
  Server: 'M3 3h18v7H3ZM3 14h18v7H3ZM7 6.5h.2M7 17.5h.2',
  Globe: ring + 'M3 12h18M12 3q-8 9 0 18 8-9 0-18Z',
  WifiOff: 'M3 3l18 18M4 9l-2 2m5 3q2-2 5-2M10 6q6-1 12 5m-10 7v.3',
  Tag: 'M3 3h9l10 10-9 9L3 12ZM8 7a1 1 0 1 0 .01 0Z',
  Bell: 'M4 17q2-2 2-7a6 6 0 0 1 12 0q0 5 2 7ZM10 20q2 3 4 0',
  Inbox: 'M3 13l4-9h10l4 9v7H3ZM3 13h6q3 6 6 0h6',
}
function icon(name: keyof typeof paths): NexoIcon {
  return function Symbol({ size = 24, className = '', ...props }: Props) {
    const k = name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        stroke="currentColor"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.85}
        width={size}
        height={size}
        className={'nxi nxi-' + k + ' ' + className}
        {...props}
      >
        <path d={paths[name]} strokeDasharray={name === 'CircleDashed' ? '3 4.3' : undefined} />
      </svg>
    )
  }
}
export const Plus = icon('Plus')
export const Check = icon('Check')
export const CheckCheck = icon('CheckCheck')
export const ArrowRight = icon('ArrowRight')
export const ArrowLeft = icon('ArrowLeft')
export const ArrowUpRight = icon('ArrowUpRight')
export const ArrowRightLeft = icon('ArrowRightLeft')
export const ChevronLeft = icon('ChevronLeft')
export const ChevronRight = icon('ChevronRight')
export const ChevronUp = icon('ChevronUp')
export const ChevronDown = icon('ChevronDown')
export const ChevronsUp = icon('ChevronsUp')
export const Equal = icon('Equal')
export const Ellipsis = icon('Ellipsis')
export const CircleAlert = icon('CircleAlert')
export const CircleCheck = icon('CircleCheck')
export const CheckCircle2 = icon('CheckCircle2')
export const CirclePlus = icon('CirclePlus')
export const CircleDot = icon('CircleDot')
export const CircleDashed = icon('CircleDashed')
export const Activity = icon('Activity')
export const Search = icon('Search')
export const SquareKanban = icon('SquareKanban')
export const Columns3 = icon('Columns3')
export const PanelRight = icon('PanelRight')
export const AppWindow = icon('AppWindow')
export const Maximize = icon('Maximize')
export const PanelLeft = icon('PanelLeft')
export const Monitor = icon('Monitor')
export const CalendarClock = icon('CalendarClock')
export const CalendarDays = icon('CalendarDays')
export const CalendarPlus = icon('CalendarPlus')
export const ChartNoAxesColumn = icon('ChartNoAxesColumn')
export const ChartColumn = icon('ChartColumn')
export const ChartArea = icon('ChartArea')
export const Clock3 = icon('Clock3')
export const Timer = icon('Timer')
export const List = icon('List')
export const ListChecks = icon('ListChecks')
export const ListFilter = icon('ListFilter')
export const Filter = icon('Filter')
export const FilterX = icon('FilterX')
export const ArrowDownWideNarrow = icon('ArrowDownWideNarrow')
export const Folder = icon('Folder')
export const FolderKanban = icon('FolderKanban')
export const UserRound = icon('UserRound')
export const UsersRound = icon('UsersRound')
export const Trash2 = icon('Trash2')
export const LockKeyhole = icon('LockKeyhole')
export const Pencil = icon('Pencil')
export const Play = icon('Play')
export const Pause = icon('Pause')
export const Keyboard = icon('Keyboard')
export const Command = icon('Command')
export const Box = icon('Box')
export const Orbit = icon('Orbit')
export const MessageSquare = icon('MessageSquare')
export const MessagesSquare = icon('MessagesSquare')
export const Send = icon('Send')
export const Link2 = icon('Link2')
export const Copy = icon('Copy')
export const ClipboardList = icon('ClipboardList')
export const Camera = icon('Camera')
export const Moon = icon('Moon')
export const Sun = icon('Sun')
export const EyeOff = icon('EyeOff')
export const RefreshCw = icon('RefreshCw')
export const History = icon('History')
export const Settings = icon('Settings')
export const Settings2 = icon('Settings2')
export const FileSearch = icon('FileSearch')
export const GitBranch = icon('GitBranch')
export const GitCommitHorizontal = icon('GitCommitHorizontal')
export const GitPullRequest = icon('GitPullRequest')
export const Workflow = icon('Workflow')
export const Siren = icon('Siren')
export const Cable = icon('Cable')
export const PlugZap = icon('PlugZap')
export const Radio = icon('Radio')
export const Cloud = icon('Cloud')
export const Database = icon('Database')
export const Server = icon('Server')
export const Globe = icon('Globe')
export const WifiOff = icon('WifiOff')
export const Tag = icon('Tag')
export const Bell = icon('Bell')
export const Inbox = icon('Inbox')

export const GitMerge = icon('GitMerge')
export const CircleSlash = icon('CircleSlash')
export const CircleX = icon('CircleX')
export const TriangleAlert = icon('TriangleAlert')
export const Tags = icon('Tags')
export const ExternalLink = icon('ExternalLink')
export const Milestone = icon('Milestone')
export const X = icon('X')

export const Bookmark = icon('Bookmark')

export const Archive = icon('Archive')
export const HardDrive = icon('HardDrive')
export const Undo = icon('Undo')
export const Shield = icon('Shield')
