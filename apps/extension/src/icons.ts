const drawings = {
  back: "", forward: "",
  play:'<path d="M6 4.8Q6 2.9 7.8 4L20 11Q21.6 12 20 13L7.8 20Q6 21.1 6 19.2Z" stroke="none" fill="currentColor"/>',
  pause:'<path fill="currentColor" stroke="none" d="M5 4h5v16H5zM14 4h5v16h-5z"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  wave:'<path stroke-width="2.4" d="M3 10v5m4.5-9v12M12 3v18m4.5-13v8M21 10v4"/>',
  check:'<path stroke-width="2.3" d="m4 12 5 5 11-11"/>',
  copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/>',
  offline:'<path d="M3 3l18 18M3 8a14 14 0 0 1 3-2m4-1a14 14 0 0 1 11 3M6 12a9 9 0 0 1 4-2m5 0a9 9 0 0 1 3 2M9 16a5 5 0 0 1 6 0M12 20h.01"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>'
};
for(const dir of ["back","forward"] as const) {
  drawings[dir] = `<path transform="${dir==="forward"?"translate(24 0) scale(-1 1)":""}" d="M8 2 4 6h5M4 6a10 10 0 1 1-1.4 10"/><path stroke-width="1.55" d="m6.3 11 2.1-1.5v7M14.5 9.5c-3.4 0-3.4 7 0 7s3.4-7 0-7Z"/>`;
}
export const icon = (name: keyof typeof drawings) => `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true">${drawings[name]}</svg>`;
