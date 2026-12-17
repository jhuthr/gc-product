// Tracks' icons: line drawings on a 16-unit grid, in the current colour.

import { type ReactNode } from 'react';

import { type Tab, type TabKind } from '../model';

const svg = (path: ReactNode, size: number, weight: number, className?: string) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" className={className}>
    {path}
  </svg>
);
/** The set's icons: 1.4 strokes, 16 across unless said otherwise, never shrunk by a flex row. */
const icon = (path: ReactNode, size = 16) => svg(path, size, 1.4, 'shrink-0');
/** The heavier glyphs of tabs, panes and the board's controls. */
const glyph = (path: ReactNode, size = 16) => svg(path, size, 1.5);

export const TracksIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M2.5 4h7M2.5 8h11M2.5 12h5M12 3l1.5 1.5L12 6M10 11l1.5 1.5L10 14" />, size);
export const ProjectIcon = () => icon(<path d="M2 4.5h4.5L8 6h6v7H2v-8.5ZM2 8h12" />);
export const BackIcon = () => icon(<path d="M10 3 5 8l5 5" />);
export const ChevronIcon = ({ open = false }: { open?: boolean }) => icon(<path d={open ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'} />, 14);
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />);
export const XIcon = () => icon(<path d="m4 4 8 8M12 4l-8 8" />);
export const CheckIcon = () => icon(<path d="m3 8.5 3 3 7-7" />);
export const TrashIcon = () => icon(<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.75 6.5v4.5M9.25 6.5v4.5" />);
export const ShareIcon = () => icon(<path d="M8 10V2.5M5 5.5l3-3 3 3M3.5 8v5.5h9V8" />);
export const ExternalIcon = () => icon(<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" />);
export const PencilIcon = () => icon(<path d="m10.5 2.5 3 3-8 8H2.5v-3l8-8ZM9 4l3 3" />);
export const InboxIcon = () => icon(<path d="M2 9.5 4 3h8l2 6.5v3.5H2V9.5Zm0 0h3.5l1 1.5h3l1-1.5H14" />);
export const BoardIcon = () => icon(<path d="M2.5 2.5h3v11h-3zM7 2.5h3v7H7zM11.5 2.5h2v9h-2z" />);
export const OutlineIcon = () => icon(<path d="M2.5 4h2M6.5 4h7M4.5 8h2M8.5 8h5M4.5 12h2M8.5 12h5" />);
export const GearIcon = () => icon(<><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2" /></>);
export const LinkIcon = () => icon(<path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2.5-2.5A2.5 2.5 0 0 0 9 3.5L8 4.5M9.5 6.5a2.5 2.5 0 0 0-3.5 0L3.5 9A2.5 2.5 0 0 0 7 12.5l1-1" />);
export const DotsIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0">
    <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
  </svg>
);
export const SearchIcon = () => icon(<><circle cx="7" cy="7" r="4" /><path d="m10 10 3.5 3.5" /></>);
export const ClockIcon = () => icon(<><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></>);
export const UndoIcon = () => icon(<path d="M3 6.5h6.5a3 3 0 0 1 0 6H6M3 6.5 5.5 4M3 6.5 5.5 9" />);
export const SignOutIcon = () => icon(<path d="M6.5 2.5h-4v11h4M10 5l3 3-3 3M13 8H6" />);

/** A work item type's glyph, by the icon name its type carries; anything unknown draws a plain square. */
export function TypeGlyph({ name }: { name: string }) {
  switch (name) {
    case 'epic': return icon(<path d="M9 1.5 3.5 9H8l-1 5.500L12.5 7H8l1-5.500Z" />, 14);
    case 'feature': return icon(<path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.100L8 11.400l-3.6 1.9.7-4.1-3-2.9 4.1-.600L8 2Z" />, 14);
    case 'story': return icon(<path d="M4 2.500h8v11l-4-2.8-4 2.800v-11Z" />, 14);
    case 'task': return icon(<><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="m5.5 8.2 1.8 1.8 3.2-3.6" /></>, 14);
    case 'bug': return icon(<><ellipse cx="8" cy="9" rx="3.2" ry="4" /><path d="M6 4.5 5 3M10 4.5 11 3M4.8 8H2.500M13.5 8h-2.300M5 11.500l-2 1.500M11 11.500l2 1.500M8 6.500v6" /></>, 14);
    case 'flask': return icon(<path d="M6 2h4M6.5 2v4L3 12.500a1 1 0 0 0 .9 1.500h8.200a1 1 0 0 0 .9-1.500L9.5 6V2M5 10h6" />, 14);
    case 'flag': return icon(<path d="M3.5 14V2.500h8l-1.5 3 1.5 3h-8" />, 14);
    case 'wrench': return icon(<path d="M13 4.500a3 3 0 0 1-4 2.800L4.5 12a1.2 1.2 0 0 1-1.7-1.700L7.5 5.800a3 3 0 0 1 3.8-3.600L9.5 4l.5 1.5 1.5.5 1.5-1.500Z" />, 14);
    case 'chat': return icon(<path d="M2.5 3.500h11v7.500H7l-3 2.500V11H2.500V3.500Z" />, 14);
    case 'doc': return icon(<path d="M4 1.500h5.500l3 3v10H4v-13Zm5.5 0v3h3" />, 14);
    default: return icon(<rect x="3" y="3" width="10" height="10" rx="2.5" />, 14);
  }
}
/** The glyphs a custom type can choose from, by name. */
export const TYPE_ICONS = ['epic', 'feature', 'story', 'task', 'bug', 'flask', 'flag', 'wrench', 'chat', 'doc', 'square'];

// --- small icons, 14 across -----------------------------------------------

export const TreeIcon = () => icon(<path d="M3 2.5v9h4M3 6h4M9 4.5h4.5v3H9zM9 10h4.5v3H9z" />, 14);
export const BlockedIcon = () => icon(<><circle cx="8" cy="8" r="5.5" /><path d="M5.5 8h5" /></>, 14);
export const DocIcon = () => icon(<path d="M4 1.500h5.500l3 3v10H4v-13Zm5.500 0v3h3M6 8h4.500M6 10.500h4.500" />, 14);
export const ArrowIcon = () => icon(<path d="M3 8h9.500M9.500 4.500 13 8l-3.500 3.500" />, 14);
export const PanelIcon = () => icon(<path d="M2.5 3h11v10h-11zM9.500 3v10" />, 14);
export const SmallChevron = () => icon(<path d="m4 6 4 4 4-4" />, 12);

// --- glyphs ----------------------------------------------------------------

export const PresentIcon = () => glyph(<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />);
export const LeaveIcon = () => glyph(<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" />);

export const ListIcon = () => glyph(<path d="M2.5 2.5h4v11h-4zM9 4h4.5M9 7h4.5M9 10h3" />);
/** A board only its maker sees. */
export const PersonIcon = () => glyph(<><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.4 2.6-3.5 5-3.5s4.4 1.1 5 3.5" /></>, 12);
const ChatIcon = () => glyph(<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2v-7Z" />);
const BoxIcon = () => glyph(<path d="m8 1.75 5.5 3v6.5L8 14.25l-5.5-3v-6.5L8 1.75Zm0 6.5 5.5-3.5M8 8.25 2.5 4.75M8 8.25v6" />);
/** Steps left to right: the stages tab. */
const StagesIcon = () => glyph(<path d="M1.75 8h2.5m3.5 0h2.5m3.5 0h.5M4.25 8a1.75 1.75 0 1 0 3.5 0 1.75 1.75 0 1 0-3.5 0Zm6 0a1.75 1.75 0 1 0 3.5 0 1.75 1.75 0 1 0-3.5 0Z" />);
/** A stack of produced things: the artifacts tab. */
const ArtifactsIcon = () => glyph(<path d="M4.5 2.5h7v9h-7zM2.5 4.5v9h7" />);
const DiagramIcon = () => glyph(<path d="M2 2.5h4v3H2zM10 10.5h4v3h-4zM4 5.5v3.5h8v1.5" />);

/** The picture of an entity type, for a linked tab and the picker's rows. */
export function TypeIcon({ type }: { type: string | null | undefined }) {
  switch (type) {
    case 'stacks.Document': return <DocIcon />;
    case 'stacks.Stack': case 'stacks.Folder': return <ProjectIcon />;
    case 'diagrams.Diagram': return <DiagramIcon />;
    case 'tracks.WorkItem': return <TracksIcon />;
    case 'tracks.Project': return <BoardIcon />;
    case 'sandbox.Sandbox': return <BoxIcon />;
    case 'agents.Conversation': return <ChatIcon />;
    default: return <LinkIcon />;
  }
}

/** The picture of a tab, by what it shows. */
export function TabIcon({ tab }: { tab: Pick<Tab, 'kind' | 'accepts'> }) {
  const icons: Record<TabKind, ReactNode> = {
    stages: <StagesIcon />, overview: <OutlineIcon />, agent: <ChatIcon />, artifacts: <ArtifactsIcon />, sandbox: <BoxIcon />, linked: <TypeIcon type={tab.accepts} />,
  };
  return <>{icons[tab.kind]}</>;
}

/** A review stage, in the settings' pipeline. */
export const GateIcon = () => svg(<><circle cx="8" cy="8" r="5.75" /><path d="m5.4 8.2 1.8 1.800 3.400-3.700" /></>, 13, 1.6);
