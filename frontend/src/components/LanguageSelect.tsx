import { LANGUAGES } from "../i18n/languages";
import { useI18n } from "../i18n/useI18n";

type LanguageSelectProps = {
  className?: string;
  /** Hide the visible "Language" text (the select keeps its accessible label). */
  compact?: boolean;
};

function GlobeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
    </svg>
  );
}

/** Language picker. The choice is saved in this browser and applies on every page, before and after sign-in. */
export default function LanguageSelect({ className = "", compact = false }: LanguageSelectProps) {
  const { language, setLanguage, t } = useI18n();
  const label = t("Language");

  return (
    <label className={`language-select${compact ? " language-select--compact" : ""} ${className}`.trim()} title={label}>
      <GlobeIcon />
      {!compact && <span className="language-select__label">{label}</span>}
      <select value={language} onChange={(event) => void setLanguage(event.target.value)} aria-label={label}>
        {LANGUAGES.map((option) => (
          <option key={option.code} value={option.code} lang={option.code}>
            {compact || option.nativeName === option.name ? option.nativeName : `${option.nativeName} — ${option.name}`}
          </option>
        ))}
      </select>
    </label>
  );
}
