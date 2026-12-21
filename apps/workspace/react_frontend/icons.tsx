import type { ReactNode } from 'react';

/** gc's chrome icons: one 24-unit grid and one stroke, drawn in the text color. */
const icon = (shape: ReactNode) => function Icon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {shape}
    </svg>
  );
};

export const AppsIcon = icon(<><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>);
export const ShortcutIcon = icon(<path d="M7 17 17 7M8.5 7H17v8.5" />);
export const ConnectionsIcon = icon(<><circle cx="5.5" cy="12" r="2.5" /><circle cx="18.5" cy="6" r="2.5" /><circle cx="18.5" cy="18" r="2.5" /><path d="m7.8 10.9 8.4-3.8M7.8 13.1l8.4 3.8" /></>);
export const AppearanceIcon = icon(<><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>);
export const AccountIcon = icon(<><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.6-3.4 3.4-5 7-5s6.4 1.6 7 5" /></>);
export const SettingsIcon = icon(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
export const MirrorIcon = icon(<><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M12 4.5v15M15 9h3M15 12h3M15 15h2" /></>);
export const CloseIcon = icon(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />);
export const UpIcon = icon(<path d="m7 14 5-5 5 5" />);
export const DownIcon = icon(<path d="m7 10 5 5 5-5" />);
export const PrevIcon = icon(<path d="m14 7-5 5 5 5" />);
export const NextIcon = icon(<path d="m10 7 5 5-5 5" />);
export const PlusIcon = icon(<path d="M12 5.5v13M5.5 12h13" />);
export const MinusIcon = icon(<path d="M5.5 12h13" />);
export const CheckIcon = icon(<path d="m5.5 12.5 4.5 4.5 8.5-10" />);
export const ExpandIcon = icon(<path d="M14.5 4H20v5.5M9.5 20H4v-5.5M20 4l-6.5 6.5M4 20l6.5-6.5" />);
export const CollapseIcon = icon(<path d="M20 9.5h-5.5V4M4 14.5h5.5V20M14.5 9.5 20 4M9.5 14.5 4 20" />);
export const FitIcon = icon(<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" />);
export const SignOutIcon = icon(<path d="M9.5 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3.5M15.5 16.5 20 12l-4.5-4.5M20 12H9.5" />);
export const SunIcon = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M2.5 12h2M19.5 12h2M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>);
export const MoonIcon = icon(<path d="M20.5 13.2A8.5 8.5 0 1 1 10.8 3.5a6.6 6.6 0 0 0 9.7 9.7z" />);
export const SystemIcon = icon(<><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M8.5 20h7M12 16.5V20" /></>);
export const SparkIcon = icon(<path d="M12 3.5l1.7 4.9a3 3 0 0 0 1.9 1.9l4.9 1.7-4.9 1.7a3 3 0 0 0-1.9 1.9L12 20.5l-1.7-4.9a3 3 0 0 0-1.9-1.9L3.5 12l4.9-1.7a3 3 0 0 0 1.9-1.9z" fill="currentColor" strokeWidth="1" />);
