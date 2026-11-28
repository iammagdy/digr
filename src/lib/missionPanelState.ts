/** How the customer left the mission plan panel (desktop): expanded or collapsed to a rail, pinned or not. Kept in the browser only, as a convenience; any failure means the default. */
export const PANEL_STATE_KEY = "diger.missionPanel.v1";
export interface PanelState { expanded: boolean; pinned: boolean }
export const defaultPanelState = (): PanelState => ({ expanded: true, pinned: false });

export function parsePanelState(raw: string | null | undefined): PanelState {
  try {
    const parsed = JSON.parse(String(raw ?? ""));
    return { expanded: parsed?.expanded !== false, pinned: parsed?.pinned === true };
  } catch {
    return defaultPanelState();
  }
}
