import { shallowRef } from 'vue';

/// Where a host's notices (the desktop app's offline banner, update notice
/// and queue) sit: the top of the frame's main area, below the header. Null
/// while no frame is shown; the host then renders them in place.
export const bannerSlot = shallowRef<HTMLElement | null>(null);
