import { defineManifest } from '@crxjs/vite-plugin'

export default defineManifest({
  manifest_version: 3,
  name: 'Read2Me',
  version: '0.0.0',
  description: 'Local-first read-aloud for the web',
  permissions: ['activeTab'],
  host_permissions: ['http://127.0.0.1:8000/*'],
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
    'speak-selection': {
      suggested_key: {
        default: 'Ctrl+Shift+M',
        mac: 'Ctrl+Command+M',
      },
      description: 'Speak the current text selection',
    },
  },
})
