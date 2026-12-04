import { useId } from "react";
import { Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { QuillCredits } from "@/services/chatboxService";
import { CreditsSection } from "./QuillCredits";
import type { QuillSettings } from "./quillSettings";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SELECTED_BG = "var(--cc-brand-purple-soft)";
const SELECTED_TEXT = "var(--cc-brand-purple)";
const DISPLAY = "var(--app-font-display)";

/** Quill preferences: one clear, scrollable page with related choices grouped together. */
export function QuillSettingsView({
  settings,
  onChange,
  onDeleteAll,
  hasConversations,
  full,
  credits = null,
  isDirector = false,
  creditsAdded = false,
}: {
  settings: QuillSettings;
  onChange: <K extends keyof QuillSettings>(key: K, value: QuillSettings[K]) => void;
  onDeleteAll: () => void;
  hasConversations: boolean;
  full: boolean;
  credits?: QuillCredits | null;
  isDirector?: boolean;
  creditsAdded?: boolean;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={`mx-auto w-full ${full ? "max-w-[760px] px-6 py-8" : "px-4 py-4"}`}>
        {full && (
          <h2 className="mb-1 text-[24px] font-semibold" style={{ color: TEXT, fontFamily: DISPLAY }}>
            Settings
          </h2>
        )}
        <p className="text-[13px] leading-relaxed" style={{ color: MUTED }}>
          Make Quill work the way you prefer. These choices are saved in this browser; your credits stay with your account.
        </p>

        <Section title="Credits" description="Check your balance, monthly allowance and options for adding more.">
          <CreditsSection credits={credits} isDirector={isDirector} justAdded={creditsAdded} />
        </Section>

        <Section title="Answer preferences" description="Choose the style of Quill's replies and how you continue the conversation.">
          <Row label="Answer length" hint="Brief keeps replies short. Detailed adds context behind the figures.">
            <Choice
              label="Answer length"
              value={settings.answerLength}
              options={[["brief", "Brief"], ["detailed", "Detailed"]]}
              onChange={(v) => onChange("answerLength", v)}
            />
          </Row>
          <ToggleRow
            label="Follow-up questions"
            hint="Show suggested questions under each answer."
            checked={settings.followUps}
            onChange={(v) => onChange("followUps", v)}
          />
        </Section>

        <Section title="Display and typing" description="Set how Quill opens and how messages are sent.">
          <Row label="Text size" hint="Choose a comfortable size for questions and answers.">
            <Choice
              label="Text size"
              value={settings.textSize}
              options={[["standard", "Standard"], ["large", "Larger"]]}
              onChange={(v) => onChange("textSize", v)}
            />
          </Row>
          <Row label="Open Quill in" hint="Choose the view used when you open Quill.">
            <Choice
              label="Open Quill in"
              value={settings.openIn}
              options={[["last", "Last used"], ["panel", "Panel"], ["full", "Full screen"]]}
              onChange={(v) => onChange("openIn", v)}
            />
          </Row>
          <ToggleRow
            label="Enter sends"
            hint={settings.enterSends ? "Enter sends; Shift + Enter starts a new line." : "Enter starts a new line; Ctrl or Cmd + Enter sends."}
            checked={settings.enterSends}
            onChange={(v) => onChange("enterSends", v)}
          />
        </Section>

        <Section title="Conversation history" description="Manage conversations saved in your Quill history.">
          <Row label="Delete all conversations" hint="Permanently removes every conversation. You can't undo this.">
            <button
              type="button"
              onClick={onDeleteAll}
              disabled={!hasConversations}
              className="flex h-10 shrink-0 items-center gap-2 rounded-lg border px-4 text-[13px] font-semibold transition-colors hover:bg-[var(--cc-soft)] disabled:cursor-not-allowed disabled:opacity-40"
              style={{ borderColor: BORDER, color: "var(--cc-danger-text)" }}
            >
              <Trash2 size={15} /> Delete all
            </button>
          </Row>
        </Section>

        <p className="mt-6 text-[12px] leading-relaxed" style={{ color: MUTED }}>
          Quill reads your organisation's live data to answer questions. It can't change any records.
        </p>
      </div>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2.5">
        <h3 className="text-[15px] font-semibold" style={{ color: TEXT }}>{title}</h3>
        <p className="mt-0.5 text-[12px] leading-relaxed" style={{ color: MUTED }}>{description}</p>
      </div>
      <div className="divide-y rounded-xl border px-4 sm:px-5" style={{ borderColor: BORDER, background: "var(--cc-surface)" }}>
        {children}
      </div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 py-4" style={{ borderColor: BORDER }}>
      <div className="min-w-[180px] flex-1">
        <p className="text-[14px] font-medium" style={{ color: TEXT }}>{label}</p>
        <p className="mt-1 text-[12.5px] leading-relaxed" style={{ color: MUTED }}>{hint}</p>
      </div>
      <div className="max-w-full">{children}</div>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 py-4" style={{ borderColor: BORDER }}>
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-[14px] font-medium" style={{ color: TEXT }}>{label}</span>
        <span className="mt-1 block text-[12.5px] leading-relaxed" style={{ color: MUTED }}>{hint}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex max-w-full flex-wrap rounded-lg border p-1" style={{ borderColor: BORDER }}>
      {options.map(([v, text]) => {
        const selected = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(v)}
            className="min-h-9 rounded-md px-3 text-[13px] transition-colors hover:bg-[var(--cc-soft)] focus-visible:outline-none focus-visible:ring-2"
            style={{
              background: selected ? SELECTED_BG : undefined,
              color: selected ? SELECTED_TEXT : TEXT,
              fontWeight: selected ? 600 : 500,
              ["--tw-ring-color" as string]: "var(--cc-plum)",
            }}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
