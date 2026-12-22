import { defineManifest, type ManifestV3Export } from '@crxjs/vite-plugin'

// CRXJS doesn't yet type Chrome's structured clone messaging option.
type Read2MeManifest = ManifestV3Export & { message_serialization: 'structured_clone' }

const manifest = {
  manifest_version: 3,
  minimum_chrome_version: '148',
  message_serialization: 'structured_clone',
  name: 'Read2Me',
  version: '0.0.0',
  description: 'Local-first read-aloud for the web',
  permissions: ['activeTab', 'scripting', 'storage', 'offscreen'],
  host_permissions: ['http://127.0.0.1:8000/*', 'https://huggingface.co/*', 'https://*.hf.co/*'],
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  },
  action: {
    default_title: 'Toggle Read2Me',
  },
  background: {
    service_worker: 'src/background.ts',
    type: 'module',
  },
  content_scripts: [
    {
      matches: ['http://*/*', 'https://*/*'],
      js: ['src/content.ts'],
    },
  ],
  commands: {
    'toggle-play-pause': {
      suggested_key: {
        default: 'Ctrl+Shift+P',
        mac: 'MacCtrl+Command+P',
      },
      description: 'Play or pause reading the current page',
    },
    'speak-selection': {
      suggested_key: {
        default: 'Ctrl+Shift+M',
        mac: 'MacCtrl+Command+M',
      },
      description: 'Speak the current text selection',
    },
  },
} satisfies Read2MeManifest

export default defineManifest(manifest)
