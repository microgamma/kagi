import 'reflect-metadata';
import './document.css';
import { Kagi } from './kagi';
import { captureLink, setKagi } from './session';

// The core loads first: @App defines the components as soon as its module
// is evaluated, and they read the core from their first lifecycle hook.
captureLink();
setKagi(await Kagi.load());
await import('./start');

// Offline: the service worker caches the app; only in builds, where it exists.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.error('kagi: service worker', e));
}
