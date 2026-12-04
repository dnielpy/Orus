import { createWebApi } from './api'

// Imported first by main.tsx: the launcher's renderer reads window.api as soon as it loads.
window.api = createWebApi()
