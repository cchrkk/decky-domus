import {
  ButtonItem,
  DialogButton,
  PanelSection,
  PanelSectionRow,
} from "@decky/ui";
import {
  callable,
  definePlugin,
  toaster,
  useQuickAccessVisible,
} from "@decky/api";
import { useCallback, useEffect, useState } from "react";
import { DomusIcon } from "./DomusIcon";
import { DOMAIN_ICON, MDI_ICONS } from "./icons.js";
import { LOCALES as RAW_LOCALES } from "./locales.js";

type Lang = "en" | "it" | "de" | "fr" | "es" | "pt-BR";

const LOCALES = RAW_LOCALES as Record<string, Record<string, string>>;
const MONO = "ui-monospace, SFMono-Regular, Consolas, monospace";

type Pairing = {
  url: string;
  qr_svg: string;
  configured: boolean;
  selected: number;
  port: number;
  version: string;
  lang: Lang;
};

type EntityItem = {
  id: string;
  type: "entity";
  entity_id: string;
  name: string;
  domain: string;
  state: string;
  unit?: string | null;
  available: boolean;
  icon?: string;
};

type TemplateItem = {
  id: string;
  type: "template";
  title: string;
  text: string;
  error?: string | null;
  icon?: string;
};

type PanelItem = EntityItem | TemplateItem;

type Snapshot = {
  pairing: Pairing;
  items: PanelItem[];
  settings?: {
    tile_size?: string;
    view?: string;
  };
};

const getSnapshot = callable<[], Snapshot>("get_snapshot");
const pressEntity = callable<[entity_id: string], PanelItem[]>("press_entity");

const DOMAIN_ICONS: Record<string, string> = DOMAIN_ICON;

const ICONS: Record<string, string> = MDI_ICONS;

