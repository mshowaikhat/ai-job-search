import { useEffect, useState } from "react";
import { ApiError, type Followed } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { Field, Modal } from "../ui/Controls.tsx";

// The name of a followed company, changed: one followed by its link alone is named after the link, which is a guess.
// Only a save the app refused is said here; the row shows the new name.
export function Rename({ company, onClose, onSave }: { company: Followed | null; onClose: () => void; onSave: (company: Followed, name: string) => Promise<unknown> }) {
  const { t } = useLang();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The dialog keeps the last company's name while it closes.
  const [shown, setShown] = useState(company);
  useEffect(() => {
    if (!company) return;
    setShown(company);
    setText(company.name);
    setError(null);
  }, [company]);

  const save = async () => {
    if (!company || busy) return;
    const name = text.trim();
    if (!name) return setError(t("companies.rename.empty"));
    if (name === company.name) return onClose();
    setBusy(true);
    try {
      await onSave(company, name);
      onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      setError(t(code === "taken" ? "companies.rename.taken" : code === "busy" ? "companies.rename.busy" : code === "offline" ? "companies.add.failed.offline" : "companies.rename.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={company !== null} onOpenChange={(open) => !open && onClose()} title={t("companies.rename.title", { name: shown?.name ?? "" })} closeLabel={t("common.close")}>
      <form
        className="co-relink"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={t("companies.rename.label")} htmlFor="co-rename-name" hint={t("companies.rename.hint")} error={error ?? undefined}>
          <input
            id="co-rename-name"
            className="input"
            dir="auto"
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
            value={text}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
        </Field>
        <div className="dialog-foot">
          <Button onClick={onClose}>{t("companies.relink.cancel")}</Button>
          <Button variant="primary" busy={busy} busyLabel={t("companies.rename.saving")} onClick={() => void save()} data-action="save-name">
            {t("companies.rename.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
