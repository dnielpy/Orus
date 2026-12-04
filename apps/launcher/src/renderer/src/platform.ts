/** The web app reuses this renderer: it reads what the launchers synced and cannot touch a PC. */
export function isWeb(): boolean {
  return window.api.platform === 'web'
}

/** Where images come from: the launcher's media:// protocol, or the server's /api/media on the web. */
export function mediaBase(): string {
  return isWeb() ? '/api/media/' : 'media://'
}
