import { useEffect, useState } from "react";
import { ApiError, type Followed } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { Field, Modal } from "../ui/Controls.tsx";
import { asQuery } from "./model.ts";

// The careers link of a followed company, changed. Saving starts the read of the new link in the background and
// closes: the company's row says how it goes. Only a start the app refused is said here.
export function Relink({ company, onClose, onSave }: { company: Followed | null; onClose: () => void; onSave: (company: Followed, careersUrl: string) => Promise<unknown> }) {
  const { t } = useLang();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The dialog keeps the last company's name while it closes.
  const [shown, setShown] = useState(company);
  useEffect(() => {
    if (!company) return;
    setShown(company);
    setText(company.careersUrl ?? "");
    setError(null);
  }, [company]);

  const save = async () => {
    if (!company || busy) return;
    const { query, link } = asQuery(text);
    if (!link || !URL.canParse(query)) return setError(t("companies.relink.bad"));
    setBusy(true);
    try {
      await onSave(company, query);
      onClose();
    } catch (err) {
      setError(t(err instanceof ApiError && err.code === "offline" ? "companies.add.failed.offline" : "companies.add.failed.stopped"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={company !== null} onOpenChange={(open) => !open && onClose()} title={t("companies.relink.title", { name: shown?.name ?? "" })} closeLabel={t("common.close")}>
      <form
        className="co-relink"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={t("companies.relink.label")} htmlFor="co-relink-url" hint={t(shown?.careersUrl === null ? "companies.relink.hintLinkedin" : "companies.relink.hint")} error={error ?? undefined}>
          <input
            id="co-relink-url"
            className="input"
            dir="ltr"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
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
          <Button variant="primary" busy={busy} busyLabel={t("companies.add.busy")} onClick={() => void save()} data-action="save-link">
            {t("companies.relink.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
