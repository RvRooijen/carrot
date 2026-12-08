const text = (label: string, color: string, size = 7) =>
  `<svg viewBox="0 0 16 16"><text x="8" y="11.5" text-anchor="middle" font-size="${size}" font-weight="700" font-family="Segoe UI, sans-serif" fill="${color}">${label}</text></svg>`

export const icons = {
  chevronRight: `<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`,
  chevronDown: `<svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`,
  play: `<svg viewBox="0 0 16 16"><path d="M4.5 2.5v11l9-5.5z" fill="currentColor"/></svg>`,
  stop: `<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor"/></svg>`,
  menu: `<svg viewBox="0 0 16 16"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  pencil: `<svg viewBox="0 0 16 16"><path d="M11 2.5l2.5 2.5L6 12.5H3.5V10z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  settings: `<svg viewBox="0 0 16 16"><path d="M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" stroke="currentColor" stroke-width="1.3"/></svg>`,
  reset: `<svg viewBox="0 0 16 16"><path d="M3.5 8a4.5 4.5 0 104.5-4.5H5.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7 1.5L5 3.5l2 2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  close: `<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.3"/></svg>`,
  solution: `<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2" fill="#8c6fc9"/><path d="M5 8h6M8 5v6" stroke="#fff" stroke-width="1.5"/></svg>`,
  project: `<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="#6aab73" stroke-width="1.3"/><text x="8" y="11" text-anchor="middle" font-size="6.5" font-weight="700" font-family="Segoe UI, sans-serif" fill="#6aab73">C#</text></svg>`,
  folder: `<svg viewBox="0 0 16 16"><path d="M1.5 4a1 1 0 011-1h3.5l1.5 1.5h6a1 1 0 011 1V12a1 1 0 01-1 1h-11a1 1 0 01-1-1z" fill="#8f9ba8"/></svg>`,
  folderOpen: `<svg viewBox="0 0 16 16"><path d="M1.5 4a1 1 0 011-1h3.5l1.5 1.5h6a1 1 0 011 1V7H4L1.5 12z" fill="#8f9ba8"/><path d="M4 7h11l-2.5 6h-11z" fill="#aab4bf"/></svg>`,
  csharp: `<svg viewBox="0 0 16 16"><rect x="1" y="2" width="14" height="12" rx="2" fill="#7b5fc2"/><text x="8" y="11" text-anchor="middle" font-size="7" font-weight="700" font-family="Segoe UI, sans-serif" fill="#fff">C#</text></svg>`,
  preview: `<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="#5c9fd6" stroke-width="1.3"/><path d="M1.5 6h13" stroke="#5c9fd6" stroke-width="1.3"/></svg>`,
  package: `<svg viewBox="0 0 16 16"><path d="M8 1.5l5.5 3v7L8 14.5l-5.5-3v-7z" fill="none" stroke="#5c9fd6" stroke-width="1.3" stroke-linejoin="round"/><path d="M2.5 4.5L8 7.5l5.5-3M8 7.5v7" fill="none" stroke="#5c9fd6" stroke-width="1.3"/></svg>`,
  git: `<svg viewBox="0 0 16 16"><circle cx="4.5" cy="3.5" r="1.7" fill="none" stroke="#e0884a" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.7" fill="none" stroke="#e0884a" stroke-width="1.3"/><circle cx="11.5" cy="6" r="1.7" fill="none" stroke="#e0884a" stroke-width="1.3"/><path d="M4.5 5.2v5.6M11.5 7.7c0 2.3-4 1.3-6.6 3.3" fill="none" stroke="#e0884a" stroke-width="1.3"/></svg>`,
  // For buttons: in the color of their text.
  changes: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M6 7.5h4M8 5.5v4M6 12h4"/></svg>`,
  history: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/></svg>`,
  stash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9l2-6h8l2 6v4H2z"/><path d="M2 9h3.5l1 2h3l1-2H14"/></svg>`,
  diffInline: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1"/><path d="M2 8h12"/></svg>`,
  diffSplit: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1"/><path d="M8 2.5v11"/></svg>`,
  list: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h7.5M6 8h7.5M6 12h7.5"/><path d="M2.8 4h.4M2.8 8h.4M2.8 12h.4" stroke-width="1.8"/></svg>`,
  tree: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5v10h3M3 7.5h3"/><path d="M8.5 3h5M8.5 7.5h5M8.5 12.5h5"/></svg>`,
  branch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="6" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.7c0 2.3-4 1.3-6.6 3.3"/></svg>`,
  fetch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.5"/><path d="M13 2.5V5h-2.5"/></svg>`,
  pull: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10"/></svg>`,
  push: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13.5v-8M4.5 8.5L8 5l3.5 3.5M3 2.5h10"/></svg>`,
  open: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5h4.5V7M13.5 2.5l-6 6M11.5 9.5v4h-9v-9h4"/></svg>`,
  revert: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3l-3 3 3 3"/><path d="M2.5 6H9a4 4 0 0 1 0 8H6"/></svg>`,
  check: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.5 3.5L13 4.5"/></svg>`,
  trash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/></svg>`,
  json: text('{}', '#d6b656', 9),
  markdown: text('M↓', '#5c9fd6'),
  xml: text('&lt;&gt;', '#e0884a', 8),
  file: `<svg viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#9aa4ad" stroke-width="1.2"/></svg>`
}

export function fileIcon(name: string) {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  switch (extension) {
    case 'cs':
      return icons.csharp
    case 'json':
      return icons.json
    case 'md':
      return icons.markdown
    case 'xml':
    case 'csproj':
    case 'props':
    case 'targets':
    case 'slnx':
    case 'config':
    case 'resx':
      return icons.xml
    default:
      return icons.file
  }
}
