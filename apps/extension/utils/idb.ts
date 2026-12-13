/// Values for the extension's own pages and background only: its IndexedDB,
/// which content scripts (running with the page's origin) cannot open. Chrome
/// lets every content script of the extension read `storage.local`.
export { idbItem } from '@wirevault/client/lib/idb';
