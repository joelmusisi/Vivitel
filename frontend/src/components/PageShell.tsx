import { useI18n } from "../i18n/useI18n";

interface PageShellProps {
  title: string;
  description?: string;
  children?: React.ReactNode;
}

export function PageShell({ title, description, children }: PageShellProps) {
  const { t } = useI18n();
  return (
    <div className="page">
      <section className="token-card">
        <div className="token-header">
          <div>
            <p className="eyebrow">{t("Page")}</p>
            <h2>{t(title)}</h2>
            {description && <p className="token-sub">{t(description)}</p>}
          </div>
        </div>
        {children ?? <div className="token-empty">{t("Content placeholder for {title}.", { title: t(title) })}</div>}
      </section>
    </div>
  );
}

export default PageShell;
