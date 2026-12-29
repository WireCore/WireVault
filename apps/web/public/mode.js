/* global document, localStorage */
// The colour mode chosen in the settings (src/lib/colorMode.ts), set before the
// first paint. None: as the system.
const mode = localStorage.getItem('wirevault.mode');
if (mode) document.documentElement.dataset.mode = mode;
