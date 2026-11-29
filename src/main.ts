import { SeasonalHubCard } from "./card";
import { SeasonalHubCardEditor } from "./editor";

if (!customElements.get("seasonal-hub-card")) customElements.define("seasonal-hub-card", SeasonalHubCard);
if (!customElements.get("seasonal-hub-card-editor")) customElements.define("seasonal-hub-card-editor", SeasonalHubCardEditor);

interface CustomCardEntry {
  type: string;
  name: string;
  description: string;
  preview: boolean;
}
const w = window as unknown as { customCards?: CustomCardEntry[] };
w.customCards = w.customCards ?? [];
if (!w.customCards.some((c) => c.type === "seasonal-hub-card")) {
  w.customCards.push({
    type: "seasonal-hub-card",
    name: "Seasonal Hub Card",
    description: "One-tap seasonal lights, music and overlay easter eggs for Home Assistant.",
    preview: false,
  });
}