function MdiIcon({
  name,
  size = 16,
  opacity = 0.8,
}: {
  name?: string;
  size?: number | string;
  opacity?: number;
}) {
  const path = ICONS[name ?? ""] ?? ICONS["mdi:information-outline"];
  if (!path) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      style={{ flex: "0 0 auto", opacity }}
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function itemIcon(item: PanelItem): string {
  if (item.icon) return item.icon;
  if (item.type === "entity") return DOMAIN_ICONS[item.domain] ?? "mdi:information-outline";
  return "mdi:information-outline";
}

function tr(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  let text = LOCALES[lang]?.[key] ?? LOCALES.en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

function qrSrc(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function stateLabel(tile: EntityItem, lang: Lang): string {
  if (!tile.available) return tr(lang, "state.unavailable");
  switch (tile.domain) {
    case "light":
    case "switch":
    case "fan":
    case "input_boolean":
      return tile.state === "on" ? tr(lang, "state.on") : tr(lang, "state.off");
    case "cover":
      if (tile.state === "open") return tr(lang, "state.open");
      if (tile.state === "closed") return tr(lang, "state.closed");
      return tile.state;
    case "scene":
      return tr(lang, "state.activate");
    case "script":
      return tr(lang, "state.run");
    case "automation":
      return tile.state === "on" ? tr(lang, "state.enabled") : tr(lang, "state.disabled");
    case "button":
    case "input_button":
      return tr(lang, "state.press");
    default:
      return tile.state;
  }
}

function PairView({ pairing, onBack }: { pairing: Pairing; onBack: () => void }) {
  return (
    <PanelSection title="Domus">
      <PanelSectionRow>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            padding: "4px 0",
          }}
        >
          <img
            src={qrSrc(pairing.qr_svg)}
            alt="Domus pairing QR"
            style={{
              width: "100%",
              maxWidth: 260,
              background: "#fff",
              borderRadius: 2,
              padding: 8,
              border: "1px solid rgba(255,255,255,.2)",
            }}
          />
          <div
            style={{
              fontFamily: MONO,
              fontSize: 10,
              opacity: 0.7,
              wordBreak: "break-all",
              textAlign: "center",
            }}
          >
            {pairing.url}
          </div>
          <div
            style={{
              fontSize: 12,
              opacity: 0.7,
              textAlign: "center",
              lineHeight: 1.4,
            }}
          >
            {tr(pairing.lang, "pair.instructions")}
          </div>
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={onBack} disabled={!pairing.configured}>
          {tr(pairing.lang, "pair.back")}
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
}

function TilesView({
  snapshot,
  busy,
  onPress,
  onShowPair,
}: {
  snapshot: Snapshot;
  busy: string | null;
  onPress: (tile: EntityItem) => void;
  onShowPair: () => void;
}) {
  const { items, pairing } = snapshot;

  return (
    <>
      <PanelSection title="Domus">
        {items.length === 0 && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, opacity: 0.75, lineHeight: 1.4, padding: "2px 0 8px" }}>
              {tr(pairing.lang, "tiles.empty")}
            </div>
          </PanelSectionRow>
        )}
        {items.map((item) => {
          if (item.type === "template") {
            return (
              <PanelSectionRow key={item.id}>
                <div
                  style={{
                    padding: "7px 0 9px",
                    borderBottom: "1px solid rgba(255,255,255,.08)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 10,
                      letterSpacing: "0.07em",
                      textTransform: "uppercase",
                      opacity: 0.6,
                      marginBottom: 3,
                    }}
                  >
                    <MdiIcon name={itemIcon(item)} size={13} opacity={1} />
                    {item.title || tr(pairing.lang, "editor.template")}
                  </div>
                  <div
                    style={{
                      fontSize: 13,
                      lineHeight: 1.4,
                      whiteSpace: "pre-wrap",
                      overflowWrap: "anywhere",
                      color: item.error ? "#ff9aa6" : undefined,
                    }}
                  >
                    {item.error
                      ? `${tr(pairing.lang, "template.previewError")}: ${item.error}`
                      : item.text}
                  </div>
                </div>
              </PanelSectionRow>
            );
          }
          return (
            <PanelSectionRow key={item.id}>
              <ButtonItem
                layout="below"
                onClick={() => onPress(item)}
                disabled={busy !== null || !item.available}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 9,
                    width: "100%",
                    opacity: item.available ? 1 : 0.5,
                  }}
                >
                  <MdiIcon name={itemIcon(item)} size={16} />
                  <span
                    style={{
                      flex: 1,
                      textAlign: "left",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {item.name}
                  </span>
                  <span
                    style={{
                      fontFamily: MONO,
                      fontSize: 9,
                      letterSpacing: "0.06em",
                      textTransform: "uppercase",
                      opacity: 0.7,
                    }}
                  >
                    {busy === item.entity_id ? "..." : stateLabel(item, pairing.lang)}
                  </span>
                </div>
              </ButtonItem>
            </PanelSectionRow>
          );
        })}
      </PanelSection>

      <PanelSection>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={onShowPair}>
            {tr(pairing.lang, "tiles.showPair")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}

function GlanceView({
  snapshot,
  busy,
  onPress,
  onShowPair,
}: {
  snapshot: Snapshot;
  busy: string | null;
  onPress: (tile: EntityItem) => void;
  onShowPair: () => void;
}) {
  const { items, pairing } = snapshot;
  const size = snapshot.settings?.tile_size ?? "normal";
  const columns = size === "large" ? 1 : 2;
  const scale = size === "large" ? 1.15 : size === "small" ? 0.9 : 1;
  const minHeight = size === "large" ? "5.2em" : size === "small" ? "4em" : "4.5em";

  return (
    <>
      <PanelSection title="Domus">
        {items.length === 0 && (
          <PanelSectionRow>
            <div style={{ fontSize: 12, opacity: 0.75, lineHeight: 1.4, padding: "2px 0 8px" }}>
              {tr(pairing.lang, "tiles.empty")}
            </div>
          </PanelSectionRow>
        )}
        {items.length > 0 && (
          <PanelSectionRow>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gap: 6,
                width: "100%",
              }}
            >
              {items.map((item) => {
                if (item.type === "template") {
                  return (
                    <div
                      key={item.id}
                      style={{
                        gridColumn: "1 / -1",
                        minWidth: 0,
                        padding: "7px 8px",
                        borderBottom: "1px solid rgba(255,255,255,.08)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          fontSize: 10,
                          letterSpacing: "0.07em",
                          textTransform: "uppercase",
                          opacity: 0.6,
                          marginBottom: 3,
                        }}
                      >
                        <MdiIcon name={itemIcon(item)} size={13} opacity={1} />
                        {item.title || tr(pairing.lang, "editor.template")}
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          lineHeight: 1.4,
                          whiteSpace: "pre-wrap",
                          overflowWrap: "anywhere",
                          color: item.error ? "#ff9aa6" : undefined,
                        }}
                      >
                        {item.error
                          ? `${tr(pairing.lang, "template.previewError")}: ${item.error}`
                          : item.text}
                      </div>
                    </div>
                  );
                }
                return (
                  <DialogButton
                    key={item.id}
                    onClick={() => onPress(item)}
                    disabled={busy !== null || !item.available}
                    style={{
                      fontSize: scale === 1 ? undefined : `${scale}em`,
                      minHeight,
                      minWidth: 0,
                      width: "100%",
                      maxWidth: "100%",
                      boxSizing: "border-box",
                      padding: "0.45em",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: "0.22em",
                      textAlign: "left",
                      opacity: item.available ? 1 : 0.5,
                    }}
                  >
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        opacity: 0.7,
                      }}
                    >
                      <MdiIcon name={itemIcon(item)} size="1.15em" opacity={1} />
                    </span>
                    <span
                      style={{
                        fontSize: "1em",
                        fontWeight: 600,
                        lineHeight: 1.35,
                        overflowWrap: "anywhere",
                        maxWidth: "100%",
                        display: "-webkit-box",
                        WebkitBoxOrient: "vertical",
                        WebkitLineClamp: 2,
                        overflow: "hidden",
                      }}
                    >
                      {item.name}
                    </span>
                    <span
                      style={{
                        fontSize: "0.72em",
                        opacity: 0.7,
                        marginTop: "auto",
                      }}
                    >
                      {busy === item.entity_id ? "..." : stateLabel(item, pairing.lang)}
                    </span>
                  </DialogButton>
                );
              })}
            </div>
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={onShowPair}>
            {tr(pairing.lang, "tiles.showPair")}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}

