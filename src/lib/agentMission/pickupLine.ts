/**
 * DT-20261204-mission-progress-2 item 3: the honest line of a request that is stored (`queued`) and waits for the service to take it. The first line of a run is written only after the
 * claim, so without this the card showed nothing for the whole wait (live msn_4f19af904c8636de36e9: 59 s). No time, no number (round 14: a queue line never promises a time); nothing was charged.
 */
export const NOT_PICKED_UP_LINE_AR = "طلبك في الانتظار وسيبدأ تلقائيًا. لم يُخصم منك شيء.";
