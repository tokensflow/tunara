import { createContext } from "react";
import type { MenuEntry } from "./ContextMenu";

export type InspectorMenuItems = () => MenuEntry[];

/**
 * Lets the visible Inspector view put its actions into the Inspector's single
 * "···" menu instead of drawing a second one. A view registers a getter while
 * it is active and passes null to withdraw it.
 */
export const InspectorMenuSlot = createContext<((items: InspectorMenuItems | null) => void) | null>(null);