function Content() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showPair, setShowPair] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visible = useQuickAccessVisible();

  const load = useCallback(async () => {
    try {
      const data = await getSnapshot();
      setSnapshot(data);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => {
      void load();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [visible, load]);

  const onPress = async (tile: EntityItem) => {
    if (busy !== null) return;
    setBusy(tile.entity_id);
    try {
      const items = await pressEntity(tile.entity_id);
      setSnapshot((previous) => (previous ? { ...previous, items } : previous));
    } catch (err) {
      toaster.toast({ title: "Domus", body: String(err) });
    } finally {
      setBusy(null);
    }
  };

  if (!snapshot) {
    return (
      <PanelSection>
        <PanelSectionRow>
          <div style={{ fontSize: 12, opacity: 0.7 }}>
            {error ? tr("en", "error", { message: error }) : tr("en", "loading")}
          </div>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  if (showPair || !snapshot.pairing.configured) {
    return <PairView pairing={snapshot.pairing} onBack={() => setShowPair(false)} />;
  }

  if (snapshot.settings?.view === "glance") {
    return (
      <GlanceView
        snapshot={snapshot}
        busy={busy}
        onPress={onPress}
        onShowPair={() => setShowPair(true)}
      />
    );
  }

  return (
    <TilesView
      snapshot={snapshot}
      busy={busy}
      onPress={onPress}
      onShowPair={() => setShowPair(true)}
    />
  );
}

export default definePlugin(() => {
  return {
    name: "Domus",
    titleView: <span style={{ fontWeight: 600, letterSpacing: "0.03em" }}>Domus</span>,
    content: <Content />,
    icon: <DomusIcon size={24} />,
    onDismount() {
      // nothing to clean up on the frontend side
    },
  };
});
