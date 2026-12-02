import { useState } from "react";
import { Loader2, Moon, Sun } from "lucide-react";
import { SettingsCard, SettingsRow } from "@/components/settings/SettingsKit";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import type { AppLanguage, FontSize, ThemeMode } from "@/services/accessibilityService";
import { MUTED, PLUM, TEXT } from "@/lib/shift-utils";

/** One option in a radiogroup: outlined, with the selected one ringed in CareCliQ Purple. */
function Choice({ selected, disabled, onClick, children }: { selected: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-11 md:min-h-9 items-center justify-center gap-2 whitespace-normal rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-cc-soft disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-plum"
      style={{
        borderColor: selected ? "var(--cc-brand-purple)" : "var(--cc-border)",
        boxShadow: selected ? "0 0 0 1px var(--cc-brand-purple)" : undefined,
        background: selected ? "var(--cc-brand-purple-soft)" : "var(--cc-surface)",
        color: selected ? "var(--cc-brand-purple)" : "var(--cc-text)",
      }}
    >
      {children}
    </button>
  );
}

const FONT_OPTIONS: { id: FontSize; labelKey: string }[] = [
  { id: "small", labelKey: "accessibility.font.small" },
  { id: "default", labelKey: "accessibility.font.default" },
  { id: "large", labelKey: "accessibility.font.large" },
  { id: "xl", labelKey: "accessibility.font.xl" },
];

// "System" was intentionally removed as an option — it's the reason theme
// colours would shift depending on which device/screen you were on
// (each device's own OS preference silently changed the app's palette).
// Colour is fixed per the Color Consistency Directive: pick Light or Dark.
const THEME_OPTIONS: { id: ThemeMode; labelKey: string; icon: typeof Sun }[] = [
  { id: "light", labelKey: "accessibility.theme.light", icon: Sun },
  { id: "dark", labelKey: "accessibility.theme.dark", icon: Moon },
];

const LANGUAGE_OPTIONS: { id: AppLanguage; label: string }[] = [
  { id: "en", label: "English" },
  { id: "vi", label: "Tiếng Việt" },
  { id: "ar", label: "العربية" },
  { id: "zh-Hans", label: "简体中文" },
];

/**
 * Shared accessibility settings UI — font size, theme, high contrast, dyslexia
 * font, language. Rendered both as its own page (worker-accessibility.tsx, for
 * a direct URL) and as a section inside Settings (settings.tsx), so the two
 * never drift apart.
 */
export function AccessibilityPanel({ showHeader = true }: { showHeader?: boolean }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const {
    prefs,
    language,
    loading,
    setFontSize,
    setThemeMode,
    setHighContrast,
    setDyslexiaFont,
    setLanguage,
    translate,
  } = useAccessibility();
  const [saving, setSaving] = useState(false);

  async function run<T>(action: () => Promise<T>) {
    setSaving(true);
    try {
      await action();
    } catch (e) {
      toast({
        title: translate("common.error"),
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  if (loading || !prefs) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-live="polite">
        <Loader2 className="h-8 w-8 animate-spin" style={{ color: PLUM }} aria-hidden />
        <span className="sr-only">{translate("common.loading")}</span>
      </div>
    );
  }

  return (
    <div className={`w-full min-w-0 space-y-4 text-safe ${showHeader ? "pb-24" : "pb-2"}`}>
      {showHeader && (
        <header>
          <p className="text-xs font-black uppercase tracking-wider" style={{ color: PLUM }}>
            {translate("accessibility.inclusive")}
          </p>
          <h1 className="mt-1 text-2xl font-black" style={{ color: TEXT }}>
            {translate("accessibility.title")}
          </h1>
          <p className="mt-2 text-sm font-medium" style={{ color: MUTED }}>
            {translate("accessibility.subtitle")}
          </p>
        </header>
      )}

      {/* One option set per card; choices are the same segmented buttons everywhere. */}
      <SettingsCard title={translate("accessibility.fontSize")}>
        <div role="radiogroup" aria-label={translate("accessibility.fontSize")} className="grid max-w-2xl grid-cols-2 gap-2 sm:grid-cols-4">
          {FONT_OPTIONS.map((opt) => (
            <Choice
              key={opt.id}
              selected={prefs.font_size === opt.id}
              disabled={saving}
              onClick={() => run(() => setFontSize(opt.id))}
            >
              {translate(opt.labelKey)}
            </Choice>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard title={translate("accessibility.theme")}>
        <div role="radiogroup" aria-label={translate("accessibility.theme")} className="grid max-w-2xl grid-cols-2 gap-2 sm:grid-cols-4">
          {THEME_OPTIONS.map((opt) => (
            <Choice
              key={opt.id}
              selected={prefs.theme_mode === opt.id}
              disabled={saving}
              onClick={() => setThemeMode(opt.id)}
            >
              <opt.icon size={16} aria-hidden />
              {translate(opt.labelKey)}
            </Choice>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard title={translate("accessibility.displayOptions")} flush>
        <SettingsRow
          title={translate("accessibility.highContrast")}
          description={translate("accessibility.highContrast.hint")}
          control={
            <Switch
              checked={prefs.high_contrast}
              disabled={saving}
              onCheckedChange={(v) => run(() => setHighContrast(Boolean(v)))}
              aria-label={translate("accessibility.highContrast")}
            />
          }
        />
        <SettingsRow
          title={translate("accessibility.dyslexia")}
          description={translate("accessibility.dyslexia.hint")}
          control={
            <Switch
              checked={prefs.dyslexia_font}
              disabled={saving}
              onCheckedChange={(v) => run(() => setDyslexiaFont(Boolean(v)))}
              aria-label={translate("accessibility.dyslexia")}
            />
          }
        />
      </SettingsCard>

      <SettingsCard
        title={translate("accessibility.language")}
        description={translate(
          user?.role === "support_worker"
            ? "accessibility.language.hint"
            : "accessibility.language.hintGeneric",
        )}
      >
        <div className="grid max-w-2xl grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={translate("accessibility.language")}>
          {LANGUAGE_OPTIONS.map((opt) => (
            <Choice
              key={opt.id}
              selected={language === opt.id}
              disabled={saving}
              onClick={() => run(() => setLanguage(opt.id))}
            >
              {opt.label}
            </Choice>
          ))}
        </div>
      </SettingsCard>
    </div>
  );
}
