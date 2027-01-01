// The small drawings in the menu and the articles, 24 by 24.

const DRAWINGS = {
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4ZM10 21h4"/>',
  chat: '<path d="M4 5h16v11h-8l-4.5 4V16H4Z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  copy: '<path d="M9 9h11v11H9zM15 9V4H4v11h5"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  github:
    '<path d="M9 19c-4 1.3-4-2-5.5-2.5M14.5 21v-3.3c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6 3 4.9 3.3 4.9 3.3a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 3.5 9.7c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  go: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  group:
    '<path d="M2.8 19.5c.2-3.8 2.5-5.5 6.2-5.5s6 1.7 6.2 5.5"/><circle cx="9" cy="8" r="3.5"/><path d="M15.5 5a3.4 3.4 0 0 1 0 6.6M17.8 14.2c2.2.6 3.3 2.3 3.4 5.2"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.6a2.4 2.4 0 1 1 3.4 2.3c-.7.4-1.1.8-1.1 1.7M12 16.3v.1"/>',
  home: '<path d="M4 11 12 4l8 7v9h-5.5v-5.5h-5V20H4Z"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.1"/>',
  install: '<path d="M12 4v11M7 10.5l5 5 5-5M4 20h16"/>',
  list: '<path d="M5 7h14M5 12h9M5 17h11"/>',
  lock: '<path d="M5.5 11h13v9h-13ZM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  next: '<path d="m10 7 5 5-5 5"/>',
  pc: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  shield: '<path d="M12 3 5 6v5.5c0 4.5 3 7.8 7 9.5 4-1.7 7-5 7-9.5V6Z"/>',
  sword: '<path d="M20 4 9 15M20 4h-4.5L7 12.5M20 4v4.5L11.5 17M5.5 13l5.5 5.5M7.5 16.5 4 20"/>',
  warning: '<path d="M12 4 21 19.5H3ZM12 10v4M12 16.8v.1"/>',
} as const;

export type Icon = keyof typeof DRAWINGS;

export const icon = (name: Icon, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
  `stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `${DRAWINGS[name]}</svg>`;
