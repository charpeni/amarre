const paths: Record<string, string> = {
  desk: '<path d="M3 20h18M5 17h14V8H5zM8 8V5h8v3"/>',
  library:
    '<rect x="3" y="4" width="4" height="16" rx="1"/><rect x="9" y="4" width="4" height="16" rx="1"/><path d="m15 5 4-1 3 15-4 1z"/>',
  map: '<circle cx="5" cy="8" r="2.4"/><circle cx="18" cy="5" r="2.4"/><circle cx="13" cy="18" r="2.4"/><path d="m7.3 7.4 8.4-1.9m1.4 1.8-3.3 8.4M6.6 9.9l4.8 6.2"/>',
  archive: '<path d="M3 7h18v13H3zM2 3h20v4H2zM9 11h6"/>',
  deskNav:
    '<path d="M3.5 4.5c3.1-.8 6-.2 8.5 1.7 2.5-1.9 5.4-2.5 8.5-1.7v14c-3.1-.8-6.1.1-8.5 1.7-2.5-1.7-5.6-2.5-8.5-1.7zM12 6.2v14"/>',
  cal: '<rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M7 3v4m10-4v4M4 10h16"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8zm-9 9.5 9 4.5 9-4.5M3 17l9 4.5 9-4.5"/>',
  cards: '<rect x="7" y="6" width="13" height="15" rx="2"/><path d="m5 17-2-13 12-2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  open: '<path d="M6 18 18 6M8 6h10v10"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  save: '<path d="M6 3.5h12v17l-6-4-6 4z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
  instagram:
    '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.8" r=".9" fill="currentColor" stroke="none"/>',
  x: '<path stroke="none" fill="currentColor" d="M3 3h5.2l5.4 7.1L20 3h1.8l-7.4 8.4L22 21h-5.2l-6.1-7.9L3.8 21H2l7.9-9.1L3 3zm3 1.5 11.6 15h1.6L7.6 4.5z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5"/>',
  link: '<path d="m10 14 4-4m-4 4-2 2a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m0 10a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-2 2"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  file: '<path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6"/>',
  edit: '<path d="m4 20 4-.8L20 7.1 16.9 4 4.8 16zM14.4 6.5l3.1 3.1"/>',
  bulb: '<path d="M8 17c0-3-3-4-3-8a7 7 0 0 1 14 0c0 4-3 5-3 8zM9 20h6"/>',
  filter: '<path d="M2 6h20M5 12h14M9 18h6"/>',
  return: '<path d="m8 7-5 5 5 5m-5-5h12a5 5 0 0 0 5-5V4"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
};

export function icon(name: string, size = 18) {
  return (
    '<svg class="icon" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (paths[name] || "") +
    "</svg>"
  );
}

export const slackLogo =
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24"><g fill="#36c5f0"><rect x="2" y="8" width="9" height="4.3" rx="2.1"/><circle cx="8.9" cy="4.9" r="2.1"/></g><g fill="#2eb67d"><rect x="12" y="2" width="4.3" height="9" rx="2.1"/><circle cx="19.4" cy="8.9" r="2.1"/></g><g fill="#ecb22e"><rect x="13" y="12.7" width="9" height="4.3" rx="2.1"/><circle cx="15.1" cy="19.7" r="2.1"/></g><g fill="#e01e5a"><rect x="7.2" y="13" width="4.3" height="9" rx="2.1"/><circle cx="4.2" cy="15.1" r="2.1"/></g></svg>';

export const obsLogo =
  '<svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true"><path fill="#7953c7" d="m14 1 6 6-1 6 2 5-8 5-8-3-2-6 5-8z"/><path fill="#ad8bea" d="m14 1 1 7-5 4-2-6z"/><path fill="#8762d6" d="m15 8 5-1-1 6 2 5-6-4z"/><path fill="#543a96" d="m10 12 5 2-2 9-8-3z"/><path fill="#694cb1" d="m15 14 6 4-8 5z"/></svg>';
